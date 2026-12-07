import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { MCP_CALLS_EXPORT_MAX, mcpCallsQuery, parseMcpCallFilters, type McpCallRow } from "@/lib/ai-activity/mcp-calls"

// Exporta a CSV el registro de llamadas al MCP con los mismos filtros de
// /actividad-ia?tab=llamadas. Solo admin (se verifica aquí: una ruta es un
// endpoint público aunque el botón solo salga en una página de admin).

// Evita que Excel/Sheets interpreten una celda como fórmula.
function cell(v: unknown): string {
  let s = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
  const db = createAdminClient()
  const { data: profile } = await db.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") return NextResponse.json({ error: "Permission denied" }, { status: 403 })

  const filters = parseMcpCallFilters(Object.fromEntries(req.nextUrl.searchParams))
  // PostgREST corta en 1000 filas por petición: se pide por bloques.
  const rows: McpCallRow[] = []
  for (let from = 0; from < MCP_CALLS_EXPORT_MAX; from += 1000) {
    const { data, error } = await mcpCallsQuery(db, filters).range(from, Math.min(from + 999, MCP_CALLS_EXPORT_MAX - 1))
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rows.push(...((data ?? []) as unknown as McpCallRow[]))
    if (!data || data.length < 1000) break
  }

  const header = ["fecha", "persona", "conexion", "herramienta", "estado", "duracion_ms", "error", "argumentos"]
  const lines = rows.map((r) => [r.created_at, r.profile?.full_name ?? "", r.via ?? "", r.tool, r.ok ? "ok" : "error", r.duration_ms ?? "", r.error ?? "", r.args ?? ""].map(cell).join(","))
  const csv = "﻿" + [header.join(","), ...lines].join("\r\n")
  const stamp = new Date().toISOString().slice(0, 10)
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="llamadas-mcp-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  })
}
