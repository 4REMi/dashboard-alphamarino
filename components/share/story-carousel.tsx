"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"

export interface StorySlide {
  key: string
  label: string
  bg: string
  body: React.ReactNode
}

const SIZE = {
  // Página del brief: ancho completo, texto grande.
  lg: {
    slide: "h-[min(540px,74dvh)] px-7 pb-8 pt-14 sm:h-[440px] sm:px-20",
    bar: "px-5 pt-4 sm:px-8",
    gap: "gap-5",
    label: "text-[11.5px]",
  },
  // Columna lateral del portal: compacta.
  sm: {
    slide: "h-[300px] px-6 pb-12 pt-11",
    bar: "px-4 pt-3",
    gap: "gap-3",
    label: "text-[10.5px]",
  },
} as const

/**
 * Mini historia deslizable: dedo o trackpad (scroll-snap nativo), barra de
 * progreso, flechas y teclado (← →). Una diapositiva por capítulo, cada una
 * con su fondo. La usan la página del brief y la vista de concepto del portal.
 */
export function StoryCarousel({ title, slides, size = "lg" }: { title: string; slides: StorySlide[]; size?: "lg" | "sm" }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [idx, setIdx] = useState(0)
  const target = useRef(0) // a dónde va (o dónde está) el carrusel; evita perder pulsaciones mientras anima
  const total = slides.length
  const z = SIZE[size]

  const goTo = useCallback((i: number) => {
    const el = scroller.current
    if (!el) return
    const next = Math.max(0, Math.min(total - 1, i))
    target.current = next
    el.scrollTo({ left: next * el.clientWidth, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
  }, [total])

  // El índice sale de la posición real del scroll (así funciona igual con dedo, trackpad o botones).
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let raf = 0
    let settle: ReturnType<typeof setTimeout>
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setIdx(Math.round(el.scrollLeft / Math.max(1, el.clientWidth))))
      // Cuando deja de moverse (también si el usuario deslizó con el dedo), el destino es donde quedó.
      clearTimeout(settle)
      settle = setTimeout(() => { target.current = Math.round(el.scrollLeft / Math.max(1, el.clientWidth)) }, 140)
    }
    el.addEventListener("scroll", onScroll, { passive: true })
    return () => { el.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); clearTimeout(settle) }
  }, [])

  if (total === 0) return null

  return (
    <section aria-roledescription="carrusel" aria-label={title}>
      <div className="mb-3 flex items-baseline gap-3">
        <h2 className={`font-semibold tracking-tight text-p-ink ${size === "lg" ? "text-[15px]" : "text-[13.5px]"}`}>{title}</h2>
        <span className="ml-auto text-[12px] tabular-nums text-p-faint">{idx + 1} de {total}</span>
      </div>

      <div
        data-story
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); goTo(target.current + 1) }
          if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); goTo(target.current - 1) }
        }}
        className={`relative overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-p-accent focus-visible:ring-offset-2 ${size === "lg" ? "rounded-3xl" : "rounded-2xl"}`}
      >
        {/* Progreso */}
        <div className={`absolute inset-x-0 top-0 z-10 flex gap-1.5 ${z.bar}`} role="tablist" aria-label="Capítulos">
          {slides.map((s, i) => (
            <button key={s.key} type="button" role="tab" aria-selected={i === idx} aria-label={s.label} onClick={() => goTo(i)} className="group/seg flex-1 py-2">
              <span className={`block h-1 rounded-full transition-colors duration-300 ${i <= idx ? "bg-white" : "bg-white/30 group-hover/seg:bg-white/50"}`} />
            </button>
          ))}
        </div>

        <div ref={scroller} className="flex snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {slides.map((s, i) => (
            <article
              key={s.key}
              aria-roledescription="diapositiva"
              aria-label={`${i + 1} de ${total}: ${s.label}`}
              className={`flex w-full shrink-0 snap-center flex-col overflow-y-auto text-white ${z.slide}`}
              style={{ background: s.bg }}
            >
              <div className={`my-auto flex flex-col ${z.gap}`}>
                <p className={`font-semibold uppercase tracking-[0.16em] text-white/65 ${z.label}`}>{s.label}</p>
                {s.body}
              </div>
            </article>
          ))}
        </div>

        {size === "lg" ? (
          <>
            <button type="button" onClick={() => goTo(target.current - 1)} disabled={idx === 0} aria-label="Anterior"
              className="absolute left-3 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition hover:bg-white/25 disabled:opacity-0 sm:flex">
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button type="button" onClick={() => goTo(target.current + 1)} disabled={idx === total - 1} aria-label="Siguiente"
              className="absolute right-3 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition hover:bg-white/25 disabled:opacity-0 sm:flex">
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        ) : (
          // En la versión compacta las flechas van abajo a la derecha para no tapar el texto.
          <div className="absolute bottom-3 right-3 z-10 flex gap-1.5">
            <button type="button" onClick={() => goTo(target.current - 1)} disabled={idx === 0} aria-label="Anterior"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 disabled:opacity-30">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => goTo(target.current + 1)} disabled={idx === total - 1} aria-label="Siguiente"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 disabled:opacity-30">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
