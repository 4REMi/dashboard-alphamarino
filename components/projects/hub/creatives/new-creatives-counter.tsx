"use client"

import { useState, useTransition } from "react"
import { Pencil, Sparkles } from "lucide-react"
import { setNewCreativesGoal } from "@/lib/actions/creatives"
import { cn } from "@/lib/utils"

/**
 * «Creativos nuevos: 3 de 4» del ciclo que se está viendo. Cuenta piezas cuya
 * versión original nació en este ciclo (las versiones corregidas no cuentan).
 * La meta es por proyecto (cada cliente tiene la suya); sin meta solo se cuenta.
 * Tocar el conteo filtra el tracker a «Solo nuevos».
 */
export function NewCreativesCounter({ projectId, count, goal, canEditGoal, onlyNew, onToggleOnlyNew }: {
  projectId: string
  count: number
  goal: number | null
  canEditGoal: boolean
  onlyNew: boolean
  onToggleOnlyNew: () => void
}) {
  const [savedGoal, setSavedGoal] = useState<number | null>(goal)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(goal === null ? "" : String(goal))
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const met = savedGoal !== null && savedGoal > 0 && count >= savedGoal
  const behind = savedGoal !== null && savedGoal > 0 && count < savedGoal

  function save() {
    const trimmed = draft.trim()
    const next = trimmed === "" ? null : Number(trimmed)
    if (next !== null && (!Number.isFinite(next) || next < 0)) { setError("Escribe un número (o déjalo vacío para quitar la meta)."); return }
    const prev = savedGoal
    setSavedGoal(next === null ? null : Math.round(next))
    setEditing(false)
    setError(null)
    startTransition(async () => {
      const r = await setNewCreativesGoal(projectId, next).catch(() => ({ error: "No se pudo guardar la meta." }))
      if (r.error) { setSavedGoal(prev); setDraft(prev === null ? "" : String(prev)); setError(r.error) }
    })
  }

  return (
    <div className="flex flex-col items-end gap-0.5">
      <div className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs",
        met ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
          : behind ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          : "border-border bg-background text-muted-foreground",
      )}>
        <Sparkles className="h-3.5 w-3.5" />
        <button type="button" onClick={onToggleOnlyNew} aria-pressed={onlyNew}
          title={onlyNew ? "Mostrar todos los creativos del ciclo" : "Ver solo los creativos nuevos de este ciclo"}
          className={cn("font-medium hover:underline", onlyNew && "underline")}>
          Creativos nuevos: <span className="tabular-nums font-semibold">{count}</span>
          {savedGoal !== null && <> de <span className="tabular-nums font-semibold">{savedGoal}</span></>}
          {onlyNew && " · viendo solo nuevos"}
        </button>
        {canEditGoal && !editing && (
          <button type="button" onClick={() => { setDraft(savedGoal === null ? "" : String(savedGoal)); setEditing(true) }} disabled={isPending}
            title="Meta de creativos nuevos por ciclo de este proyecto" aria-label="Editar meta de creativos nuevos"
            className="ml-0.5 rounded p-0.5 opacity-70 hover:opacity-100"><Pencil className="h-3 w-3" /></button>
        )}
        {editing && (
          <form onSubmit={(e) => { e.preventDefault(); save() }} className="flex items-center gap-1">
            <label htmlFor={`goal-${projectId}`} className="sr-only">Meta por ciclo</label>
            <input id={`goal-${projectId}`} autoFocus type="number" min={0} inputMode="numeric" value={draft} onChange={(e) => setDraft(e.target.value)}
              placeholder="Meta" className="h-6 w-14 rounded border border-border bg-background px-1.5 text-xs text-foreground" />
            <button type="submit" className="rounded bg-primary px-1.5 py-0.5 text-[11px] font-medium text-primary-foreground">Guardar</button>
            <button type="button" onClick={() => { setEditing(false); setError(null) }} className="px-1 text-[11px] text-muted-foreground hover:text-foreground">Cancelar</button>
          </form>
        )}
      </div>
      {error && <span className="text-[11px] text-destructive">{error}</span>}
    </div>
  )
}
