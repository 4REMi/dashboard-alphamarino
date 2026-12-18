import Link from "next/link"
import type { ReactNode } from "react"
import { redirect } from "next/navigation"
import { Bot, Coins, History, Plug, ShieldCheck } from "lucide-react"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { cn } from "@/lib/utils"
import { AiActivityFeed, type AiActivityRow } from "@/components/ai-activity/ai-activity-feed"
import { McpCallsLog } from "@/components/ai-activity/mcp-calls-log"
import { CostsView, MissingCostsTable } from "@/components/ai-activity/costs-view"
import { Pager } from "@/components/ai-activity/pager"
import {
  MCP_CALLS_PAGE_SIZE, mcpCallsFilterOptions, mcpCallsQuery, mcpCallsSummary, parseMcpCallFilters, type McpCallRow,
} from "@/lib/ai-activity/mcp-calls"
import {
  COSTS_PAGE_SIZE, MissingTableError, costRowsQuery, costSummary, parseCostFilters, resolvePeriod, type CostRow,
} from "@/lib/ai-activity/costs"

// Actividad de IA (solo admin), tres pestañas:
// - Costos (por defecto): cuánto cuestan las APIs externas (api_call_costs,
//   lib/api-costs/log.ts), por día, función, modelo y persona, con CSV.
// - Cambios: lo que la IA cambió (ai_activity), agrupado por sesión.
// - Llamadas MCP: cada herramienta que alguien llamó por el MCP
//   (mcp_tool_calls, lib/mcp/call-log.ts), con filtros, paginación y CSV.
// Todo el estado (pestaña, periodo, filtros, página) vive en la URL.

const CHANGES_PAGE_SIZE = 200

type SP = Record<string, string | string[] | undefined>
type Tab = "costos" | "cambios" | "llamadas"

const TABS: { key: Tab; label: string; icon: typeof Coins; href: string; blurb: string }[] = [
  { key: "costos", label: "Costos", icon: Coins, href: "/actividad-ia", blurb: "Cuánto cuesta cada llamada a Claude, Gemini, Groq, APIMart y Replicate, y quién la provocó." },
  { key: "cambios", label: "Cambios", icon: History, href: "/actividad-ia?tab=cambios", blurb: "Lo que la IA cambió en el dashboard (Claude por MCP y los agentes), agrupado por sesión." },
  { key: "llamadas", label: "Llamadas MCP", icon: Plug, href: "/actividad-ia?tab=llamadas", blurb: "Cada herramienta que alguien del equipo usó a través del MCP (Claude, ChatGPT…)." },
]

export default async function AiActivityPage({ searchParams }: { searchParams: Promise<SP> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") redirect("/")

  const sp = await searchParams
  const tab: Tab = sp.tab === "llamadas" ? "llamadas" : sp.tab === "cambios" ? "cambios" : "costos"
  const rawPage = Number(Array.isArray(sp.page) ? sp.page[0] : sp.page)
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1
  const db = createAdminClient()

  let body: ReactNode
  if (tab === "costos") {
    const period = resolvePeriod(Array.isArray(sp.periodo) ? sp.periodo[0] : sp.periodo)
    const filters = parseCostFilters(sp)
    const { data: people } = await db.from("profiles").select("id, full_name")
    const names = new Map((people ?? []).map((p) => [p.id as string, p.full_name as string]))
    const from = (page - 1) * COSTS_PAGE_SIZE
    const data = await Promise.all([
      costSummary(db, period, filters, names),
      costRowsQuery(db, period, filters, { count: true }).range(from, from + COSTS_PAGE_SIZE - 1),
    ]).catch((e) => {
      if (e instanceof MissingTableError) return null
      throw e
    })
    body = data ? (
      <CostsView period={period} filters={filters} summary={data[0]} rows={(data[1].data ?? []) as CostRow[]}
        total={data[1].count ?? null} page={page} pageSize={COSTS_PAGE_SIZE} names={names} />
    ) : <MissingCostsTable />
  } else if (tab === "llamadas") {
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
        <AiActivityFeed rows={(data ?? []) as unknown as AiActivityRow[]} total={count ?? 0} />
        {(count ?? 0) > CHANGES_PAGE_SIZE && (
          <Pager base="/actividad-ia" params={{ tab: "cambios" }} page={page} pageSize={CHANGES_PAGE_SIZE} total={count} noun="cambios" />
        )}
      </div>
    )
  }

  const current = TABS.find((t) => t.key === tab)!

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-blue-600 text-white shadow-md shadow-blue-600/20">
            <Bot className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Actividad de IA</h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{current.blurb}</p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground">
          <ShieldCheck className="size-3.5" aria-hidden /> Solo administradores
        </span>
      </header>

      <nav className="flex gap-1 border-b border-border" aria-label="Secciones">
        {TABS.map((t) => {
          const Icon = t.icon
          const active = t.key === tab
          return (
            <Link key={t.key} href={t.href} scroll={false} aria-current={active ? "page" : undefined}
              className={cn(
                "-mb-px flex items-center gap-2 border-b-2 px-3 pb-2.5 pt-1 text-sm font-medium transition-colors",
                active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
              )}>
              <Icon className="size-4" aria-hidden />
              {t.label}
            </Link>
          )
        })}
      </nav>

      {body}
    </div>
  )
}
