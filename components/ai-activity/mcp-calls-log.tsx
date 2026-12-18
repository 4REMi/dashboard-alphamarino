import Link from "next/link"
import { AlertTriangle, Download, Plug, Users, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { Pager } from "@/components/ai-activity/pager"
import { Avatar, EmptyState, Panel, StatTile, fieldCls } from "@/components/ai-activity/ui"
import type { McpCallFilters, McpCallRow, McpPersonSummary } from "@/lib/ai-activity/mcp-calls"

// Pestaña "Llamadas MCP" de /actividad-ia: cada herramienta que llamó alguien
// por el MCP (tabla mcp_tool_calls). Server component: los filtros son un
// <form method="get"> y la paginación son links, todo vive en la URL.

const fmtDateTime = (d: string) => new Date(d).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
const fmtAgo = (d: string) => {
  const m = Math.round((Date.now() - Date.parse(d)) / 60_000)
  if (m < 60) return `hace ${Math.max(1, m)} min`
  const h = Math.round(m / 60)
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`
}
const fmtMs = (ms: number | null) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)

export function McpCallsLog({ rows, total, page, pageSize, filters, options, summary, truncated }: {
  rows: McpCallRow[]
  total: number | null
  page: number
  pageSize: number
  filters: McpCallFilters
  options: { tools: string[]; people: { id: string; full_name: string }[] }
  summary: McpPersonSummary[]
  truncated: boolean
}) {
  const params = { tab: "llamadas", ...filters }
  const hasFilters = Object.values(filters).some(Boolean)
  const exportQs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][]).toString()

  const totalCalls = summary.reduce((n, p) => n + p.calls, 0)
  const totalErrors = summary.reduce((n, p) => n + p.errors, 0)
  const topCalls = Math.max(1, ...summary.map((p) => p.calls))

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile icon={<Plug />} label="Llamadas · 7 días" value={totalCalls.toLocaleString("es-MX")} hint={truncated ? "solo las 20,000 más recientes" : undefined} />
        <StatTile icon={<Users />} label="Personas activas" value={summary.filter((p) => p.id).length.toLocaleString("es-MX")} hint="usaron el MCP en 7 días" />
        <StatTile icon={<AlertTriangle />} label="Con error" value={totalCalls ? `${((totalErrors / totalCalls) * 100).toFixed(totalErrors && totalErrors / totalCalls < 0.1 ? 1 : 0)}%` : "—"}
          hint={`${totalErrors.toLocaleString("es-MX")} de ${totalCalls.toLocaleString("es-MX")}`} />
      </div>

      {/* Quién lo usa (7 días): clic = filtrar por esa persona */}
      <Panel title="Quién lo usa" subtitle="Últimos 7 días · clic para ver sus llamadas">
        {summary.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nadie ha usado el MCP en los últimos 7 días.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {summary.map((p) => (
              <Link key={p.id ?? "none"} href={p.id ? (filters.persona === p.id ? "/actividad-ia?tab=llamadas" : `/actividad-ia?tab=llamadas&persona=${p.id}`) : "/actividad-ia?tab=llamadas"} scroll={false}
                className={cn("group flex items-center gap-3 rounded-xl border border-border px-3.5 py-3 transition-colors hover:bg-accent/50", filters.persona === p.id && "border-primary/50 bg-accent ring-1 ring-primary/40")}>
                <Avatar name={p.name} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-medium">{p.name}</span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">{p.calls.toLocaleString("es-MX")}</span>
                  </span>
                  <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-muted">
                    <span className="block h-full rounded-full bg-[var(--series-1)]" style={{ width: `${(p.calls / topCalls) * 100}%` }} />
                  </span>
                  <span className="mt-1 block truncate text-[11px] text-muted-foreground">
                    {p.tools} herramientas · {fmtAgo(p.last)}
                    {p.errors ? <span className="text-destructive"> · {p.errors} con error</span> : null}
                  </span>
                </span>
              </Link>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Llamadas" subtitle="Cada herramienta que se ejecutó, la más reciente primero"
        action={<a href={`/api/admin/mcp-calls${exportQs ? `?${exportQs}` : ""}`} className={buttonVariants({ variant: "outline", size: "sm" })}><Download /> Exportar CSV</a>}>
        {/* Filtros */}
        <form method="get" action="/actividad-ia" className="mb-4 flex flex-wrap items-end gap-2 rounded-xl bg-muted/50 p-3">
          <input type="hidden" name="tab" value="llamadas" />
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Persona
            <select name="persona" defaultValue={filters.persona ?? ""} className={fieldCls}>
              <option value="">Todas</option>
              {options.people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Herramienta
            <select name="herramienta" defaultValue={filters.herramienta ?? ""} className={cn(fieldCls, "max-w-60")}>
              <option value="">Todas</option>
              {options.tools.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Estado
            <select name="estado" defaultValue={filters.estado ?? ""} className={fieldCls}>
              <option value="">Todos</option>
              <option value="ok">Bien</option>
              <option value="error">Con error</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Desde
            <input type="date" name="desde" defaultValue={filters.desde ?? ""} className={fieldCls} />
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Hasta
            <input type="date" name="hasta" defaultValue={filters.hasta ?? ""} className={fieldCls} />
          </label>
          <button type="submit" className={buttonVariants({ size: "sm" })}>Filtrar</button>
          {hasFilters && (
            <Link href="/actividad-ia?tab=llamadas" className={buttonVariants({ variant: "ghost", size: "sm" })} scroll={false}><X /> Quitar filtros</Link>
          )}
        </form>

        {/* Tabla */}
        {rows.length === 0 ? (
          <EmptyState icon={<Plug />} title={hasFilters ? "No hay llamadas con esos filtros" : "Todavía no hay llamadas registradas"} />
        ) : (
          <div className="-mx-5 overflow-x-auto border-y border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr className="text-left">
                  <th className="px-5 py-2.5 font-medium">Cuándo</th>
                  <th className="px-3 py-2.5 font-medium">Persona</th>
                  <th className="px-3 py-2.5 font-medium">Herramienta</th>
                  <th className="px-3 py-2.5 font-medium">Estado</th>
                  <th className="px-5 py-2.5 text-right font-medium">Duración</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b border-border align-top transition-colors last:border-0 hover:bg-muted/30">
                    <td className="whitespace-nowrap px-5 py-2.5 text-xs tabular-nums text-muted-foreground">{fmtDateTime(r.created_at)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span className="flex items-center gap-2">
                        <Avatar name={r.profile?.full_name ?? "?"} className="size-6 text-[9px]" />
                        <span>
                          <span className="block text-sm">{r.profile?.full_name ?? "Perfil borrado"}</span>
                          {r.via && <span className="block text-[11px] text-muted-foreground">{r.via}</span>}
                        </span>
                      </span>
                    </td>
                    <td className="min-w-[14rem] px-3 py-2.5">
                      <Link href={`/actividad-ia?${new URLSearchParams({ tab: "llamadas", herramienta: r.tool }).toString()}`} className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs hover:underline" scroll={false}>{r.tool}</Link>
                      {r.args && (
                        <details className="mt-1.5">
                          <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">Argumentos</summary>
                          <pre className="mt-1 max-w-xl whitespace-pre-wrap break-words rounded-lg bg-muted px-2.5 py-2 text-[11px]">{JSON.stringify(r.args, null, 2)}</pre>
                        </details>
                      )}
                      {r.error && <p className="mt-1 whitespace-pre-line break-words text-xs text-destructive">{r.error}</p>}
                    </td>
                    <td className="px-3 py-2.5">{r.ok ? <Badge variant="success">Bien</Badge> : <Badge variant="destructive">Error</Badge>}</td>
                    <td className="whitespace-nowrap px-5 py-2.5 text-right text-xs tabular-nums text-muted-foreground">{fmtMs(r.duration_ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4">
          <Pager base="/actividad-ia" params={params} page={page} pageSize={pageSize} total={total} noun="llamadas" />
        </div>
      </Panel>
      <p className="text-xs text-muted-foreground">Se guardan 180 días. Los argumentos se recortan y los campos que parecen secretos se tapan. No incluye lo que la persona le escribió a su IA, solo las herramientas que la IA ejecutó.</p>
    </div>
  )
}
