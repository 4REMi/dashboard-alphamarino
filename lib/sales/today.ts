// "Hoy" de Ventas en texto, para WhatsApp (Arturo en el grupo interno y el
// resumen de la mañana). Mismos grupos que la pantalla Ventas. Sin montos: el
// grupo interno puede tener gente que no debe verlos.
// SIN "use server": usa el cliente admin; quien llama ya verificó el permiso.

import type { SupabaseClient } from "@supabase/supabase-js"
import { BUCKETS, todayBucket, type Bucket } from "@/lib/sales/core"
import { loadSales, type SalesData } from "@/lib/sales/deals"
import type { Deal } from "@/lib/sales/sync"

export const saleTitle = (d: Pick<Deal, "name" | "company">) => (d.company && d.company !== d.name ? `${d.company} (${d.name})` : d.name)

export function todayGroups(data: SalesData, today: string, now = Date.now()): { key: Bucket; label: string; deals: Deal[] }[] {
  return BUCKETS.map((b) => ({ key: b.key, label: b.label, deals: data.deals.filter((d) => todayBucket(d, data.touches[d.id] ?? null, today, now) === b.key) })).filter((g) => g.deals.length)
}

// null = hoy no hay nada pendiente en ventas.
export function todayText(data: SalesData, today: string, perGroup = 5, now = Date.now()): string | null {
  const groups = todayGroups(data, today, now)
  if (!groups.length) return null
  return groups.map((g) => [
    `*${g.label}* (${g.deals.length})`,
    ...g.deals.slice(0, perGroup).map((d) => `• ${saleTitle(d)}${d.next_step ? `: ${d.next_step.slice(0, 120)}` : ""}`),
    ...(g.deals.length > perGroup ? [`• y ${g.deals.length - perGroup} más`] : []),
  ].join("\n")).join("\n")
}

export async function salesToday(db: SupabaseClient, today: string, perGroup?: number): Promise<string | null> {
  return todayText(await loadSales(db), today, perGroup)
}
