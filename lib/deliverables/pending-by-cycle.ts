import type { SupabaseClient } from "@supabase/supabase-js"

// Entregables pendientes en ciclos pasados (para el aviso del Historial de
// Ciclos). SIN "use server": lo llama la página del proyecto en el servidor.
//
// Cuenta solo lo que SÍ se registró en «Alcance del servicio» y quedó
// incompleto (entregado < esperado) en ciclos que ya terminaron. No cuenta lo
// que nunca se registró (marcaría cualquier periodo anterior a que se contratara
// algo) ni las líneas de ofertas quitadas o que ya no están en la oferta.
export interface CyclePending { items: number; units: number }

export async function pendingDeliverablesByCycle(
  supabase: SupabaseClient,
  projectId: string,
  cycles: { id: string; start_date: string; end_date: string; is_active: boolean | null }[],
  todayIso: string,
): Promise<Record<string, CyclePending>> {
  const past = cycles.filter((c) => !c.is_active && c.end_date < todayIso)
  if (past.length === 0) return {}

  const [{ data: rows }, { data: attached }, { data: custom }] = await Promise.all([
    supabase.from("project_deliverable_periods")
      .select("service_offer_id, deliverable_key, period_start, expected_quantity, fulfilled_quantity, period_label")
      .eq("project_id", projectId).neq("period_label", "Único"),
    supabase.from("project_service_offers").select("service_offer:service_offers(deliverables)").eq("project_id", projectId),
    supabase.from("project_custom_deliverables").select("id").eq("project_id", projectId),
  ])

  // Líneas vigentes hoy: las de las ofertas adjuntas + los entregables personalizados.
  const liveKeys = new Set<string>((custom ?? []).map((c) => c.id as string))
  for (const a of (attached ?? []) as { service_offer: { deliverables: { id: string }[] | null } | { deliverables: { id: string }[] | null }[] | null }[]) {
    const offers = Array.isArray(a.service_offer) ? a.service_offer : a.service_offer ? [a.service_offer] : []
    for (const o of offers) for (const d of o.deliverables ?? []) liveKeys.add(d.id)
  }

  const out: Record<string, CyclePending> = {}
  for (const r of (rows ?? []) as { deliverable_key: string; period_start: string; expected_quantity: number; fulfilled_quantity: number }[]) {
    if (!liveKeys.has(r.deliverable_key)) continue
    const missing = (r.expected_quantity ?? 0) - (r.fulfilled_quantity ?? 0)
    if (missing <= 0) continue
    const cycle = past.find((c) => c.start_date <= r.period_start && r.period_start <= c.end_date)
    if (!cycle) continue
    const cur = out[cycle.id] ?? { items: 0, units: 0 }
    out[cycle.id] = { items: cur.items + 1, units: cur.units + missing }
  }
  return out
}
