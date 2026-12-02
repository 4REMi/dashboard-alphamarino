"use client"

import { useEffect, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { updateBriefScript, updateScriptTitle, deleteBriefReference, autoApproveBriefScripts, generateReferenceScript } from "@/lib/actions/creatives"
import { CopyScriptButton } from "@/components/share/copy-script-button"
import { cn } from "@/lib/utils"
import { Pencil, Check, X, Trash2, BadgeCheck, ChevronLeft, ChevronRight, Sparkles, Loader2, CopyCheck } from "lucide-react"
import { AutoTextarea } from "@/components/ui/auto-textarea"
import { lineParts, type AdCloneLine } from "@/lib/types"

interface Reference {
  id: string
  type: "video" | "image" | "text"
  name: string
  videoSrc?: string
  thumbSrc?: string
  script?: AdCloneLine[]
  clientStatus?: string | null
  clientFeedback?: string | null
}

// Mismo código de color del portal y del dashboard: verde aprobado, rojo cambios, ámbar pendiente.
const CLIENT_STATUS_STYLE: Record<string, { label: string; short: string; className: string; dot: string }> = {
  pending_review:    { label: "Pendiente de revisión", short: "Pendiente", className: "bg-p-amber-soft text-p-amber", dot: "bg-p-amber-dot" },
  approved:          { label: "Aprobado por el cliente", short: "Aprobado", className: "bg-p-green-soft text-p-green", dot: "bg-p-green-dot" },
  changes_requested: { label: "Cambios pedidos por el cliente", short: "Cambios pedidos", className: "bg-p-rose-soft text-p-rose", dot: "bg-p-rose-dot" },
}

interface Props {
  references: Reference[]
  briefId?: string
  projectId?: string | null
  editable?: boolean
}

// Vista maestro-detalle: una lista compacta de referencias (miniatura,
// estado con color, líneas) y UNA referencia en grande — video fijo a la
// izquierda, guion a todo lo ancho a la derecha. El original solo aparece en
// modo "Comparar". ← → cambian de referencia.
export function BriefReferences({ references, briefId, projectId, editable = false }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(references[0]?.id ?? null)
  const [compare, setCompare] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const router = useRouter()
  const canEdit = editable && !!briefId && !!projectId

  const idx = Math.max(0, references.findIndex((r) => r.id === selectedId))
  const ref = references[idx]

  // Atajos ← → (sin pisar la escritura en cuadros de texto).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable || t.closest?.("[data-story]"))) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "ArrowRight" && idx < references.length - 1) setSelectedId(references[idx + 1].id)
      else if (e.key === "ArrowLeft" && idx > 0) setSelectedId(references[idx - 1].id)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [idx, references])

  function saveRename(scriptKey: string, title: string) {
    if (!briefId || !projectId) return
    startTransition(async () => {
      await updateScriptTitle(briefId, projectId, scriptKey, title)
      setRenamingId(null)
      router.refresh()
    })
  }

  function confirmDelete(referenceKey: string) {
    if (!briefId || !projectId) return
    startTransition(async () => {
      await deleteBriefReference(briefId, projectId, referenceKey)
      setDeletingId(null)
      setSelectedId(references.find((r) => r.id !== referenceKey)?.id ?? null)
      router.refresh()
    })
  }

  function autoApproveAll() {
    if (!briefId || !projectId) return
    startTransition(async () => {
      await autoApproveBriefScripts(briefId, projectId)
      router.refresh()
    })
  }

  const counts = {
    approved: references.filter((r) => r.clientStatus === "approved").length,
    changes: references.filter((r) => r.clientStatus === "changes_requested").length,
    pending: references.filter((r) => r.script?.length && r.clientStatus !== "approved" && r.clientStatus !== "changes_requested").length,
  }

  if (!ref) return null
  const isVideo = ref.type === "video"
  const isText = ref.type === "text"
  const hasScript = (isVideo || isText) && !!ref.script?.length
  const hasOriginal = !!ref.script?.some((l) => l.original?.trim())
  const hasMedia = !isText && !!(ref.videoSrc || ref.thumbSrc)

  return (
    <section id="referencias" className="scroll-mt-20 space-y-4">
      {/* Resumen + acciones */}
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-[15px] font-semibold tracking-tight text-p-ink">Referencias <span className="font-medium text-p-mute">{references.length}</span></h2>
        {counts.approved > 0 && <StatusPill status="approved" text={`${counts.approved} aprobada${counts.approved === 1 ? "" : "s"}`} />}
        {counts.changes > 0 && <StatusPill status="changes_requested" text={`${counts.changes} con cambios`} />}
        {counts.pending > 0 && <StatusPill status="pending_review" text={`${counts.pending} pendiente${counts.pending === 1 ? "" : "s"}`} />}
        {canEdit && references.some((r) => r.script?.length) && (
          <button type="button" disabled={isPending} onClick={autoApproveAll}
            title="Marca todos los guiones como aprobados sin pasar por el cliente — para proyectos sin enlace de cliente"
            className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-p-green-soft px-3.5 py-2 text-[12.5px] font-semibold text-p-green transition hover:brightness-95 disabled:opacity-50">
            <BadgeCheck className="h-4 w-4" /> Aprobar automáticamente
          </button>
        )}
      </div>

      <div className="lg:grid lg:grid-cols-[250px_minmax(0,1fr)] lg:items-start lg:gap-5">
        {/* Lista de referencias (horizontal en móvil) */}
        <nav className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:px-0 lg:sticky lg:top-[72px] lg:mb-0 lg:flex-col lg:overflow-visible lg:pb-0 [&::-webkit-scrollbar]:hidden" aria-label="Referencias">
          {references.map((r, i) => {
            const active = r.id === ref.id
            const st = r.clientStatus ? CLIENT_STATUS_STYLE[r.clientStatus] : null
            return (
              <button key={r.id} type="button" onClick={() => { setSelectedId(r.id); setDeletingId(null); setRenamingId(null) }} aria-current={active ? "true" : undefined}
                className={cn("flex w-[230px] flex-shrink-0 items-center gap-3 rounded-2xl border p-2.5 text-left transition lg:w-auto",
                  active ? "border-p-navy bg-p-surface shadow-[0_6px_20px_rgba(14,27,61,0.10)]" : "border-p-line bg-p-surface/60 hover:border-p-faint hover:bg-p-surface")}>
                <span className="relative h-14 w-10 flex-shrink-0 overflow-hidden rounded-lg bg-p-sunken">
                  {r.thumbSrc
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={r.thumbSrc} alt="" className="h-full w-full object-cover" />
                    : <span className="flex h-full w-full items-center justify-center text-[10px] font-bold text-p-faint">{r.type === "text" ? "TXT" : "IMG"}</span>}
                  {st && <span className={cn("absolute bottom-1 right-1 h-2.5 w-2.5 rounded-full ring-2 ring-white", st.dot)} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[10.5px] text-p-faint">{i + 1} · {r.type === "video" ? "Video" : r.type === "text" ? "Guion" : "Imagen"}</span>
                  <span className="block truncate text-[12.5px] font-semibold text-p-ink">{r.name}</span>
                  <span className="block truncate text-[10.5px] text-p-mute">
                    {r.script?.length ? `${r.script.length} líneas` : "Sin guion"}{st ? ` · ${st.short}` : ""}
                  </span>
                </span>
              </button>
            )
          })}
        </nav>

        {/* Referencia elegida */}
        <article className="min-w-0 overflow-hidden rounded-3xl border border-p-line bg-p-surface">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-2.5 border-b border-p-line px-5 py-4">
            <div className="min-w-0 basis-full sm:basis-auto sm:flex-1">
              {canEdit && renamingId === ref.id ? (
                <RenameField initial={ref.name} isPending={isPending} onCancel={() => setRenamingId(null)} onSave={(t) => saveRename(ref.id, t)} />
              ) : (
                <div className="group/name flex items-center gap-1.5">
                  <h3 className="truncate text-[17px] font-semibold tracking-tight text-p-ink">{ref.name}</h3>
                  {canEdit && (isVideo || isText) && (
                    <button type="button" onClick={() => setRenamingId(ref.id)} title="Renombrar"
                      className="text-p-faint opacity-0 transition hover:text-p-ink group-hover/name:opacity-100"><Pencil className="h-3.5 w-3.5" /></button>
                  )}
                </div>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-p-mute">
                <span>{idx + 1} de {references.length}</span>
                {hasScript && <span>· {ref.script!.length} líneas</span>}
                {ref.clientStatus && CLIENT_STATUS_STYLE[ref.clientStatus] && <StatusPill status={ref.clientStatus} />}
              </div>
            </div>
            {hasScript && hasOriginal && (
              <div className="flex items-center rounded-xl bg-p-sunken p-0.5 text-[12px] max-sm:order-3">
                <button type="button" onClick={() => setCompare(false)} className={cn("rounded-lg px-3 py-1.5 font-semibold transition", !compare ? "bg-white text-p-ink shadow-sm" : "text-p-mute")}>Guion</button>
                <button type="button" onClick={() => setCompare(true)} className={cn("rounded-lg px-3 py-1.5 font-semibold transition", compare ? "bg-white text-p-ink shadow-sm" : "text-p-mute")}>Comparar con original</button>
              </div>
            )}
            <div className="ml-auto flex items-center gap-1 sm:ml-0">
              <button type="button" disabled={idx === 0} onClick={() => setSelectedId(references[idx - 1].id)} className="rounded-xl p-2 text-p-mute transition hover:bg-p-sunken disabled:opacity-30" title="Anterior (←)"><ChevronLeft className="h-4 w-4" /></button>
              <button type="button" disabled={idx === references.length - 1} onClick={() => setSelectedId(references[idx + 1].id)} className="rounded-xl p-2 text-p-mute transition hover:bg-p-sunken disabled:opacity-30" title="Siguiente (→)"><ChevronRight className="h-4 w-4" /></button>
            </div>
            {canEdit && (deletingId === ref.id ? (
              <div className="flex items-center gap-1">
                <span className="text-[11.5px] text-p-mute">¿Eliminar?</span>
                <button type="button" disabled={isPending} onClick={() => confirmDelete(ref.id)} className="rounded-lg p-1.5 text-p-rose transition hover:bg-p-rose-soft"><Check className="h-4 w-4" /></button>
                <button type="button" onClick={() => setDeletingId(null)} className="rounded-lg p-1.5 text-p-faint transition hover:bg-p-sunken"><X className="h-4 w-4" /></button>
              </div>
            ) : (
              <button type="button" onClick={() => setDeletingId(ref.id)} className="rounded-lg p-2 text-p-faint transition hover:bg-p-rose-soft hover:text-p-rose" title="Eliminar esta referencia del brief"><Trash2 className="h-4 w-4" /></button>
            ))}
          </header>

          {ref.clientStatus === "changes_requested" && ref.clientFeedback && (
            <div className="border-b border-p-rose-line bg-p-rose-soft px-5 py-3.5">
              <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-rose">Cambios pedidos por el cliente</p>
              <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-p-ink">&quot;{ref.clientFeedback}&quot;</p>
            </div>
          )}

          <div className={cn(hasMedia && "md:grid md:grid-cols-[minmax(240px,320px)_minmax(0,1fr)] 2xl:grid-cols-[minmax(280px,400px)_minmax(0,1fr)]")}>
            {/* Media fija mientras se lee el guion */}
            {hasMedia && (
              <div className="bg-p-navy md:border-r md:border-p-line">
                <div className="flex justify-center p-4 md:sticky md:top-[72px]">
                  {isVideo && ref.videoSrc ? (
                    <video key={ref.id} controls playsInline preload="metadata" poster={ref.thumbSrc} className="max-h-[72vh] w-full rounded-2xl bg-black object-contain shadow-[0_10px_40px_rgba(0,0,0,0.4)]">
                      <source src={ref.videoSrc} />
                    </video>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={ref.thumbSrc} alt={ref.name} className="max-h-[72vh] w-full rounded-2xl object-contain" />
                  )}
                </div>
              </div>
            )}

            <div className="min-w-0">
              {hasScript ? (
                canEdit ? (
                  <EditableScript key={ref.id} briefId={briefId!} adId={ref.id} initialLines={ref.script!} hadClientFeedback={ref.clientStatus === "changes_requested"} compare={compare} />
                ) : (
                  <ReadOnlyScript key={ref.id} lines={ref.script!} compare={compare} />
                )
              ) : (
                <div className="space-y-3 px-5 py-14 text-center">
                  <p className="text-[14px] text-p-mute">{isVideo ? "Este video no tiene guion adaptado." : "Referencia visual — sin guion."}</p>
                  {isVideo && canEdit && <GenerateScriptButton key={ref.id} briefId={briefId!} adId={ref.id} />}
                </div>
              )}
            </div>
          </div>
        </article>
      </div>
    </section>
  )
}

function StatusPill({ status, text }: { status: string; text?: string }) {
  const st = CLIENT_STATUS_STYLE[status]
  if (!st) return null
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[10.5px] font-semibold", st.className)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", st.dot)} />{text ?? st.label}
    </span>
  )
}

// Una línea del guion. Modo normal: número + texto adaptado a todo lo
// ancho. Comparar: original (gris, sin tachar para que se lea) | adaptado.
function ScriptLine({ i, line, compare, children, onUseOriginal }: { i: number; line: AdCloneLine; compare: boolean; children: React.ReactNode; onUseOriginal?: () => void }) {
  // Sección corta arriba y notas de toma discretas abajo.
  const parts = lineParts(line)
  return (
    <div className={cn("grid gap-x-6 px-5 py-4", compare ? "md:grid-cols-2" : "grid-cols-[30px_minmax(0,1fr)]")}>
      {!compare && <span className="mt-0.5 flex h-6 w-6 items-center justify-center rounded-full bg-p-navy text-[11px] font-bold tabular-nums text-white">{i + 1}</span>}
      {compare && (
        <div className="mb-2 md:mb-0">
          <span className="mr-1.5 text-[10.5px] font-bold text-p-faint">{i + 1}</span>
          {parts.section && <span className="mr-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-p-faint">{parts.section}</span>}
          <span className="text-[14px] leading-relaxed text-p-mute">{line.original}</span>
          {onUseOriginal && line.original?.trim() && line.original !== line.adapted && (
            <button type="button" onClick={onUseOriginal} title="Usar la línea original tal cual"
              className="ml-2 inline-flex items-center gap-1 rounded-lg border border-p-line px-2 py-0.5 align-middle text-[10.5px] font-medium text-p-mute transition hover:border-p-accent hover:bg-p-accent-soft hover:text-p-accent">
              <CopyCheck className="h-3 w-3" />Usar original
            </button>
          )}
        </div>
      )}
      <div className="min-w-0">
        {!compare && parts.section && <p className="mb-0.5 text-[11.5px] font-medium text-p-faint">{parts.section}</p>}
        {children}
        {!compare && (parts.visual || parts.overlay) && (
          <div className="mt-1.5 space-y-0.5 text-[12.5px] text-p-faint">
            {parts.visual && <p>🎬 {parts.visual}</p>}
            {parts.overlay && <p>📝 {parts.overlay}</p>}
          </div>
        )}
      </div>
    </div>
  )
}

function ScriptHeader({ lines, compare, children }: { lines: AdCloneLine[]; compare: boolean; children?: React.ReactNode }) {
  const hasOriginal = lines.some((l) => l.original?.trim())
  const words = lines.reduce((n, l) => n + (l.adapted?.trim().split(/\s+/).filter(Boolean).length ?? 0), 0)
  return (
    <div className="z-10 flex flex-wrap items-center gap-3 border-b border-p-line bg-p-bg/90 px-5 py-3 backdrop-blur-md md:sticky md:top-14">
      <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-mute">
        {compare ? "Original → Tropicalizado" : hasOriginal ? "Guion tropicalizado" : "Guion"}
      </p>
      {/* ~2.5 palabras por segundo hablado */}
      <span className="text-[11.5px] text-p-faint">{words} palabras · ~{Math.max(1, Math.round(words / 2.5))} s</span>
      <div className="ml-auto flex items-center gap-2">{children}<CopyScriptButton lines={lines} brandName={null} /></div>
    </div>
  )
}

function ReadOnlyScript({ lines, compare }: { lines: AdCloneLine[]; compare: boolean }) {
  return (
    <div>
      <ScriptHeader lines={lines} compare={compare} />
      <div className="divide-y divide-p-line">
        {lines.map((line, i) => (
          <ScriptLine key={i} i={i} line={line} compare={compare}>
            <p className="whitespace-pre-wrap text-[16px] leading-relaxed text-p-ink">{line.adapted}</p>
          </ScriptLine>
        ))}
      </div>
    </div>
  )
}

function EditableScript({ briefId, adId, initialLines, hadClientFeedback, compare }: { briefId: string; adId: string; initialLines: AdCloneLine[]; hadClientFeedback?: boolean; compare: boolean }) {
  const router = useRouter()
  const [lines, setLines] = useState<AdCloneLine[]>(initialLines)
  const [isPending, startTransition] = useTransition()
  const [saved, setSaved] = useState(false)
  const hasChanges = JSON.stringify(lines) !== JSON.stringify(initialLines)

  function updateLine(index: number, adapted: string) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, adapted } : l)))
    setSaved(false)
  }

  function handleSave() {
    startTransition(async () => {
      await updateBriefScript(briefId, adId, lines)
      setSaved(true)
      // Guardar regresa el guion a "pendiente" del cliente — refrescar para verlo.
      router.refresh()
    })
  }

  return (
    <div>
      <ScriptHeader lines={lines} compare={compare}>
        {saved && !hasChanges && <span className="text-[12px] font-semibold text-p-green">✓ Guardado{hadClientFeedback ? " — vuelve a pendiente del cliente" : ""}</span>}
        {hasChanges && (
          <button type="button" onClick={handleSave} disabled={isPending}
            className="rounded-xl bg-p-navy px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-p-navy-2 disabled:opacity-50">
            {isPending ? "Guardando…" : "Guardar cambios"}
          </button>
        )}
      </ScriptHeader>
      <div className="divide-y divide-p-line">
        {lines.map((line, i) => (
          <ScriptLine key={i} i={i} line={line} compare={compare} onUseOriginal={() => updateLine(i, line.original ?? "")}>
            <AutoTextarea
              value={line.adapted}
              onChange={(e) => updateLine(i, e.target.value)}
              rows={1}
              style={{ outline: "none", boxShadow: "none" }}
              className="-mx-2.5 w-full resize-none rounded-xl border border-transparent bg-transparent px-2.5 py-1 text-[16px] leading-relaxed text-p-ink outline-none transition-colors hover:border-p-line focus:border-p-accent focus:bg-white focus:outline-none focus-visible:outline-none focus:ring-0"
            />
          </ScriptLine>
        ))}
      </div>
    </div>
  )
}

function RenameField({ initial, isPending, onSave, onCancel }: {
  initial: string
  isPending: boolean
  onSave: (title: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  return (
    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); onSave(value) }
          if (e.key === "Escape") onCancel()
        }}
        style={{ outline: "none", boxShadow: "none" }}
        className="min-w-0 flex-1 rounded-lg border border-p-accent bg-white px-2.5 py-1 text-[15px] font-semibold text-p-ink"
      />
      <button type="button" disabled={isPending} onClick={() => onSave(value)} className="flex-shrink-0 rounded-lg p-1.5 text-p-green transition hover:bg-p-green-soft disabled:opacity-50">
        <Check className="h-4 w-4" />
      </button>
      <button type="button" onClick={onCancel} className="flex-shrink-0 rounded-lg p-1.5 text-p-faint transition hover:bg-p-sunken">
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}

// Para videos que se crearon "sin transcribir" (o cuya transcripción falló):
// transcribe y tropicaliza solo este video.
function GenerateScriptButton({ briefId, adId }: { briefId: string; adId: string }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="space-y-2">
      <button type="button" disabled={isPending}
        onClick={() => { setError(null); startTransition(async () => { const r = await generateReferenceScript(briefId, adId); if (r.error) setError(r.error); else router.refresh() }) }}
        className="inline-flex items-center gap-2 rounded-xl bg-p-navy px-5 py-2.5 text-[13.5px] font-semibold text-white transition hover:bg-p-navy-2 disabled:opacity-60">
        {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
        {isPending ? "Transcribiendo y adaptando… (1-2 min)" : "Generar guion de este video"}
      </button>
      {error && <p className="text-[12px] text-p-rose">{error}</p>}
    </div>
  )
}
