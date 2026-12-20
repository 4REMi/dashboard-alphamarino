"use client"

import { useState, useTransition } from "react"
import { Loader2 } from "lucide-react"
import { setWatcherAccess, type WatcherAccess } from "@/lib/actions/watcher-access"
import { cn } from "@/lib/utils"

// Debajo del permiso "MCP · Watcher de WhatsApp" en la ficha de un subadmin:
// en qué grupos del número de los agentes puede usar a Arturo. Solo admin.

export function WatcherGroupsAccess({ profileId, initial }: { profileId: string; initial: WatcherAccess }) {
  const [state, setState] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function save(next: WatcherAccess) {
    const prev = state
    setState(next)
    setError(null)
    startTransition(async () => {
      try {
        setState(await setWatcherAccess(profileId, { all: next.all, chatIds: next.groups.filter((g) => g.allowed).map((g) => g.id) }))
      } catch (e) {
        setState(prev)
        setError(e instanceof Error ? e.message : "No se pudo guardar")
      }
    })
  }

  const chosen = state.groups.filter((g) => g.allowed).length

  return (
    <div className="mt-1 mb-2 ml-1 rounded-lg border border-border/60 bg-muted/30 p-3 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-foreground">Grupos donde puede usarlo</p>
        {isPending && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
      </div>
      <div className="flex gap-2">
        {[
          { all: true, label: "Todos (incluye los nuevos)" },
          { all: false, label: `Solo los que elija (${chosen})` },
        ].map((opt) => (
          <button
            key={String(opt.all)}
            type="button"
            disabled={isPending}
            onClick={() => state.all !== opt.all && save({ ...state, all: opt.all })}
            className={cn(
              "rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-60",
              state.all === opt.all ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>
      {!state.all && (
        state.groups.length ? (
          <ul className="space-y-1.5">
            {state.groups.map((g) => (
              <li key={g.id}>
                <label className="flex items-start gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={g.allowed}
                    disabled={isPending}
                    onChange={() => save({ ...state, groups: state.groups.map((x) => (x.id === g.id ? { ...x, allowed: !x.allowed } : x)) })}
                  />
                  <span className="min-w-0">
                    <span className="text-foreground">{g.name}</span>
                    <span className="block text-xs text-muted-foreground">{g.projectName ? `Proyecto: ${g.projectName}` : "Sin proyecto"}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">El número de los agentes todavía no escucha ningún grupo.</p>
        )
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}
