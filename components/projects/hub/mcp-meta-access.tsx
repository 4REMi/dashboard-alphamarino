"use client"

import { useState } from "react"
import Link from "next/link"
import { Lock, Plug, Loader2 } from "lucide-react"
import { setProjectMcpMeta, setProjectMcpMetaPerson, type ProjectAiPermissions, type McpAccessLevel, type McpPersonAccess } from "@/lib/actions/ai-permissions"
import { cn } from "@/lib/utils"

// Sección "Conexión MCP" de la tarjeta Cuenta publicitaria: qué puede hacer la
// IA del equipo (vía MCP) con las campañas de Meta de este proyecto, y el
// desglose por persona. Solo admin cambia los interruptores.

const LEVELS: { key: McpAccessLevel; label: string }[] = [
  { key: "nada", label: "Sin acceso" },
  { key: "lee", label: "Solo lee" },
  { key: "edita", label: "Edita" },
]
const RANK: Record<McpAccessLevel, number> = { nada: 0, lee: 1, edita: 2 }
const LABEL: Record<McpAccessLevel, string> = { nada: "Sin acceso", lee: "Solo lee", edita: "Edita" }
const ROLE = { admin: "Admin", subadmin: "Subadmin", employee: "Empleado" } as const

function Switch({ on, disabled, onClick, label }: { on: boolean; disabled?: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50", on ? "bg-violet-600" : "bg-muted-foreground/30")}
    >
      <span className={cn("inline-block size-4 rounded-full bg-white shadow transition-transform", on ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  )
}

export function McpMetaAccess({ projectId, initial, canToggle }: { projectId: string; initial: ProjectAiPermissions; canToggle: boolean }) {
  const [state, setState] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savingPerson, setSavingPerson] = useState<string | null>(null)

  async function setPerson(person: McpPersonAccess, level: McpAccessLevel) {
    if (level === person.level) return
    const prev = state
    setSavingPerson(person.id)
    setError(null)
    setState({ ...state, people: state.people.map((x) => (x.id === person.id ? { ...x, level, setting: level } : x)) })
    try {
      setState(await setProjectMcpMetaPerson(projectId, person.id, level))
    } catch (e) {
      setState(prev)
      setError(e instanceof Error ? e.message : "No se pudo guardar")
    } finally {
      setSavingPerson(null)
    }
  }

  async function save(read: boolean, write: boolean) {
    if (write && !state.metaWrite && !confirm("¿Permitir que la IA (MCP) MODIFIQUE las campañas de Meta de este proyecto? Aplica a quienes tengan el permiso personal de editar.")) return
    const prev = state
    setSaving(true)
    setError(null)
    setState({ ...state, metaRead: read, metaWrite: read && write })
    try {
      setState(await setProjectMcpMeta(projectId, { read, write }))
    } catch (e) {
      setState(prev)
      setError(e instanceof Error ? e.message : "No se pudo guardar")
    } finally {
      setSaving(false)
    }
  }

  const rows: { key: "read" | "write"; label: string; desc: string; on: boolean; disabled: boolean; toggle: () => void }[] = [
    {
      key: "read",
      label: "Leer campañas",
      desc: "Estado, métricas, anuncios, segmentación y públicos.",
      on: state.metaRead,
      disabled: false,
      toggle: () => save(!state.metaRead, state.metaRead ? false : state.metaWrite),
    },
    {
      key: "write",
      label: "Editar campañas",
      desc: "Pausar o activar, presupuesto, renombrar, duplicar, crear y editar anuncios.",
      on: state.metaWrite,
      disabled: !state.metaRead,
      toggle: () => save(state.metaRead, !state.metaWrite),
    },
  ]

  return (
    <div className="mt-4 overflow-hidden rounded-lg border border-border">
      <div className="flex items-center gap-2 border-b border-border bg-muted/30 px-3 py-2">
        <Plug className="size-3.5 text-muted-foreground" aria-hidden />
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Conexión MCP · Meta Ads</p>
        {!canToggle && <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground"><Lock className="size-3" aria-hidden />Solo admin</span>}
      </div>
      <div className="divide-y divide-border/60">
        {rows.map((r) => (
          <div key={r.key} className="flex items-start gap-3 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className={cn("text-sm font-medium", r.disabled ? "text-muted-foreground" : "text-foreground")}>{r.label}</p>
              <p className="text-xs text-muted-foreground">{r.key === "write" && r.disabled ? "Primero enciende Leer." : r.desc}</p>
            </div>
            {canToggle ? (
              <Switch on={r.on} disabled={saving || r.disabled} onClick={r.toggle} label={r.label} />
            ) : (
              <span className="text-xs text-muted-foreground">{r.on ? "Encendido" : "Apagado"}</span>
            )}
          </div>
        ))}
      </div>
      {error && <p className="px-3 pb-2 text-xs text-destructive">{error}</p>}
      <div className="border-t border-border bg-muted/20 px-3 py-2.5">
        <p className="text-xs font-medium text-foreground">Quién puede qué en este proyecto</p>
        {state.people.length === 0 ? (
          <p className="mt-1.5 text-xs text-muted-foreground">Nadie además de ti.</p>
        ) : (
          <ul className="mt-1 divide-y divide-border/50">
            {state.people.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
                <div className="min-w-[12rem] flex-1">
                  <p className="truncate text-sm text-foreground">{p.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {ROLE[p.role]}
                    {p.role !== "admin" && p.capReason && (
                      <>
                        {" · "}{p.capReason}
                        {canToggle && p.capReason.startsWith("Su perfil") && (
                          <> · <Link href={`/employees/${p.id}`} className="underline underline-offset-2 hover:text-foreground">cambiar</Link></>
                        )}
                      </>
                    )}
                  </p>
                </div>
                {p.role === "admin" ? (
                  <span className="text-xs text-muted-foreground">Acceso total</span>
                ) : canToggle ? (
                  <div className="flex items-center gap-2">
                    {savingPerson === p.id && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden />}
                    <div role="radiogroup" aria-label={`Acceso de ${p.name}`} className="inline-flex rounded-md border border-border bg-background p-0.5">
                      {LEVELS.map((l) => {
                        const blocked = RANK[l.key] > RANK[p.cap]
                        const active = p.level === l.key
                        return (
                          <button
                            key={l.key}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            disabled={blocked || savingPerson !== null}
                            title={blocked ? `No disponible: ${p.capReason.toLowerCase()}` : undefined}
                            onClick={() => setPerson(p, l.key)}
                            className={cn(
                              "rounded px-2 py-1 text-xs font-medium transition-colors",
                              active
                                ? l.key === "edita" ? "bg-violet-600 text-white" : l.key === "lee" ? "bg-sky-600 text-white" : "bg-foreground/80 text-background"
                                : blocked ? "cursor-not-allowed text-muted-foreground/40" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                            )}
                          >
                            {l.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <span className="text-xs text-foreground">{LABEL[p.level]}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[11px] text-muted-foreground">
          Cada persona queda con lo más bajo entre: lo que elijas aquí, su perfil (Permisos) y los interruptores de arriba. Los empleados solo operan en proyectos donde son miembros.
          {state.updatedBy && state.updatedAt && <> Último cambio: {state.updatedBy}, {new Date(state.updatedAt).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" })}.</>}
        </p>
      </div>
    </div>
  )
}
