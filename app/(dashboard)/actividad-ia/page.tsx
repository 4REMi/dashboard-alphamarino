import Link from "next/link"
import type { ReactNode } from "react"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { redirect } from "next/navigation"
import { cn } from "@/lib/utils"
import { AiActivityFeed, type AiActivityRow } from "@/components/ai-activity/ai-activity-feed"
import { McpCallsLog } from "@/components/ai-activity/mcp-calls-log"
import { Pager } from "@/components/ai-activity/pager"
import {
  MCP_CALLS_PAGE_SIZE, mcpCallsFilterOptions, mcpCallsQuery, mcpCallsSummary, parseMcpCallFilters, type McpCallRow,
} from "@/lib/ai-activity/mcp-calls"

// Actividad de IA (solo admin), dos pestañas:
// - Cambios: lo que la IA cambió (ai_activity), agrupado por sesión.
// - Llamadas MCP: cada herramienta que alguien llamó por el MCP
//   (mcp_tool_calls, lib/mcp/call-log.ts), con filtros, paginación y CSV.
// Todo el estado (pestaña, filtros, página) vive en la URL.

const CHANGES_PAGE_SIZE = 200

type SP = Record<string, string | string[] | undefined>

export default async function AiActivityPage({ searchParams }: { searchParams: Promise<SP> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") redirect("/")

  const sp = await searchParams
  const tab = sp.tab === "llamadas" ? "llamadas" : "cambios"
  const rawPage = Number(Array.isArray(sp.page) ? sp.page[0] : sp.page)
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1
  const db = createAdminClient()

  const tabLink = (t: "cambios" | "llamadas", label: string) => (
    <Link href={t === "cambios" ? "/actividad-ia" : "/actividad-ia?tab=llamadas"} scroll={false}
      className={cn("px-3 py-1.5 rounded-md text-sm font-medium transition-colors", tab === t ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
      {label}
    </Link>
  )

  let body: ReactNode
  if (tab === "llamadas") {
    const filters = parseMcpCallFilters(sp)
    const from = (page - 1) * MCP_CALLS_PAGE_SIZE
    const [{ data, count }, options, { people, truncated }] = await Promise.all([
      mcpCallsQuery(db, filters, { count: true }).range(from, from + MCP_CALLS_PAGE_SIZE - 1),
      mcpCallsFilterOptions(db),
      mcpCallsSummary(db),
    ])
    body = (
      <McpCallsLog rows={(data ?? []) as unknown as McpCallRow[]} total={count} page={page} pageSize={MCP_CALLS_PAGE_SIZE}
        filters={filters} options={options} summary={people} truncated={truncated} />
    )
  } else {
    const from = (page - 1) * CHANGES_PAGE_SIZE
    const { data, count } = await db
      .from("ai_activity")
      .select("id, created_at, actor, platform, summary, reason, project:projects(id, name), requester:profiles(full_name)", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, from + CHANGES_PAGE_SIZE - 1)
    body = (
      <div className="space-y-4">
        <AiActivityFeed rows={(data ?? []) as unknown as AiActivityRow[]} />
        {(count ?? 0) > CHANGES_PAGE_SIZE && (
          <Pager base="/actividad-ia" params={{}} page={page} pageSize={CHANGES_PAGE_SIZE} total={count} noun="cambios" />
        )}
      </div>
    )
  }

  return (
    <div className="p-6 space-y-4 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold">Actividad de IA</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {tab === "llamadas"
            ? "Cada herramienta que alguien del equipo llamó a través del MCP (Claude, ChatGPT…). Solo la ve admin."
            : "Cambios que hizo la IA (Claude vía MCP, y a futuro el agente). Solo la ve admin."}
        </p>
      </div>
      <nav className="inline-flex gap-1 rounded-lg bg-muted p-1">
        {tabLink("cambios", "Cambios")}
        {tabLink("llamadas", "Llamadas MCP")}
      </nav>
      {body}
    </div>
  )
}
