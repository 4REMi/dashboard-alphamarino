import type { SupabaseClient } from "@supabase/supabase-js"

// Consulta del registro de llamadas al MCP (tabla mcp_tool_calls, ver
// lib/mcp/call-log.ts). La comparten la pestaña "Llamadas MCP" de
// /actividad-ia y la exportación CSV (app/api/admin/mcp-calls/route.ts).
// Siempre con el cliente admin y DESPUÉS de verificar rol admin.
//
// SIN "use server": no es un endpoint.

export const MCP_CALLS_PAGE_SIZE = 50
export const MCP_CALLS_EXPORT_MAX = 10_000
// México centro no tiene horario de verano desde 2022.
const TZ_OFFSET = "-06:00"

export type McpCallFilters = {
  persona?: string     // profile id
  herramienta?: string // nombre exacto
  estado?: "ok" | "error"
  desde?: string       // YYYY-MM-DD (hora de CDMX)
  hasta?: string       // YYYY-MM-DD, inclusivo
}

export type McpCallRow = {
  id: string
  created_at: string
  tool: string
  args: Record<string, unknown> | null
  ok: boolean
  error: string | null
  duration_ms: number | null
  via: string | null
  profile: { id: string; full_name: string } | null
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const UUID = /^[0-9a-f-]{36}$/i

// Limpia lo que llega por la URL: lo inválido se ignora.
export function parseMcpCallFilters(sp: Record<string, string | string[] | undefined>): McpCallFilters {
  const one = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v)?.trim() || undefined }
  const persona = one("persona"), herramienta = one("herramienta"), estado = one("estado"), desde = one("desde"), hasta = one("hasta")
  return {
    persona: persona && UUID.test(persona) ? persona : undefined,
    herramienta: herramienta && /^[a-z0-9_]{1,80}$/i.test(herramienta) ? herramienta : undefined,
    estado: estado === "ok" || estado === "error" ? estado : undefined,
    desde: desde && DATE.test(desde) ? desde : undefined,
    hasta: hasta && DATE.test(hasta) ? hasta : undefined,
  }
}

function nextDay(d: string): string {
  const t = new Date(`${d}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + 1)
  return t.toISOString().slice(0, 10)
}

const SELECT = "id, created_at, tool, args, ok, error, duration_ms, via, profile:profiles(id, full_name)"

export function mcpCallsQuery(db: SupabaseClient, f: McpCallFilters, opts: { count?: boolean } = {}) {
  let q = db.from("mcp_tool_calls").select(SELECT, opts.count ? { count: "exact" } : undefined)
  if (f.persona) q = q.eq("profile_id", f.persona)
  if (f.herramienta) q = q.eq("tool", f.herramienta)
  if (f.estado) q = q.eq("ok", f.estado === "ok")
  if (f.desde) q = q.gte("created_at", `${f.desde}T00:00:00${TZ_OFFSET}`)
  if (f.hasta) q = q.lt("created_at", `${nextDay(f.hasta)}T00:00:00${TZ_OFFSET}`)
  return q.order("created_at", { ascending: false })
}

export type McpPersonSummary = { id: string | null; name: string; calls: number; errors: number; last: string; tools: number }

// Resumen de los últimos `days` días por persona (para las tarjetas de arriba)
// y las herramientas usadas (para el filtro). Tope de filas para no cargar de
// más; con el volumen del equipo sobra.
export async function mcpCallsSummary(db: SupabaseClient, days = 7) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const { data } = await db.from("mcp_tool_calls")
    .select("profile_id, tool, ok, created_at, profile:profiles(full_name)")
    .gte("created_at", since).order("created_at", { ascending: false }).limit(20_000)
  const rows = (data ?? []) as unknown as { profile_id: string | null; tool: string; ok: boolean; created_at: string; profile: { full_name: string } | null }[]
  const byPerson = new Map<string, McpPersonSummary & { toolSet: Set<string> }>()
  for (const r of rows) {
    const key = r.profile_id ?? "—"
    const s = byPerson.get(key) ?? { id: r.profile_id, name: r.profile?.full_name ?? "Perfil borrado", calls: 0, errors: 0, last: r.created_at, tools: 0, toolSet: new Set<string>() }
    s.calls++
    if (!r.ok) s.errors++
    s.toolSet.add(r.tool)
    byPerson.set(key, s)
  }
  const people: McpPersonSummary[] = [...byPerson.values()]
    .map(({ toolSet, ...s }) => ({ ...s, tools: toolSet.size }))
    .sort((a, b) => b.calls - a.calls)
  return { people, truncated: rows.length === 20_000 }
}

// Herramientas y personas que aparecen en el registro (opciones de los filtros).
export async function mcpCallsFilterOptions(db: SupabaseClient) {
  const [{ data: tools }, { data: people }] = await Promise.all([
    db.from("mcp_tool_calls").select("tool").order("created_at", { ascending: false }).limit(5000),
    db.from("profiles").select("id, full_name").order("full_name"),
  ])
  return {
    tools: [...new Set((tools ?? []).map((t) => t.tool as string))].sort(),
    people: (people ?? []) as { id: string; full_name: string }[],
  }
}
