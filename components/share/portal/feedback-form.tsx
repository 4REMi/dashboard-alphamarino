"use client"

import { useState } from "react"
import type { Pieza } from "./types"

const REASONS: Record<Pieza["tipo"], string[]> = {
  guion: ["Cambiar el gancho", "Ajustar el tono", "Datos incorrectos", "Muy largo", "Otro enfoque"],
  video: ["Ajustar el texto", "Cambiar la música", "Ritmo / edición", "Cambiar el gancho", "Otro enfoque"],
  imagen: ["Ajustar el texto", "Cambiar la imagen", "Colores / marca", "Otro enfoque"],
}

/**
 * Pedir cambios sin escribir un ensayo: motivos rápidos (se pueden combinar)
 * + detalle opcional. Se envía como un solo texto para el equipo.
 */
export function FeedbackForm({ pieza, onCancel, onSubmit, autoFocus = true, tone = "light" }: {
  pieza: Pieza
  onCancel: () => void
  onSubmit: (text: string) => void
  autoFocus?: boolean
  tone?: "light" | "dark"
}) {
  const [picked, setPicked] = useState<string[]>([])
  const [detail, setDetail] = useState("")
  const toggle = (r: string) => setPicked((p) => (p.includes(r) ? p.filter((x) => x !== r) : [...p, r]))
  const text = [picked.join(" · "), detail.trim()].filter(Boolean).join("\n")
  const dark = tone === "dark"

  return (
    <div className="flex flex-col gap-3">
      <p className={`text-[12px] font-semibold ${dark ? "text-white" : "text-p-ink"}`}>¿Qué te gustaría cambiar?</p>
      <div className="flex flex-wrap gap-1.5">
        {REASONS[pieza.tipo].map((r) => {
          const on = picked.includes(r)
          return (
            <button
              key={r}
              type="button"
              onClick={() => toggle(r)}
              aria-pressed={on}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-medium transition ${
                on
                  ? "border-p-amber-dot bg-p-amber-soft text-p-amber"
                  : dark ? "border-white/20 text-white/80 hover:border-white/40" : "border-p-line bg-p-surface text-p-ink-2 hover:border-p-faint"
              }`}
            >
              {r}
            </button>
          )
        })}
      </div>
      <textarea
        value={detail}
        onChange={(e) => setDetail(e.target.value)}
        placeholder="Cuéntanos más (opcional)…"
        rows={3}
        autoFocus={autoFocus}
        style={{ outline: "none", boxShadow: "none" }}
        className={`w-full resize-none rounded-2xl border px-3.5 py-3 text-[13px] leading-relaxed transition-colors focus:border-p-accent ${
          dark ? "border-white/20 bg-white/5 text-white placeholder:text-white/40" : "border-p-line bg-p-surface text-p-ink placeholder:text-p-faint"
        }`}
      />
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className={`flex-1 rounded-2xl border py-3 text-[13px] font-medium transition ${dark ? "border-white/20 text-white/80 hover:bg-white/10" : "border-p-line text-p-mute hover:bg-p-sunken"}`}>
          Cancelar
        </button>
        <button
          type="button"
          onClick={() => text && onSubmit(text)}
          disabled={!text}
          className="flex-[1.4] rounded-2xl bg-p-amber-dot py-3 text-[13px] font-semibold text-p-ink transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Enviar cambios
        </button>
      </div>
    </div>
  )
}
