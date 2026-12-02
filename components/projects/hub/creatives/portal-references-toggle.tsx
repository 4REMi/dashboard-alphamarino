"use client"

import { useState, useTransition } from "react"
import { Film } from "lucide-react"
import { setClientPortalReferences } from "@/lib/actions/projects"
import { cn } from "@/lib/utils"

/**
 * Interruptor «Referencias en el panel», junto a «Panel del cliente».
 * Encendido: el cliente ve, junto a cada guion, las miniaturas de las
 * referencias de su brief y el enlace al brief completo (para clientes con
 * equipo de producción). Se guarda en el proyecto; si falla, vuelve a como estaba.
 */
export function PortalReferencesToggle({ projectId, initial }: { projectId: string; initial: boolean }) {
  const [on, setOn] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function toggle() {
    const next = !on
    setOn(next)
    setError(null)
    startTransition(async () => {
      const res = await setClientPortalReferences(projectId, next).catch(() => ({ error: "No se pudo guardar el ajuste." }))
      if (res.error) {
        setOn(!next)
        setError(res.error)
      }
    })
  }

  return (
    <div className="flex flex-col items-end gap-0.5">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={toggle}
        disabled={isPending}
        title="Muestra al cliente las referencias (videos e imágenes) de cada guion y el enlace al brief completo. Útil si el cliente tiene su propio equipo de producción."
        className={cn(
          "inline-flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:opacity-60",
          on ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300" : "border-border bg-background text-muted-foreground hover:text-foreground",
        )}
      >
        <Film className="h-3.5 w-3.5" />
        Referencias en el panel
        <span className={cn("relative h-4 w-7 rounded-full transition-colors", on ? "bg-emerald-500" : "bg-muted-foreground/30")} aria-hidden>
          <span className={cn("absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all", on ? "left-3.5" : "left-0.5")} />
        </span>
      </button>
      {error && <span className="text-[11px] text-destructive">{error}</span>}
    </div>
  )
}
