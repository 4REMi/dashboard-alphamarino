"use client"

import { useState } from "react"
import { ExternalLink, Play } from "lucide-react"
import { MediaLightbox } from "@/components/share/media-lightbox"
import type { Referencia } from "./types"

/**
 * Referencias de un guion (solo si el proyecto tiene «Referencias en el panel»):
 * miniaturas del anuncio que se tropicalizó y de las imágenes de formato del
 * brief, más el enlace al brief completo. Solo se puede abrir lo que tiene copia
 * propia (no caduca); el resto es miniatura sin botón, y si una miniatura no
 * carga se quita, para no dejar nada roto.
 *
 * `layout`: "row" = tira horizontal (celular y tarjetas); "column" = columna
 * vertical junto al guion (revisión en escritorio).
 */
export function ReferenceStrip({ referencias = [], briefUrl, layout = "row", tone = "light" }: {
  referencias?: Referencia[]
  briefUrl?: string | null
  layout?: "row" | "column"
  tone?: "light" | "dark"
}) {
  const [broken, setBroken] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<Referencia | null>(null)
  const visibles = referencias.filter((r) => r.thumbUrl && !broken.has(r.id))
  if (visibles.length === 0 && !briefUrl) return null

  const dark = tone === "dark"
  const col = layout === "column"
  const tile = col ? "w-[132px]" : "w-[76px]"

  return (
    <div className={`flex min-w-0 ${col ? "flex-col gap-3" : "flex-col gap-2.5"}`}>
      {visibles.length > 0 && (
        <>
          <p className={`text-[10.5px] font-semibold uppercase tracking-[0.14em] ${dark ? "text-white/55" : "text-p-faint"}`}>Referencias</p>
          <div className={`flex gap-2.5 ${col ? "flex-col" : "overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"}`}>
            {visibles.map((r) => {
              const canOpen = r.tipo === "video" ? !!r.playUrl : !!r.fullUrl
              const label = r.rol === "guion" ? "Video que adaptamos" : "Formato de referencia"
              const inner = (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={r.thumbUrl!} alt={label} loading="lazy" decoding="async" onError={() => setBroken((b) => new Set(b).add(r.id))}
                    className="aspect-[9/16] w-full rounded-xl bg-black/20 object-cover" />
                  {r.tipo === "video" && canOpen && (
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm"><Play className="h-3.5 w-3.5 fill-current" /></span>
                    </span>
                  )}
                  <span className={`mt-1 block truncate text-[10.5px] font-medium ${dark ? "text-white/60" : "text-p-mute"}`}>{r.rol === "guion" ? "Video original" : "Formato"}</span>
                </>
              )
              return canOpen ? (
                <button key={r.id} type="button" onClick={() => setOpen(r)} title={label} aria-label={`Ver ${label.toLowerCase()}`}
                  className={`relative shrink-0 text-left transition hover:opacity-90 ${tile}`}>
                  {inner}
                </button>
              ) : (
                <div key={r.id} title={label} className={`relative shrink-0 ${tile}`}>{inner}</div>
              )
            })}
          </div>
        </>
      )}
      {briefUrl && (
        <a href={briefUrl} target="_blank" rel="noopener noreferrer"
          className={`inline-flex w-fit items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold transition ${dark ? "bg-white/10 text-white hover:bg-white/20" : "border border-p-line bg-p-surface text-p-ink-2 hover:border-p-faint"}`}>
          Ver brief completo <ExternalLink className="h-3 w-3" />
        </a>
      )}
      {open && (open.tipo === "video" ? open.playUrl : open.fullUrl) && (
        <MediaLightbox tipo={open.tipo} src={(open.tipo === "video" ? open.playUrl : open.fullUrl)!} titulo={open.rol === "guion" ? "Video que adaptamos" : "Formato de referencia"} onClose={() => setOpen(null)} />
      )}
    </div>
  )
}
