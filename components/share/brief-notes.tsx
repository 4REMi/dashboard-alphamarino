"use client"

import { useState, useTransition } from "react"
import { TriangleAlert } from "lucide-react"
import { updateBriefNotes } from "@/lib/actions/creatives"

interface Props {
  briefId: string
  projectId: string
  initialNotes: string | null
  editable: boolean
}

export function BriefNotes({ briefId, projectId, initialNotes, editable }: Props) {
  const [editing, setEditing] = useState(false)
  const [notes, setNotes] = useState(initialNotes ?? "")
  const [isPending, startTransition] = useTransition()

  if (!editable && !initialNotes) return null

  function handleSave() {
    startTransition(async () => {
      await updateBriefNotes(briefId, projectId, notes)
      setEditing(false)
    })
  }

  return (
    <section className="overflow-hidden rounded-3xl border border-p-amber-line bg-p-amber-soft">
      <div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
        <p className="flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.14em] text-p-amber">
          <TriangleAlert className="h-4 w-4" /> Notas importantes
        </p>
        {editable && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="text-[12.5px] font-semibold text-p-amber underline-offset-2 hover:underline">
            {initialNotes ? "Editar" : "Agregar nota"}
          </button>
        )}
      </div>

      {editing ? (
        <div className="space-y-3 px-6 pb-5">
          <textarea
            autoFocus
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={4}
            placeholder="Ej. Hay que usar sí o sí el hook «¿Sabías que...?». Usar el video 2 como referencia de ritmo. No usar música con letra."
            style={{ outline: "none", boxShadow: "none" }}
            className="w-full resize-none rounded-2xl border border-p-amber-line bg-white px-4 py-3 text-[14px] leading-relaxed text-p-ink transition-colors placeholder:text-p-faint focus:border-p-amber-dot"
          />
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => { setNotes(initialNotes ?? ""); setEditing(false) }} className="rounded-xl px-4 py-2 text-[13px] font-medium text-p-mute transition hover:bg-white/60">
              Cancelar
            </button>
            <button type="button" onClick={handleSave} disabled={isPending} className="rounded-xl bg-p-navy px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-p-navy-2 disabled:opacity-50">
              {isPending ? "Guardando…" : "Guardar"}
            </button>
          </div>
        </div>
      ) : (
        initialNotes && (
          <div className="px-6 pb-6">
            <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-p-ink">{initialNotes}</p>
          </div>
        )
      )}
    </section>
  )
}
