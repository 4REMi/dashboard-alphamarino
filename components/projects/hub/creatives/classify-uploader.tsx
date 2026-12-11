"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Upload, Loader2, Check, Plus, Film, ImageIcon, AlertTriangle, Eye, Mic, ScanSearch, HardDrive } from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { createClient } from "@/lib/supabase/client"
import { captureVideoThumbnail } from "@/components/projects/hub/creatives/asset-modal"
import { importProgressLabel } from "@/lib/utils/import-progress"
import { previewDriveLink, importDriveFilesAsDrafts, getDriveImportStatus, type DrivePreview } from "@/lib/actions/drive-import"
import { registerUploadedAsset, classifyAsset, assignAssetToConcept, createConceptFromAsset, type Classification, type ConceptDraft } from "@/lib/actions/creative-classify"
import type { BrandLine } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ConceptAnalysisModal } from "@/components/ad-lab/concept-analysis-modal"
import type { LibraryAdAnalysis } from "@/lib/actions/ad-analysis"

// Resultado del embudo → formato de la ventana de análisis (modo asset).
export function toAnalysis(r: Pick<Classification, "breakdown" | "summary" | "new_concept" | "video" | "transcript" | "visionError">): LibraryAdAnalysis {
  const b = r.breakdown
  const nc = r.new_concept
  return {
    resumen: b?.resumen ?? r.summary,
    concepto: b?.concepto ?? { nombre: nc.name, angle_type: nc.angle_type, organizing_principle: nc.organizing_principle, target_persona: nc.target_persona, pain_point: nc.pain_point, objection: "", why_it_works: nc.why_it_works, transformation: nc.transformation, funnel_stage: nc.funnel_stage, awareness_stage: 3 },
    gancho: b?.gancho ?? { texto: r.video?.gancho ?? "", tipo: "", por_que_atrapa: "" },
    estructura: b?.estructura ?? [],
    mecanica: b?.mecanica ?? "", formato: b?.formato ?? r.video?.formato ?? "",
    por_que_funciona: b?.por_que_funciona ?? [], debilidades: b?.debilidades ?? [], como_adaptarlo: b?.como_mejorarlo ?? [],
    transcript: r.transcript, media: r.video, visionError: r.visionError, landingLeida: false, diasCorriendo: null, analyzedAt: new Date().toISOString(),
  }
}

// "Subir y clasificar": videos sin brief → se suben como borrador, se
// transcriben, Gemini los "ve" y Claude propone a qué concepto van (o uno
// nuevo pre-llenado). Una tarjeta por video; nada se asigna sin un clic.

const ANGULOS = ["Desired Outcome", "Objection", "Feature / Benefit", "Use Case", "Consequence", "Misconception", "Education", "Acceptance", "Failed Solutions", "Identity"]
const MAX_VIDEO = 150 * 1024 * 1024
const MAX_IMAGE = 20 * 1024 * 1024
const isImg = (f: File) => f.type.startsWith("image/")

const ASSET_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/creative-assets/`

type Item = {
  key: string
  name: string
  isImage: boolean
  // Subido desde la computadora (file) o importado desde Google Drive (drive).
  file?: File
  drive?: boolean
  progress?: string | null
  previewUrl: string
  stage: "uploading" | "analyzing" | "ready" | "done" | "error"
  error?: string
  assetId?: string
  result?: Classification
  draft?: ConceptDraft
  doneLabel?: string
}

// Se abre desde el encabezado de una línea o la barra ("Crear desde asset existente"): es otra forma de
// crear conceptos, junto a "Nuevo" (manual) y "Generar" (IA desde Brand Brain).
export function ClassifyUploader({ projectId, cycleId, brandLines, lineId, open, onOpenChange, onDone }: {
  projectId: string; cycleId: string | null; brandLines: BrandLine[]; lineId: string | null
  open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void
}) {
  const lineName = brandLines.find((l) => l.id === lineId)?.name ?? "General"
  const [items, setItems] = useState<Item[]>([])
  const [drag, setDrag] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // Al reabrir (quizá desde otra línea) se limpian los ya resueltos.
  useEffect(() => { if (open) setItems((xs) => xs.filter((x) => x.stage === "uploading" || x.stage === "analyzing" || x.stage === "ready")) }, [open])
  const patch = (key: string, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)))

  const processOne = useCallback(async (it: Item) => {
    try {
      const file = it.file!
      const supabase = createClient()
      const uuid = crypto.randomUUID()
      const ext = (file.name.split(".").pop() ?? "mp4").slice(0, 4).toLowerCase()
      const kind = isImg(file) ? "image" : "video"
      const path = `${projectId}/${uuid}/${kind}.${ext}`
      const { error } = await supabase.storage.from("creative-assets").upload(path, file, { contentType: file.type, upsert: false })
      if (error) throw new Error(`Error al subir: ${error.message}`)
      let thumbPath: string | null = null
      const thumb = kind === "video" ? await captureVideoThumbnail(it.previewUrl) : null
      if (thumb) {
        const tp = `${projectId}/${uuid}/thumbnail.jpg`
        const { error: te } = await supabase.storage.from("creative-assets").upload(tp, thumb, { contentType: "image/jpeg", upsert: false })
        if (!te) thumbPath = tp
      }
      const assetId = await registerUploadedAsset(projectId, { file_path: path, thumbnail_path: thumbPath, file_type: kind, cycle_id: cycleId })
      patch(it.key, { stage: "analyzing", assetId })
      const result = await classifyAsset(projectId, assetId, lineId)
      patch(it.key, { stage: "ready", result, draft: result.new_concept })
    } catch (e) {
      patch(it.key, { stage: "error", error: e instanceof Error ? e.message : String(e) })
    }
  }, [projectId, cycleId, lineId])

  function addFiles(files: File[]) {
    const media = files.filter((f) => f.type.startsWith("video/") || isImg(f))
    const next: Item[] = media.map((f) => {
      const tooBig = f.size > (isImg(f) ? MAX_IMAGE : MAX_VIDEO)
      return { key: crypto.randomUUID(), name: f.name, isImage: isImg(f), file: f, previewUrl: URL.createObjectURL(f), stage: tooBig ? "error" : "uploading", error: tooBig ? `Supera ${isImg(f) ? "20" : "150"} MB` : undefined }
    })
    setItems((xs) => [...next, ...xs])
    // De dos en dos para no saturar transcripción/IA.
    const queue = next.filter((x) => x.stage === "uploading")
    const worker = async () => { for (let it = queue.shift(); it; it = queue.shift()) await processOne(it) }
    void Promise.all([worker(), worker()])
  }

  // ── Desde Google Drive: link de carpeta (o archivo) → elegir → el servidor
  // los copia a Storage en segundo plano; al terminar cada uno se clasifica
  // igual que una subida (de dos en dos).
  const [driveUrl, setDriveUrl] = useState("")
  const [drivePreview, setDrivePreview] = useState<DrivePreview | null>(null)
  const [driveBusy, setDriveBusy] = useState(false)
  const [drivePicked, setDrivePicked] = useState<Set<string>>(new Set())
  const classifySlots = useRef(0)
  const classifyQueue = useRef<Item[]>([])

  function classifyNext() {
    while (classifySlots.current < 2 && classifyQueue.current.length) {
      const it = classifyQueue.current.shift()!
      classifySlots.current++
      classifyAsset(projectId, it.assetId!, lineId)
        .then((result) => patch(it.key, { stage: "ready", result, draft: result.new_concept }))
        .catch((e) => patch(it.key, { stage: "error", error: e instanceof Error ? e.message : String(e) }))
        .finally(() => { classifySlots.current--; classifyNext() })
    }
  }

  async function waitForImports(started: Item[]) {
    const pending = new Map(started.map((it) => [it.assetId!, it]))
    while (pending.size) {
      await new Promise((r) => setTimeout(r, 4000))
      let states
      try { states = await getDriveImportStatus(projectId, [...pending.keys()]) } catch { continue }
      for (const st of states) {
        const it = pending.get(st.id)
        if (!it) continue
        if (st.status === "pending" || st.status === "importing") { patch(it.key, { progress: importProgressLabel(st.bytesDone, st.bytesTotal) }); continue }
        pending.delete(st.id)
        if (st.status === "error") { patch(it.key, { stage: "error", error: st.error ?? "No se pudo importar" }); continue }
        const ready = { ...it, stage: "analyzing" as const, previewUrl: st.filePath ? ASSET_BASE + st.filePath : "" }
        patch(it.key, { stage: "analyzing", previewUrl: ready.previewUrl })
        classifyQueue.current.push(ready)
        classifyNext()
      }
    }
  }

  async function checkDrive() {
    if (!driveUrl.trim()) return
    setDriveBusy(true)
    setDrivePreview(null)
    try {
      const p = await previewDriveLink(projectId, driveUrl)
      setDrivePreview(p)
      const files = p.ok ? (p.kind === "file" ? [p.file] : p.files) : []
      setDrivePicked(new Set(files.filter((f) => !f.problem && !f.duplicate).map((f) => f.id)))
    } finally {
      setDriveBusy(false)
    }
  }

  async function importDrive() {
    if (!drivePreview?.ok) return
    const files = (drivePreview.kind === "file" ? [drivePreview.file] : drivePreview.files).filter((f) => drivePicked.has(f.id))
    if (!files.length) return
    setDriveBusy(true)
    try {
      const res = await importDriveFilesAsDrafts(projectId, cycleId, files.map((f) => ({ id: f.id, resourceKey: f.resourceKey })))
      const started: Item[] = []
      const next: Item[] = res.map((r) => {
        const f = files.find((x) => x.id === r.fileId)!
        const it: Item = { key: crypto.randomUUID(), name: f.name, isImage: f.kind === "image", drive: true, previewUrl: "", stage: r.assetId ? "uploading" : "error", assetId: r.assetId ?? undefined, error: r.error ?? undefined }
        if (r.assetId) started.push(it)
        return it
      })
      setItems((xs) => [...next, ...xs])
      setDrivePreview(null)
      setDriveUrl("")
      if (started.length) void waitForImports(started)
    } catch (e) {
      setDrivePreview({ ok: false, error: e instanceof Error ? e.message : String(e) })
    } finally {
      setDriveBusy(false)
    }
  }

  async function assign(it: Item, conceptId: string, name: string) {
    patch(it.key, { stage: "analyzing" })
    try { await assignAssetToConcept(projectId, it.assetId!, conceptId); patch(it.key, { stage: "done", doneLabel: `Asignado a "${name}"` }); onDone() }
    catch (e) { patch(it.key, { stage: "ready", error: e instanceof Error ? e.message : String(e) }) }
  }
  async function createNew(it: Item) {
    patch(it.key, { stage: "analyzing" })
    try { await createConceptFromAsset(projectId, it.assetId!, it.draft!, cycleId); patch(it.key, { stage: "done", doneLabel: `Concepto nuevo "${it.draft!.name}" creado` }); onDone() }
    catch (e) { patch(it.key, { stage: "ready", error: e instanceof Error ? e.message : String(e) }) }
  }

  const pending = items.filter((x) => x.stage === "uploading" || x.stage === "analyzing").length

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-[min(1000px,96vw)] w-[96vw] max-h-[92vh] overflow-y-auto p-0 gap-0">
          <div className="px-6 pt-5 pb-3 border-b border-border">
            <DialogTitle className="text-lg">Conceptos desde videos · {lineName}</DialogTitle>
            <p className="text-xs text-muted-foreground">Para videos o imágenes que no salieron de un brief. La IA los transcribe (si tienen voz), los ve y te dice a qué concepto pertenecen, o te propone uno nuevo. Entran como borrador: el cliente no los ve.</p>
          </div>

          <div className="p-6 space-y-4">
            <div
              onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles([...e.dataTransfer.files]) }}
              onClick={() => inputRef.current?.click()}
              className={cn("rounded-xl border-2 border-dashed px-6 py-8 text-center cursor-pointer transition-colors", drag ? "border-primary bg-primary/5" : "border-border hover:border-foreground/30")}>
              <Upload className="w-6 h-6 mx-auto text-muted-foreground" />
              <p className="text-sm font-medium mt-2">Arrastra videos o imágenes, o haz clic</p>
              <p className="text-xs text-muted-foreground">Hasta 150 MB cada uno · ~1 minuto de análisis por video</p>
              <input ref={inputRef} type="file" accept="video/*,image/*" multiple hidden onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = "" }} />
            </div>
            <DriveFolderPicker
              url={driveUrl} onUrl={(v) => { setDriveUrl(v); setDrivePreview(null) }}
              busy={driveBusy} preview={drivePreview} picked={drivePicked} onPicked={setDrivePicked}
              onCheck={checkDrive} onImport={importDrive}
            />
            {pending > 0 && <p className="text-xs text-muted-foreground flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" />Procesando {pending} video{pending === 1 ? "" : "s"}… puedes seguir agregando.</p>}

            {items.map((it) => <ItemCard key={it.key} it={it} brandLines={brandLines} onDraft={(d) => patch(it.key, { draft: d })} onAssign={(id, name) => assign(it, id, name)} onCreate={() => createNew(it)} />)}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ItemCard({ it, brandLines, onDraft, onAssign, onCreate }: { it: Item; brandLines: BrandLine[]; onDraft: (d: ConceptDraft) => void; onAssign: (id: string, name: string) => void; onCreate: () => void }) {
  const [showDetail, setShowDetail] = useState(false)
  const r = it.result
  const d = it.draft
  const field = "w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
  const set = (p: Partial<ConceptDraft>) => d && onDraft({ ...d, ...p })
  const lineColor = (id: string | null) => brandLines.find((l) => l.id === id)?.color ?? "#94a3b8"

  return (
    <article className={cn("rounded-xl border bg-card overflow-hidden", it.stage === "done" ? "border-emerald-300 dark:border-emerald-800" : it.stage === "error" ? "border-red-300 dark:border-red-900" : "border-border")}>
      <div className="grid md:grid-cols-[150px_1fr]">
        <div className="bg-black flex items-center justify-center">
          {!it.previewUrl
            ? <HardDrive className="w-8 h-8 text-white/40 my-10" />
            : it.isImage
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={it.previewUrl} alt="" className="w-full max-h-[260px] object-contain" />
              : <video src={it.previewUrl} controls muted className="w-full max-h-[260px] object-contain" />}
        </div>
        <div className="p-4 space-y-3 min-w-0">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">{it.isImage ? <ImageIcon className="w-3.5 h-3.5" /> : <Film className="w-3.5 h-3.5" />}{it.drive && <HardDrive className="w-3.5 h-3.5" />}<span className="truncate">{it.name}</span></div>

          {(it.stage === "uploading" || (it.stage === "analyzing" && !r)) && (
            <p className="text-sm flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />{it.stage === "uploading" ? (it.drive ? `Importando desde Google Drive${it.progress ? ` · ${it.progress}` : "…"}` : "Subiendo…") : it.isImage ? "Analizando la imagen…" : "Transcribiendo y viendo el video…"}</p>
          )}
          {it.stage === "error" && <p className="text-sm text-red-600 flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />{it.error}</p>}
          {it.stage === "done" && <p className="text-sm font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5"><Check className="w-4 h-4" />{it.doneLabel}</p>}

          {r && it.stage !== "done" && (
            <>
              <div>
                <p className="text-sm font-medium">{r.summary}</p>
                <div className="flex flex-wrap gap-1.5 mt-1.5 text-[11px]">
                  {!it.isImage && <span className={cn("px-1.5 py-0.5 rounded inline-flex items-center gap-1", r.transcript ? "bg-muted" : "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300")}><Mic className="w-3 h-3" />{r.transcript ? "Transcrito" : "Sin voz"}</span>}
                  <span className={cn("px-1.5 py-0.5 rounded inline-flex items-center gap-1", r.video ? "bg-muted" : "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300")}><Eye className="w-3 h-3" />{r.video ? "Visto por Gemini" : (it.isImage ? "No se pudo analizar la imagen" : "No se pudo ver: solo transcripción")}</span>
                  {!r.video && r.visionError && <span className="basis-full text-[11px] text-amber-700 dark:text-amber-300">Motivo: {r.visionError}</span>}
                  {r.video && <span className="px-1.5 py-0.5 rounded bg-muted">{r.video.formato}</span>}
                </div>
                {(r.breakdown || r.video || r.transcript) && (
                  <button onClick={() => setShowDetail(true)} className="mt-2 h-8 px-3 rounded-lg border border-border text-xs font-medium inline-flex items-center gap-1.5 hover:bg-muted">
                    <ScanSearch className="w-3.5 h-3.5" />Ver análisis completo
                  </button>
                )}
                {showDetail && (
                  <ConceptAnalysisModal open mode="asset" onClose={() => setShowDetail(false)}
                    ad={{ adArchiveId: it.assetId ?? it.key, pageId: null, pageName: it.name, body: null, title: null, caption: null, cta: null, linkUrl: null,
                      videoUrl: it.isImage ? null : it.previewUrl, imageUrl: it.isImage ? it.previewUrl : null, isActive: false, startDate: null }}
                    initial={toAnalysis(r)} />
                )}
              </div>

              {r.matches.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Encaja en</p>
                  {r.matches.map((m) => (
                    <button key={m.concept_id} onClick={() => onAssign(m.concept_id, m.name)} disabled={it.stage === "analyzing"}
                      className="w-full text-left rounded-lg border border-border hover:border-primary hover:bg-primary/5 px-3 py-2 flex items-center gap-3 disabled:opacity-50">
                      <span className="w-12 shrink-0">
                        <span className={cn("block text-sm font-bold tabular-nums", m.confidence >= 70 ? "text-emerald-600" : m.confidence >= 40 ? "text-amber-600" : "text-muted-foreground")}>{m.confidence}%</span>
                        <span className="block h-1 rounded-full bg-muted overflow-hidden"><span className={cn("block h-full", m.confidence >= 70 ? "bg-emerald-500" : m.confidence >= 40 ? "bg-amber-400" : "bg-muted-foreground/40")} style={{ width: `${m.confidence}%` }} /></span>
                      </span>
                      <span className="flex-1 min-w-0"><b className="text-sm block truncate">{m.name}</b><span className="text-xs text-muted-foreground line-clamp-2">{m.reason}</span></span>
                      <span className="text-xs font-medium text-primary shrink-0">Asignar</span>
                    </button>
                  ))}
                </div>
              )}

              {d && (
                <div className="rounded-lg border border-dashed border-violet-300 dark:border-violet-800 p-3 space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-violet-600 dark:text-violet-400">O concepto nuevo (editable)</p>
                  <input value={d.name} onChange={(e) => set({ name: e.target.value })} className={cn(field, "font-medium")} />
                  <div className="grid sm:grid-cols-3 gap-2">
                    <select value={d.angle_type} onChange={(e) => set({ angle_type: e.target.value })} className={field}>{ANGULOS.map((a) => <option key={a}>{a}</option>)}</select>
                    <select value={d.funnel_stage} onChange={(e) => set({ funnel_stage: e.target.value as ConceptDraft["funnel_stage"] })} className={field}>{["TOF", "MOF", "BOF"].map((f) => <option key={f}>{f}</option>)}</select>
                    <div className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: lineColor(d.brand_line_id) }} />
                      <select value={d.brand_line_id ?? ""} onChange={(e) => set({ brand_line_id: e.target.value || null })} className={field}><option value="">General</option>{brandLines.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
                    </div>
                  </div>
                  <textarea value={d.target_persona} onChange={(e) => set({ target_persona: e.target.value })} rows={2} placeholder="Persona" className={cn(field, "resize-none")} />
                  <textarea value={d.pain_point} onChange={(e) => set({ pain_point: e.target.value })} rows={2} placeholder="Dolor / deseo" className={cn(field, "resize-none")} />
                  <button onClick={onCreate} disabled={it.stage === "analyzing" || !d.name.trim()} className="h-8 px-3 rounded-lg bg-violet-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-violet-700 disabled:opacity-50">
                    {it.stage === "analyzing" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}Crear concepto y asignar
                  </button>
                </div>
              )}
              {it.error && <p className="text-xs text-red-600">{it.error}</p>}
            </>
          )}
        </div>
      </div>
    </article>
  )
}

// Pegar el link de una carpeta (o archivo) de Google Drive y elegir qué
// importar. Lo ya importado a este proyecto sale marcado y sin palomita.
function DriveFolderPicker({ url, onUrl, busy, preview, picked, onPicked, onCheck, onImport }: {
  url: string; onUrl: (v: string) => void; busy: boolean; preview: DrivePreview | null
  picked: Set<string>; onPicked: (s: Set<string>) => void; onCheck: () => void; onImport: () => void
}) {
  const files = preview?.ok ? (preview.kind === "file" ? [preview.file] : preview.files) : []
  const toggle = (id: string) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); onPicked(n) }
  return (
    <div className="rounded-xl border border-border p-4 space-y-3">
      <div className="flex items-center gap-2 text-sm font-medium"><HardDrive className="w-4 h-4" />O desde Google Drive</div>
      <div className="flex gap-2">
        <input value={url} onChange={(e) => onUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onCheck() } }}
          placeholder="Link de una carpeta o de un video de Drive"
          className="flex-1 min-w-0 h-9 rounded-lg border border-input bg-background px-3 text-sm" />
        <button type="button" onClick={onCheck} disabled={busy || !url.trim()} className="h-9 px-3 rounded-lg border border-border text-sm font-medium hover:bg-muted disabled:opacity-50 inline-flex items-center gap-1.5">
          {busy && !files.length ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}Ver archivos
        </button>
      </div>
      {preview && !preview.ok && <p className="text-xs text-red-600 flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{preview.error}</p>}
      {preview?.ok && (
        <>
          {preview.kind === "folder" && <p className="text-xs text-muted-foreground">Carpeta <b className="text-foreground">{preview.name}</b> · {files.length} video{files.length === 1 ? "" : "s"}/imágenes{preview.skipped ? ` · ${preview.skipped} archivo${preview.skipped === 1 ? "" : "s"} de otro tipo` : ""}{preview.truncated ? " · se muestran los primeros 500" : ""}</p>}
          {files.length === 0 ? <p className="text-xs text-muted-foreground">No hay videos ni imágenes.</p> : (
            <div className="max-h-64 overflow-y-auto rounded-lg border divide-y">
              {files.map((f) => (
                <label key={f.id} className={cn("flex items-start gap-2.5 px-3 py-2 text-sm", f.problem ? "opacity-50" : "cursor-pointer hover:bg-muted/40")}>
                  <input type="checkbox" className="mt-1" disabled={!!f.problem} checked={picked.has(f.id)} onChange={() => toggle(f.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">{f.kind === "image" ? <ImageIcon className="w-3.5 h-3.5 shrink-0" /> : <Film className="w-3.5 h-3.5 shrink-0" />}<span className="truncate">{f.name}</span></span>
                    <span className="block text-[11px] text-muted-foreground">{[f.sizeMb != null ? `${f.sizeMb} MB` : null, f.durationSec != null ? `${Math.floor(f.durationSec / 60)}:${String(f.durationSec % 60).padStart(2, "0")}` : null].filter(Boolean).join(" · ")}</span>
                    {f.problem && <span className="block text-[11px] text-red-600">{f.problem}</span>}
                    {f.duplicate && <span className="block text-[11px] text-amber-700 dark:text-amber-400">Ya importado{f.duplicate.conceptName ? ` (concepto "${f.duplicate.conceptName}")` : " (sin concepto)"}</span>}
                  </span>
                </label>
              ))}
            </div>
          )}
          {preview.kind === "folder" && preview.subfolders.length > 0 && <p className="text-[11px] text-muted-foreground">Subcarpetas (pega su link para verlas): {preview.subfolders.join(", ")}</p>}
          <button type="button" onClick={onImport} disabled={busy || picked.size === 0} className="h-9 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-50 inline-flex items-center gap-1.5">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}Importar {picked.size} y clasificar
          </button>
        </>
      )}
    </div>
  )
}
