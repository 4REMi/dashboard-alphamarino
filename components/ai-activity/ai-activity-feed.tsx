"use client"

import { useMemo, useState } from "react"
import { Bot, ChevronDown, FolderKanban, History, Search, Sparkles, UserRound } from "lucide-react"
import { cn } from "@/lib/utils"
import { EmptyState, StatTile, fieldCls } from "@/components/ai-activity/ui"

export type AiActivityRow = {
  id: string
  created_at: string
  actor: string
  platform: string | null
  summary: string
  reason: string | null
  project: { id: string; name: string } | null
  requester: { full_name: string } | null
}

const ACTOR: Record<string, string> = { claude_mcp: "Claude (MCP)", agente: "Agente" }
const PLATFORM: Record<string, string> = { meta: "Meta", entregables: "Entregables" }
const GAP_MS = 30 * 60_000

// Sesión = mismo proyecto, misma IA y quien la pidió, sin pausas de >30 min.
function sessions(rows: AiActivityRow[]) {
  const out: AiActivityRow[][] = []
  for (const r of rows) {
    const last = out[out.length - 1]
    const prev = last?.[last.length - 1]
    if (prev && prev.project?.id === r.project?.id && prev.actor === r.actor && prev.requester?.full_name === r.requester?.full_name
      && Date.parse(prev.created_at) - Date.parse(r.created_at) < GAP_MS) last.push(r)
    else out.push([r])
  }
  return out
}

const TZ = "America/Mexico_City"
const time = (d: string) => new Date(d).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: TZ })
const dayKey = (d: string) => new Date(d).toLocaleDateString("en-CA", { timeZone: TZ })
function dayLabel(d: string, now: number) {
  const k = dayKey(d)
  const today = dayKey(new Date(now).toISOString())
  const yesterday = dayKey(new Date(now - 86_400_000).toISOString())
  if (k === today) return "Hoy"
  if (k === yesterday) return "Ayer"
  return new Date(d).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", timeZone: TZ })
}
const ago = (d: string, now: number) => {
  const m = Math.round((now - Date.parse(d)) / 60_000)
  if (m < 60) return `hace ${Math.max(1, m)} min`
  const h = Math.round(m / 60)
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`
}
const clean = (s: string) => s.replace(/\*\*/g, "")

export function AiActivityFeed({ rows, total }: { rows: AiActivityRow[]; total: number }) {
  const [project, setProject] = useState("")
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [now] = useState(() => Date.now())
  const projects = useMemo(() => [...new Map(rows.filter((r) => r.project).map((r) => [r.project!.id, r.project!.name])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [rows])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows.filter((r) => (!project || r.project?.id === project) && (!q || `${r.summary} ${r.reason ?? ""} ${r.project?.name ?? ""} ${r.requester?.full_name ?? ""}`.toLowerCase().includes(q)))
  }, [rows, project, query])
  const groups = useMemo(() => sessions(filtered), [filtered])
  const byDay = useMemo(() => {
    const out: { label: string; groups: AiActivityRow[][] }[] = []
    for (const g of groups) {
      const label = dayLabel(g[0].created_at, now)
      if (out[out.length - 1]?.label === label) out[out.length - 1].groups.push(g)
      else out.push({ label, groups: [g] })
    }
    return out
  }, [groups, now])

  if (!rows.length) {
    return <EmptyState icon={<History />} title="Todavía no hay actividad de IA">Aquí aparecerá cada cambio que haga la IA en proyectos, entregables o Meta.</EmptyState>
  }

  const week = rows.filter((r) => now - Date.parse(r.created_at) < 7 * 86_400_000).length
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile icon={<Sparkles />} label="Cambios registrados" value={total.toLocaleString("es-MX")} hint={`${week.toLocaleString("es-MX")} en los últimos 7 días`} />
        <StatTile icon={<FolderKanban />} label="Proyectos tocados" value={projects.length.toLocaleString("es-MX")} hint={rows.length < total ? `en los ${rows.length} cambios más recientes` : undefined} />
        <StatTile icon={<History />} label="Último cambio" value={ago(rows[0].created_at, now)} hint={rows[0].project?.name ?? "Sin proyecto"} />
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/50 p-3">
        <label className="relative min-w-56 flex-1">
          <span className="sr-only">Buscar</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar en los cambios…" className={cn(fieldCls, "w-full pl-8")} />
        </label>
        <select value={project} onChange={(e) => setProject(e.target.value)} className={fieldCls} aria-label="Proyecto">
          <option value="">Todos los proyectos</option>
          {projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <span className="text-xs tabular-nums text-muted-foreground">{filtered.length.toLocaleString("es-MX")} cambios · {groups.length.toLocaleString("es-MX")} sesiones</span>
      </div>

      {groups.length === 0 ? (
        <EmptyState icon={<Search />} title="Nada coincide con la búsqueda">Prueba con otra palabra o con otro proyecto.</EmptyState>
      ) : (
        <div className="space-y-6">
          {byDay.map((d) => (
            <section key={d.label}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground first-letter:uppercase" style={{ fontFamily: "var(--font-sans)" }}>{d.label}</h3>
              <ol className="relative space-y-2 border-l border-border pl-5">
                {d.groups.map((g) => {
                  const first = g[g.length - 1], last = g[0]
                  const key = last.id
                  const single = g.length === 1
                  const isOpen = single || open.has(key)
                  const agent = last.actor === "agente"
                  return (
                    <li key={key} className="relative">
                      <span className={cn("absolute -left-[27px] top-3.5 flex size-3 items-center justify-center rounded-full ring-4 ring-background", agent ? "bg-[var(--series-3)]" : "bg-violet-500")} aria-hidden />
                      <div className="overflow-hidden rounded-xl border border-border bg-card transition-shadow hover:shadow-sm">
                        <button type="button" disabled={single} onClick={() => toggle(key)} aria-expanded={single ? undefined : isOpen}
                          className={cn("flex w-full items-center gap-3 px-4 py-3 text-left", !single && "hover:bg-muted/30")}>
                          <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", agent ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" : "bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300")}>
                            <Bot className="size-4" aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2">
                              <span className="truncate text-sm font-semibold">{last.project?.name ?? "Sin proyecto"}</span>
                              {!single && <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{g.length} cambios</span>}
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                              <span>{ACTOR[last.actor] ?? last.actor}</span>
                              {last.platform && <><span aria-hidden>·</span><span>{PLATFORM[last.platform] ?? last.platform}</span></>}
                              {last.requester && <><span aria-hidden>·</span><span className="inline-flex items-center gap-1"><UserRound className="size-3" aria-hidden />{last.requester.full_name}</span></>}
                            </span>
                          </span>
                          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{single ? time(last.created_at) : `${time(first.created_at)} – ${time(last.created_at)}`}</span>
                          {!single && <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")} aria-hidden />}
                        </button>
                        {isOpen && (
                          <ul className="space-y-2.5 border-t border-border bg-muted/20 px-4 py-3">
                            {[...g].reverse().map((r) => (
                              <li key={r.id} className="flex gap-3 text-sm">
                                <span className="w-16 shrink-0 whitespace-nowrap pt-0.5 text-xs tabular-nums text-muted-foreground">{time(r.created_at)}</span>
                                <span className="min-w-0 flex-1 whitespace-pre-line break-words leading-relaxed">
                                  {clean(r.summary)}
                                  {r.reason && <span className="mt-1 block text-xs text-muted-foreground">Motivo: {r.reason}</span>}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
