"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeft, Check, MessageSquareText, X } from "lucide-react"
import { PieceViewer } from "./piece-viewer"
import { FeedbackForm } from "./feedback-form"
import { ReferenceStrip } from "./references"
import { changedLines, changesToText, type LineEdits } from "./script-edits"
import { TONE, Clamp } from "./ui"
import type { Portal } from "./use-portal"
import type { Entry } from "./types"

/**
 * Revisión de corrido: una pieza a la vez, a pantalla completa.
 * - La cola es una foto de lo pendiente al abrir (no se mueve mientras se revisa).
 * - Se puede volver a una pieza anterior y cambiar la decisión.
 * - Atajos (escritorio): ← → navegar · A aprobar · C pedir cambios · Esc salir.
 */
export function ReviewMode({ portal, queue, startIndex = 0, onClose }: {
  portal: Portal
  queue: string[]
  startIndex?: number
  onClose: () => void
}) {
  const { find, getStatus, getFeedback, decide } = portal
  const [idx, setIdx] = useState(Math.min(startIndex, queue.length))
  const [changing, setChanging] = useState(false)
  const [advancing, setAdvancing] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const entries = useMemo(() => queue.map((id) => find(id)).filter((e): e is Entry => !!e), [queue, find])
  const total = entries.length
  const current = idx < total ? entries[idx] : null

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const goTo = useCallback((i: number) => {
    setChanging(false)
    setAdvancing(false)
    setIdx(Math.max(0, Math.min(total, i)))
  }, [total])

  const afterDecision = useCallback(() => {
    setChanging(false)
    setAdvancing(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => { setAdvancing(false); setIdx((i) => Math.min(total, i + 1)) }, 380)
  }, [total])

  // Ediciones del cliente al guion, por pieza (sobreviven si va y vuelve entre piezas).
  const [edits, setEdits] = useState<Record<string, LineEdits>>({})
  const changes = useMemo(() => (current ? changedLines(current.pieza, edits[current.pieza.id]) : []), [current, edits])
  const hasEdits = changes.length > 0
  const editLine = useCallback((n: number, text: string | undefined) => {
    if (!current) return
    const id = current.pieza.id
    setEdits((prev) => {
      const { [n]: _old, ...rest } = prev[id] ?? {}
      void _old
      return { ...prev, [id]: text === undefined ? rest : { ...rest, [n]: text } }
    })
  }, [current])
  const discardEdits = useCallback(() => {
    if (!current) return
    const id = current.pieza.id
    setEdits((prev) => ({ ...prev, [id]: {} }))
  }, [current])

  const approve = useCallback(() => {
    // Con líneas editadas no se aprueba: se envían los cambios (evita aprobar sin querer con la tecla A).
    if (!current || advancing || hasEdits) return
    decide(current.pieza, "aprobada")
    afterDecision()
  }, [current, advancing, hasEdits, decide, afterDecision])

  // Un «pedir cambios» normal: el comentario (si hay) + las líneas editadas, antes → después.
  const sendChanges = useCallback((text: string) => {
    if (!current || advancing) return
    const full = [text.trim(), changesToText(changes)].filter(Boolean).join("\n\n")
    if (!full) return
    decide(current.pieza, "cambios", full)
    setEdits((prev) => ({ ...prev, [current.pieza.id]: {} }))
    afterDecision()
  }, [current, advancing, changes, decide, afterDecision])

  // Atajos de teclado + bloquear el scroll de la página de fondo.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = "hidden"
    function onKey(e: KeyboardEvent) {
      // Con un visor abierto encima (video o imagen en grande), el teclado es suyo: Esc lo cierra a él, no a la revisión.
      if (document.querySelector("[data-lightbox]")) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT")) {
        if (e.key === "Escape") setChanging(false)
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "Escape") onClose()
      else if (e.key === "ArrowRight") goTo(idx + 1)
      else if (e.key === "ArrowLeft") goTo(idx - 1)
      else if (e.key.toLowerCase() === "a") approve()
      else if (e.key.toLowerCase() === "c" && current) { e.preventDefault(); setChanging(true) }
    }
    window.addEventListener("keydown", onKey)
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev }
  }, [idx, goTo, approve, current, onClose])

  const summary = useMemo(() => {
    let apr = 0, cam = 0, pend = 0
    for (const e of entries) {
      const st = getStatus(e.pieza)
      if (st === "aprobada") apr++
      else if (st === "cambios") cam++
      else pend++
    }
    return { apr, cam, pend }
  }, [entries, getStatus])

  const status = current ? getStatus(current.pieza) : null
  const feedback = current ? getFeedback(current.pieza) : null
  const next = idx + 1 < total ? entries[idx + 1] : null

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-p-navy text-white" role="dialog" aria-modal="true" aria-label="Revisión de piezas">
      {/* Barra superior: salir + segmentos de progreso */}
      <div className="flex shrink-0 items-center gap-3 px-4 pb-2 pt-3 sm:px-6 sm:pt-4">
        <button onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20" aria-label="Salir de la revisión">
          <X className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold">{current ? current.concepto.nombre || "Concepto" : "Revisión terminada"}</p>
          {current ? (
            <p className="flex items-center gap-1.5 truncate text-[11.5px] font-medium text-white/75">
              <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: current.servicio.color ?? "#9aa1ad" }} />{current.servicio.nombre}
            </p>
          ) : (
            <p className="truncate text-[11px] text-white/55">{`${total} pieza${total === 1 ? "" : "s"} revisada${total === 1 ? "" : "s"}`}</p>
          )}
        </div>
        {current && <span className="text-[12px] font-semibold tabular-nums text-white/70">{idx + 1} / {total}</span>}
      </div>
      <div className="flex shrink-0 gap-1 px-4 pb-2 sm:px-6" role="tablist" aria-label="Piezas">
        {entries.map((e, i) => {
          const st = getStatus(e.pieza)
          const color = st === "aprobada" ? "bg-p-green-dot" : st === "cambios" ? "bg-p-rose-dot" : i === idx ? "bg-white" : "bg-white/25"
          return (
            <button key={e.pieza.id} onClick={() => goTo(i)} className="group flex-1 py-1.5" aria-label={`Pieza ${i + 1}`} aria-selected={i === idx} role="tab">
              <span className={`block h-1 rounded-full transition-all ${color} ${i === idx ? "scale-y-150" : "opacity-90 group-hover:opacity-100"}`} />
            </button>
          )
        })}
      </div>

      {current ? (
        <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_420px]">
          {/* Escenario */}
          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4 py-4 sm:px-8">
            <div key={current.pieza.id} className="flex w-full flex-col gap-4 animate-in fade-in zoom-in-95 duration-300 lg:flex-row lg:items-start lg:justify-center lg:gap-6">
              {current.pieza.tipo === "guion" && (current.pieza.referencias?.length || current.pieza.briefUrl) ? (
                <>
                  <div className="lg:hidden"><ReferenceStrip referencias={current.pieza.referencias} briefUrl={current.pieza.briefUrl} tone="dark" /></div>
                  <div className="hidden shrink-0 lg:block"><ReferenceStrip referencias={current.pieza.referencias} briefUrl={current.pieza.briefUrl} layout="column" tone="dark" /></div>
                </>
              ) : null}
              <div className="min-w-0 flex-1 lg:max-w-2xl">
                {current.pieza.tipo === "guion" ? (
                  <PieceViewer pieza={current.pieza} height="min(70dvh, 760px)" edits={edits[current.pieza.id]} onEdit={editLine} />
                ) : (
                  <PieceViewer pieza={current.pieza} height="min(58dvh, 660px)" />
                )}
              </div>
            </div>
            {advancing && status && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-p-navy/70 backdrop-blur-[2px] animate-in fade-in duration-150">
                <span className={`flex h-20 w-20 items-center justify-center rounded-full ${status === "aprobada" ? "bg-p-green-dot" : "bg-p-amber-dot"} text-p-ink shadow-xl animate-in zoom-in-50 duration-200`}>
                  {status === "aprobada" ? <Check className="h-9 w-9" strokeWidth={3} /> : <MessageSquareText className="h-8 w-8" />}
                </span>
              </div>
            )}
            <button onClick={() => goTo(idx - 1)} disabled={idx === 0} className="absolute left-3 top-1/2 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20 disabled:opacity-0 lg:flex" aria-label="Pieza anterior">
              <ArrowLeft className="h-4 w-4" />
            </button>
          </div>

          {/* Panel de decisión */}
          <div className="flex shrink-0 flex-col gap-4 rounded-t-3xl bg-p-surface px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 text-p-ink lg:overflow-y-auto lg:rounded-none lg:px-7 lg:py-7">
            <div>
              {/* De qué línea de producto es: lo primero que lee el cliente en el panel. */}
              <p className="mb-2.5 flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.12em] text-p-ink-2">
                <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: current.servicio.color ?? "#9aa1ad" }} />
                <span className="truncate">{current.servicio.nombre}</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {current.concepto.angulo && (
                  <span className="rounded-md bg-p-navy px-2 py-0.5 text-[10.5px] font-semibold text-white">{current.concepto.angleEmoji ? `${current.concepto.angleEmoji} ` : ""}{current.concepto.angulo}</span>
                )}
                {status && status !== "pendiente" && (
                  <span className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-semibold ${TONE[status].soft} ${TONE[status].line} ${TONE[status].text}`}>
                    {status === "aprobada" ? "✓ Aprobada" : "Cambios pedidos"}
                  </span>
                )}
              </div>
              <h2 className="mt-2 text-[19px] font-semibold leading-snug tracking-tight">{current.pieza.titulo}</h2>
              <p className="mt-0.5 text-[12px] text-p-mute">{current.pieza.sub}</p>
              {status === "cambios" && feedback && (
                <p className="mt-3 rounded-2xl bg-p-rose-soft px-3.5 py-2.5 text-[12.5px] leading-relaxed text-p-rose"><strong>Tu comentario:</strong> <Clamp text={feedback} lines={3} /></p>
              )}
              {current.concepto.estrategia.porque && !changing && (
                <p className="mt-3 hidden text-[12.5px] leading-relaxed text-p-ink-2 lg:block">
                  <span className="font-semibold text-p-ink">Por qué esta idea: </span>
                  <Clamp text={current.concepto.estrategia.porque} lines={3} />
                </p>
              )}
            </div>

            {changing ? (
              <div className="flex flex-col gap-2">
                {hasEdits && <p className="text-[12px] text-p-amber">Se enviará junto con tus {changes.length === 1 ? "cambios a 1 línea" : `cambios a ${changes.length} líneas`}.</p>}
                <FeedbackForm pieza={current.pieza} onCancel={() => setChanging(false)} onSubmit={sendChanges} />
              </div>
            ) : hasEdits ? (
              <div className="flex flex-col gap-2.5">
                <p className="rounded-2xl bg-p-amber-soft px-3.5 py-2.5 text-[12.5px] leading-relaxed text-p-amber">
                  Cambiaste {changes.length === 1 ? "1 línea" : `${changes.length} líneas`}. El equipo las recibe tal cual y te muestra la nueva versión.
                </p>
                <button onClick={() => sendChanges("")} disabled={advancing} className="rounded-2xl bg-p-amber-dot py-3.5 text-[14px] font-semibold text-p-ink shadow-[0_6px_18px_rgba(245,158,11,0.3)] transition hover:brightness-95 active:scale-[0.99] disabled:opacity-60">
                  Enviar mis cambios
                </button>
                <div className="flex items-center justify-between text-[12px] font-medium text-p-mute">
                  <button onClick={() => setChanging(true)} className="transition hover:text-p-ink">+ Agregar un comentario</button>
                  <button onClick={discardEdits} className="transition hover:text-p-ink">Descartar cambios</button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                <div className="flex gap-2.5">
                  <button onClick={() => setChanging(true)} disabled={advancing} className="flex-1 rounded-2xl border border-p-line bg-p-surface py-3.5 text-[13.5px] font-medium text-p-ink-2 transition hover:bg-p-sunken disabled:opacity-50">
                    Pedir cambios <kbd className="ml-1 hidden rounded border border-p-line px-1 text-[10px] text-p-faint lg:inline">C</kbd>
                  </button>
                  <button onClick={approve} disabled={advancing} className="flex-[1.5] rounded-2xl bg-p-green-dot py-3.5 text-[14px] font-semibold text-white shadow-[0_6px_18px_rgba(16,185,129,0.35)] transition hover:brightness-95 active:scale-[0.99] disabled:opacity-60">
                    {current.pieza.tipo === "guion" ? "Aprobar guion" : "Aprobar"} <kbd className="ml-1 hidden rounded border border-white/40 px-1 text-[10px] text-white/80 lg:inline">A</kbd>
                  </button>
                </div>
                <div className="flex items-center justify-between text-[11.5px] text-p-mute">
                  <button onClick={() => goTo(idx - 1)} disabled={idx === 0} className="font-medium transition hover:text-p-ink disabled:invisible lg:hidden">← Anterior</button>
                  <button onClick={() => goTo(idx + 1)} className="ml-auto font-medium transition hover:text-p-ink">
                    {next ? <>Saltar · siguiente: <span className="text-p-ink-2">{next.pieza.titulo}</span></> : "Saltar · última pieza"} →
                  </button>
                </div>
                {current.pieza.tipo === "guion" && <p className="text-[11.5px] leading-relaxed text-p-faint">Al aprobar el guion pasamos a producir el video.</p>}
              </div>
            )}
          </div>
        </div>
      ) : (
        // Resumen final
        <div className="flex flex-1 flex-col items-center justify-center gap-5 px-8 text-center">
          <span className="flex h-20 w-20 items-center justify-center rounded-full bg-p-green-dot text-p-ink shadow-[0_0_0_10px_rgba(16,185,129,0.18)]"><Check className="h-10 w-10" strokeWidth={3} /></span>
          <div>
            <h2 className="text-[26px] font-semibold tracking-tight" style={{ fontFamily: "var(--font-heading)" }}>¡Todo revisado!</h2>
            <p className="mx-auto mt-2 max-w-sm text-[14px] leading-relaxed text-white/65">Gracias. Alpha Marino ya recibió tus respuestas y se pone en marcha.</p>
          </div>
          <div className="flex gap-3">
            <div className="min-w-[110px] rounded-2xl bg-white/10 px-5 py-3"><p className="text-[26px] font-semibold tabular-nums">{summary.apr}</p><p className="text-[11px] text-white/60">aprobada{summary.apr === 1 ? "" : "s"}</p></div>
            <div className="min-w-[110px] rounded-2xl bg-white/10 px-5 py-3"><p className="text-[26px] font-semibold tabular-nums">{summary.cam}</p><p className="text-[11px] text-white/60">con cambios</p></div>
            {summary.pend > 0 && <div className="min-w-[110px] rounded-2xl bg-white/10 px-5 py-3"><p className="text-[26px] font-semibold tabular-nums">{summary.pend}</p><p className="text-[11px] text-white/60">sin responder</p></div>}
          </div>
          <div className="flex gap-2.5">
            {total > 0 && <button onClick={() => goTo(total - 1)} className="rounded-2xl border border-white/25 px-5 py-3 text-[13px] font-medium text-white/85 transition hover:bg-white/10">← Volver a la última</button>}
            <button onClick={onClose} className="rounded-2xl bg-white px-7 py-3 text-[13.5px] font-semibold text-p-navy transition hover:bg-white/90">Volver al inicio</button>
          </div>
        </div>
      )}
    </div>
  )
}
