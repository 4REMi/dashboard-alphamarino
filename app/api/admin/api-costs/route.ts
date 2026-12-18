import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { COSTS_EXPORT_MAX, costRowsQuery, parseCostFilters, resolvePeriod, type CostRow } from "@/lib/ai-activity/costs"
import { featureInfo, PROVIDERS } from "@/lib/api-costs/features"

// Exporta a CSV las llamadas a APIs externas con su costo, con el mismo
// periodo y filtros de /actividad-ia (pestaña Costos). Solo admin (se
// verifica aquí: una ruta es un endpoint público aunque el botón solo salga
// en una página de admin).

// Evita que Excel/Sheets interpreten una celda como fórmula.
function cell(v: unknown): string {
  let s = v == null ? "" : typeof v === "string" ? v : typeof v === "number" ? String(v) : JSON.stringify(v)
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

  const sp = Object.fromEntries(req.nextUrl.searchParams)
  const period = resolvePeriod(sp.periodo)
  const filters = parseCostFilters(sp)

  // PostgREST corta en 1000 filas por petición: se pide por bloques.
  const rows: CostRow[] = []
  for (let from = 0; from < COSTS_EXPORT_MAX; from += 1000) {
    const { data, error } = await costRowsQuery(db, period, filters).range(from, Math.min(from + 999, COSTS_EXPORT_MAX - 1))
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rows.push(...((data ?? []) as CostRow[]))
    if (!data || data.length < 1000) break
  }

  const { data: people } = await db.from("profiles").select("id, full_name")
  const names = new Map((people ?? []).map((p) => [p.id as string, p.full_name as string]))

  const header = ["fecha", "area", "funcion", "proveedor", "modelo", "persona", "estado", "http", "duracion_ms",
    "tokens_entrada", "tokens_salida", "tokens_cache_leidos", "tokens_cache_escritos", "otras_unidades", "costo_usd", "error"]
  const lines = rows.map((r) => {
    const fi = featureInfo(r.feature)
    return [
      r.created_at, fi.area, fi.label, PROVIDERS[r.provider] ?? r.provider, r.model ?? "",
      r.profile_id ? names.get(r.profile_id) ?? "" : "", r.ok ? "ok" : "error", r.http_status ?? "", r.duration_ms ?? "",
      r.input_tokens, r.output_tokens, r.cache_read_tokens, r.cache_write_tokens, r.units ?? "",
      r.cost_usd == null ? "" : Number(r.cost_usd), r.error ?? "",
    ].map(cell).join(",")
  })
  const csv = "﻿" + [header.join(","), ...lines].join("\r\n")
  const stamp = new Date().toISOString().slice(0, 10)
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="costos-api-${period.key}-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  })
}
