import Link from "next/link"
import { Download, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { Pager } from "@/components/ai-activity/pager"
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

const field = "h-9 rounded-lg border border-input bg-background px-2.5 text-sm"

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

  return (
    <div className="space-y-5">
      {/* Resumen 7 días por persona: clic = filtrar por ella */}
      <section className="space-y-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Últimos 7 días</h2>
        {summary.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nadie ha usado el MCP en los últimos 7 días.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {summary.map((s) => (
              <Link key={s.id ?? "none"} href={s.id ? `/actividad-ia?tab=llamadas&persona=${s.id}` : "/actividad-ia?tab=llamadas"} scroll={false}
                className={cn("rounded-xl border border-border bg-card px-4 py-3 hover:bg-accent/50 transition-colors", filters.persona === s.id && "ring-2 ring-ring")}>
                <p className="text-sm font-medium truncate">{s.name}</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {s.calls.toLocaleString("es-MX")} llamadas · {s.tools} herramientas
                  {s.errors ? <span className="text-destructive"> · {s.errors} con error</span> : null}
                </p>
                <p className="text-xs text-muted-foreground">Última: {fmtAgo(s.last)}</p>
              </Link>
            ))}
          </div>
        )}
        {truncated && <p className="text-xs text-muted-foreground">El resumen solo cuenta las 20,000 llamadas más recientes.</p>}
      </section>

      {/* Filtros */}
      <form method="get" action="/actividad-ia" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="tab" value="llamadas" />
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Persona
          <select name="persona" defaultValue={filters.persona ?? ""} className={field}>
            <option value="">Todas</option>
            {options.people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Herramienta
          <select name="herramienta" defaultValue={filters.herramienta ?? ""} className={field}>
            <option value="">Todas</option>
            {options.tools.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Estado
          <select name="estado" defaultValue={filters.estado ?? ""} className={field}>
            <option value="">Todos</option>
            <option value="ok">Bien</option>
            <option value="error">Con error</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Desde
          <input type="date" name="desde" defaultValue={filters.desde ?? ""} className={field} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Hasta
          <input type="date" name="hasta" defaultValue={filters.hasta ?? ""} className={field} />
        </label>
        <button type="submit" className={buttonVariants({ size: "sm" })}>Filtrar</button>
        {hasFilters && (
          <Link href="/actividad-ia?tab=llamadas" className={buttonVariants({ variant: "ghost", size: "sm" })} scroll={false}><X /> Quitar filtros</Link>
        )}
        <a href={`/api/admin/mcp-calls${exportQs ? `?${exportQs}` : ""}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "ml-auto")}>
          <Download /> Exportar CSV
        </a>
      </form>

      {/* Tabla */}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{hasFilters ? "No hay llamadas con esos filtros." : "Todavía no hay llamadas registradas."}</p>
      ) : (
        <div className="rounded-xl border border-border bg-card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground border-b border-border">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium">Cuándo</th>
                <th className="px-3 py-2 font-medium">Persona</th>
                <th className="px-3 py-2 font-medium">Herramienta</th>
                <th className="px-3 py-2 font-medium">Estado</th>
                <th className="px-3 py-2 font-medium text-right">Duración</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-border last:border-0 align-top">
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums text-xs text-muted-foreground">{fmtDateTime(r.created_at)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.profile?.full_name ?? "Perfil borrado"}
                    {r.via && <span className="block text-xs text-muted-foreground">{r.via}</span>}
                  </td>
                  <td className="px-3 py-2 min-w-[14rem]">
                    <Link href={`/actividad-ia?${new URLSearchParams({ tab: "llamadas", herramienta: r.tool }).toString()}`} className="font-mono text-xs hover:underline" scroll={false}>{r.tool}</Link>
                    {r.args && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-muted-foreground select-none">Argumentos</summary>
                        <pre className="mt-1 max-w-xl whitespace-pre-wrap break-words rounded-md bg-muted px-2 py-1.5 text-[11px]">{JSON.stringify(r.args, null, 2)}</pre>
                      </details>
                    )}
                    {r.error && <p className="mt-1 text-xs text-destructive whitespace-pre-line break-words">{r.error}</p>}
                  </td>
                  <td className="px-3 py-2">{r.ok ? <Badge variant="success">Bien</Badge> : <Badge variant="destructive">Error</Badge>}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-xs text-muted-foreground whitespace-nowrap">{fmtMs(r.duration_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager base="/actividad-ia" params={params} page={page} pageSize={pageSize} total={total} noun="llamadas" />
      <p className="text-xs text-muted-foreground">Se guardan 180 días. Los argumentos se recortan y los campos que parecen secretos se tapan. No incluye lo que la persona le escribió a su IA, solo las herramientas que la IA ejecutó.</p>
    </div>
  )
}
