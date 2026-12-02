"use client"

import { useState } from "react"
import { Maximize2, RotateCcw } from "lucide-react"
import { AutoTextarea } from "@/components/ui/auto-textarea"
import { MediaLightbox } from "@/components/share/media-lightbox"
import type { Pieza } from "./types"
import type { LineEdits } from "./script-edits"

/**
 * Muestra una pieza a tamaño de revisión: guion como hoja legible, video en
 * formato vertical con controles, imagen/carrusel con visor ampliable.
 * `height` es el alto máximo del medio (CSS), para que el stage lo controle.
 */
export function PieceViewer({ pieza, height = "min(64dvh, 620px)", edits, onEdit }: {
  pieza: Pieza
  height?: string
  // Con onEdit, el guion se puede editar línea por línea (el cliente propone su versión).
  edits?: LineEdits
  onEdit?: (n: number, text: string | undefined) => void
}) {
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [slide, setSlide] = useState(0)

  if (pieza.tipo === "guion") {
    const editable = !!onEdit
    return (
      <div className="mx-auto w-full max-w-2xl rounded-3xl bg-p-surface p-5 text-p-ink shadow-[0_10px_40px_rgba(14,27,61,0.12)] sm:p-7" style={{ maxHeight: height, overflowY: "auto" }}>
        <p className="mb-4 flex flex-wrap items-baseline gap-x-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-faint">
          Guion · voz en off
          {editable && <span className="normal-case tracking-normal text-[11.5px] font-medium text-p-accent">Toca una línea para cambiarla</span>}
        </p>
        <ol className="flex flex-col gap-3">
          {pieza.guion?.map((l) => {
            const value = edits?.[l.n]
            const changed = value !== undefined && value.trim() !== l.t.trim()
            return (
              <li key={l.n} className={`flex gap-3 rounded-2xl transition-colors ${changed ? "-mx-2 bg-p-amber-soft px-2 py-1.5" : ""}`}>
                <span className={`mt-1.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums text-white ${changed ? "bg-p-amber-dot" : "bg-p-navy"}`}>{l.n}</span>
                <div className="min-w-0 flex-1">
                  {editable ? (
                    <AutoTextarea
                      value={value ?? l.t}
                      onChange={(e) => onEdit!(l.n, e.target.value)}
                      rows={1}
                      aria-label={`Línea ${l.n} del guion`}
                      style={{ outline: "none", boxShadow: "none" }}
                      className="-mx-2 w-full resize-none rounded-xl border border-transparent bg-transparent px-2 py-1 text-[15px] leading-relaxed text-p-ink transition-colors hover:border-p-line focus:border-p-accent focus:bg-white"
                    />
                  ) : (
                    <p className="m-0 py-1 text-[15px] leading-relaxed">{l.t}</p>
                  )}
                  {changed && (
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-p-amber">
                      <span>Original: «{l.t}»</span>
                      <button type="button" onClick={() => onEdit!(l.n, undefined)} className="inline-flex items-center gap-1 font-semibold hover:underline">
                        <RotateCcw className="h-3 w-3" /> Restaurar
                      </button>
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      </div>
    )
  }

  if (pieza.tipo === "video") {
    if (!pieza.mediaUrl) {
      return (
        <div className="mx-auto flex aspect-[9/16] w-full max-w-[180px] items-center justify-center rounded-3xl bg-p-navy-2 px-4 text-center text-sm text-white/60" style={{ maxHeight: height }}>
          Video en preparación
        </div>
      )
    }
    return (
      <div className="relative mx-auto w-fit max-w-full">
        {/* poster = frame liviano ya generado; el video real no se descarga hasta darle play */}
        <video
          src={pieza.mediaUrl}
          controls
          playsInline
          preload="none"
          poster={pieza.thumbUrl ?? undefined}
          className="mx-auto block max-w-full rounded-3xl bg-black shadow-[0_10px_40px_rgba(0,0,0,0.35)]"
          style={{ maxHeight: height }}
        />
        <button
          onClick={() => setLightbox(pieza.mediaUrl!)}
          className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/75"
          aria-label="Ver en pantalla completa"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
        {lightbox && <MediaLightbox tipo="video" src={lightbox} titulo={pieza.titulo} onClose={() => setLightbox(null)} />}
      </div>
    )
  }

  // Imagen / carrusel
  const slides = pieza.carouselUrls && pieza.carouselUrls.length > 1 ? pieza.carouselUrls : pieza.mediaUrl ? [pieza.mediaUrl] : []
  if (slides.length === 0) {
    return (
      <div className="mx-auto flex aspect-[4/5] w-full max-w-[320px] items-center justify-center rounded-3xl bg-p-sunken text-sm text-p-mute" style={{ maxHeight: height }}>
        Vista previa no disponible
      </div>
    )
  }
  return (
    <div className="mx-auto flex w-full max-w-full flex-col items-center gap-3">
      <div
        className="flex w-full snap-x snap-mandatory gap-3 overflow-x-auto px-[max(0px,calc(50%-160px))] pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={(e) => {
          const el = e.currentTarget
          const child = el.firstElementChild as HTMLElement | null
          if (!child) return
          setSlide(Math.min(slides.length - 1, Math.round(el.scrollLeft / (child.offsetWidth + 12))))
        }}
      >
        {slides.map((u, i) => (
          <button key={u + i} onClick={() => setLightbox(u)} className="relative shrink-0 cursor-zoom-in snap-center" aria-label={`Ampliar imagen ${i + 1}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={u} alt={`${pieza.titulo}${slides.length > 1 ? ` — slide ${i + 1}` : ""}`} loading="lazy" decoding="async"
              className="block w-auto max-w-[min(80vw,420px)] rounded-3xl bg-p-sunken object-contain shadow-[0_10px_40px_rgba(14,27,61,0.18)]" style={{ maxHeight: height }} />
          </button>
        ))}
      </div>
      {slides.length > 1 && (
        <div className="flex items-center gap-1.5" aria-hidden>
          {slides.map((_, i) => <span key={i} className={`h-1.5 rounded-full transition-all ${i === slide ? "w-5 bg-p-ink" : "w-1.5 bg-p-faint/60"}`} />)}
        </div>
      )}
      {lightbox && <MediaLightbox tipo="imagen" src={lightbox} titulo={pieza.titulo} onClose={() => setLightbox(null)} />}
    </div>
  )
}
