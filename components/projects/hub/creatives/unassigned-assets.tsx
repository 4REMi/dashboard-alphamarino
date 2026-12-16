"use client"

import { useState, useTransition } from "react"
import { Film, ImageIcon, Loader2, AlertTriangle, ExternalLink, Trash2 } from "lucide-react"
import { moveAssetsToConcept, deleteAssets } from "@/lib/actions/creatives"
import type { CreativeAsset, CreativeConcept } from "@/lib/types"
import { cn } from "@/lib/utils"

// Videos/imágenes del proyecto que no tienen concepto (p. ej. importados de
// Drive por el MCP sin concepto). Sin esta sección no se ven en ninguna parte
// del Creative Tracker. Aquí se seleccionan y se mueven a un concepto o se borran.

const ASSET_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/creative-assets/`
const fileUrl = (a: CreativeAsset) => (a.file_path ? ASSET_BASE + a.file_path : a.asset_url)
const isVideo = (a: CreativeAsset) => a.file_type === "video" || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(fileUrl(a) ?? "")

export function UnassignedAssets({ assets, concepts, projectId, onDone }: {
  assets: CreativeAsset[]; concepts: CreativeConcept[]; projectId: string; onDone: () => void
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  if (!assets.length) return null

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const allOn = selected.size === assets.length

  function move() {
    if (!target || !selected.size) return
    setError(null)
    startTransition(async () => {
      try {
        await moveAssetsToConcept([...selected], projectId, target)
        setSelected(new Set()); setTarget(""); onDone()
      } catch (e) { setError(e instanceof Error ? e.message : "No se pudieron mover.") }
    })
  }

  function remove() {
    if (!selected.size) return
    const n = selected.size
    if (!window.confirm(`¿Borrar ${n} creativo${n !== 1 ? "s" : ""} del Creative Tracker? No se puede deshacer. No toca los anuncios que ya estén en Meta.`)) return
    setError(null)
    startTransition(async () => {
      try {
        await deleteAssets([...selected], projectId)
        setSelected(new Set()); onDone()
      } catch (e) { setError(e instanceof Error ? e.message : "No se pudieron borrar.") }
    })
  }

  return (
    <div className="border border-amber-300/60 rounded-lg bg-amber-50/40 dark:bg-amber-950/10 overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-amber-300/40">
        <AlertTriangle className="w-4 h-4 text-amber-600" />
        <p className="text-sm font-medium">Sin concepto <span className="text-muted-foreground font-normal">· {assets.length}</span></p>
        <p className="text-xs text-muted-foreground">Borradores que no pertenecen a ningún concepto; el cliente no los ve. Selecciónalos y muévelos a un concepto, o bórralos.</p>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className="text-xs underline text-muted-foreground" onClick={() => setSelected(allOn ? new Set() : new Set(assets.map((a) => a.id)))}>
            {allOn ? "Quitar selección" : "Seleccionar todos"}
          </button>
          <select value={target} onChange={(e) => setTarget(e.target.value)} disabled={!selected.size || isPending}
            className="rounded-md border border-input bg-background px-2 py-1 text-xs max-w-[220px] disabled:opacity-50">
            <option value="">{selected.size ? `Mover ${selected.size} a…` : "Selecciona creativos"}</option>
            {concepts.map((c) => <option key={c.id} value={c.id}>{c.name ?? c.angle_type ?? "Concepto"}</option>)}
          </select>
          <button type="button" onClick={move} disabled={!target || !selected.size || isPending}
            className="rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground disabled:opacity-50">
            {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Mover"}
          </button>
          <button type="button" onClick={remove} disabled={!selected.size || isPending} title="Borrar los seleccionados"
            className="inline-flex items-center gap-1 rounded-md border border-red-300 px-2.5 py-1 text-xs text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50">
            <Trash2 className="w-3.5 h-3.5" />Borrar
          </button>
        </div>
      </div>
      {error && <p className="px-4 pt-2 text-xs text-red-600">{error}</p>}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 p-4">
        {assets.map((a) => {
          const url = fileUrl(a)
          const thumb = a.thumbnail_path ? ASSET_BASE + a.thumbnail_path : null
          const video = isVideo(a)
          const on = selected.has(a.id)
          return (
            <div key={a.id} role="button" tabIndex={0} onClick={() => toggle(a.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(a.id) } }}
              className={cn("rounded-md border bg-card overflow-hidden cursor-pointer transition-all", on ? "ring-2 ring-primary border-primary" : "hover:border-primary/40")}>
              <div className="relative aspect-[4/5] bg-muted">
                {a.import_status ? (
                  <div className="absolute inset-0 flex items-center justify-center text-[11px] text-muted-foreground px-2 text-center">
                    {a.import_status === "error" ? "Falló la importación" : "Importando…"}
                  </div>
                ) : thumb || (!video && url) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={(thumb ?? url)!} alt="" className="w-full h-full object-cover" />
                ) : video && url ? (
                  <video src={`${url}#t=0.5`} preload="metadata" muted playsInline className="w-full h-full object-cover" />
                ) : null}
                <input type="checkbox" checked={on} readOnly className="absolute top-2 left-2 w-4 h-4 accent-primary pointer-events-none" />
              </div>
              <div className="flex items-center gap-1.5 px-2 py-1.5">
                {video ? <Film className="w-3 h-3 shrink-0 text-muted-foreground" /> : <ImageIcon className="w-3 h-3 shrink-0 text-muted-foreground" />}
                <p className="text-[11px] truncate flex-1" title={a.drive_file_name ?? undefined}>{a.drive_file_name ?? a.format ?? "Sin nombre"}</p>
                {url && !a.import_status && (
                  <a href={url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Abrir archivo" className="text-muted-foreground hover:text-foreground">
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
