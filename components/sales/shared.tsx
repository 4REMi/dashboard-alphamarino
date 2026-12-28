import { PROPOSAL_TYPES } from "@/lib/quotes/core"
import type { DealStage } from "@/lib/sales/core"

export const money = (n: number | null | undefined, currency = "") => (n == null ? "—" : `$${Number(n).toLocaleString("es-MX", { maximumFractionDigits: 0 })}${currency ? ` ${currency}` : ""}`)
export const ago = (n: number) => (n <= 0 ? "hoy" : n === 1 ? "ayer" : `hace ${n} d`)
export const typeLabel = (t: string | null) => (!t ? null : PROPOSAL_TYPES.find((p) => p.key === t)?.label ?? (t.replace(/^otra:/, "") || "Otra oferta"))
// "2026-12-28" en hora local, sin pasar por UTC.
export const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-MX", { day: "numeric", month: "short" })
export const localDay = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" })
export const waUrl = (phone: string | null) => {
  const d = (phone ?? "").replace(/\D/g, "")
  return d ? `https://wa.me/${d.length === 10 ? `52${d}` : d}` : null
}
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const input = "w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
export const STAGE_DOT: Record<DealStage, string> = {
  nuevo: "bg-slate-400", contactado: "bg-sky-400", respondio: "bg-sky-600", por_cotizar: "bg-amber-500", enviada: "bg-blue-500",
  considerando: "bg-violet-500", diferida: "bg-stone-400", perdida: "bg-red-400", ganada: "bg-emerald-500",
}

export interface CatalogOffer { id: string; category: string; name: string; price: number | null; currency: string | null }
