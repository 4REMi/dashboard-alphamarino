"use client"

import { useState } from "react"
import type { Pieza, Status } from "./types"

// Tono por estado: ámbar = te toca, rosa = el equipo ajusta, verde = aprobado.
export const TONE: Record<Status, { label: string; short: string; dot: string; soft: string; line: string; text: string }> = {
  pendiente: { label: "Por revisar", short: "Por revisar", dot: "bg-p-amber-dot", soft: "bg-p-amber-soft", line: "border-p-amber-line", text: "text-p-amber" },
  cambios:   { label: "El equipo está ajustando", short: "En ajustes", dot: "bg-p-rose-dot", soft: "bg-p-rose-soft", line: "border-p-rose-line", text: "text-p-rose" },
  aprobada:  { label: "Aprobado", short: "Aprobada", dot: "bg-p-green-dot", soft: "bg-p-green-soft", line: "border-p-green-line", text: "text-p-green" },
}

export const FUNNEL_STYLE: Record<string, string> = {
  TOF: "bg-sky-50 text-sky-800",
  MOF: "bg-violet-50 text-violet-800",
  BOF: "bg-emerald-50 text-emerald-800",
}

const SINGULAR: Record<string, string> = { Conversaciones: "conversación", Leads: "lead", Compras: "compra", Clics: "clic", Registros: "registro", Resultados: "resultado" }
export const singular = (label: string) => SINGULAR[label] ?? "resultado"

export const money = (v: number, cur: string | null) =>
  `$${v.toLocaleString("en-US", { maximumFractionDigits: v < 100 ? 2 : 0 })}${cur ? ` ${cur}` : ""}`

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Barra segmentada aprobadas / en ajustes / por revisar. */
export function StatusBar({ apr, cam, pend, className = "h-1.5", dark }: { apr: number; cam: number; pend: number; className?: string; dark?: boolean }) {
  const total = apr + cam + pend || 1
  return (
    <span className={`flex w-full overflow-hidden rounded-full ${dark ? "bg-white/15" : "bg-p-sunken"} ${className}`} role="img" aria-label={`${apr} aprobadas, ${cam} en ajustes, ${pend} por revisar`}>
      <span className="bg-p-green-dot transition-all duration-500" style={{ width: `${(apr / total) * 100}%` }} />
      <span className="bg-p-rose-dot transition-all duration-500" style={{ width: `${(cam / total) * 100}%` }} />
      <span className="bg-p-amber-dot transition-all duration-500" style={{ width: `${(pend / total) * 100}%` }} />
    </span>
  )
}

/** Miniatura de una pieza (guion = hoja, video = frame con play, imagen). */
export function Thumb({ pieza, className = "" }: { pieza: Pieza; className?: string }) {
  if (pieza.tipo === "guion") {
    return (
      <span className={`flex flex-col justify-center gap-1 bg-p-amber-soft px-2.5 py-2 ${className}`} aria-hidden>
        {[70, 95, 55, 80].map((w, i) => <span key={i} className="h-[3px] rounded-full bg-p-amber-line" style={{ width: `${w}%` }} />)}
      </span>
    )
  }
  const src = pieza.thumbUrl ?? (pieza.tipo === "imagen" ? pieza.mediaUrl : null)
  return (
    <span className={`relative block overflow-hidden bg-p-navy ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src ? <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" /> : null}
      {pieza.tipo === "video" && (
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/45 text-[10px] text-white backdrop-blur-sm">▶</span>
        </span>
      )}
    </span>
  )
}

/** Texto largo recortado con "Ver completo". */
export function Clamp({ text, lines = 2 }: { text: string; lines?: number }) {
  const [open, setOpen] = useState(false)
  const long = text.length > lines * 62
  return (
    <span className="block">
      <span className="block whitespace-pre-line" style={open || !long ? undefined : { display: "-webkit-box", WebkitLineClamp: lines, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{text}</span>
      {long && (
        <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); setOpen((v) => !v) }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); setOpen((v) => !v) } }}
          className="mt-0.5 inline-block cursor-pointer text-[11px] font-semibold opacity-70 hover:opacity-100">
          {open ? "Ver menos" : "Ver completo"}
        </span>
      )}
    </span>
  )
}

export function Toast({ message, onClose }: { message: string | null; onClose: () => void }) {
  if (!message) return null
  return (
    <div role="alert" className="fixed inset-x-4 bottom-20 z-[70] mx-auto flex max-w-md items-start gap-3 rounded-2xl bg-p-ink px-4 py-3 text-[13px] leading-snug text-white shadow-[0_12px_40px_rgba(18,21,28,0.35)] lg:bottom-6">
      <span className="flex-1">{message}</span>
      <button onClick={onClose} className="text-white/60 hover:text-white" aria-label="Cerrar aviso">✕</button>
    </div>
  )
}
