// Cierre de una venta: ganada con su cotización, y al llegar el anticipo →
// cliente, proyecto y cobro. SIN "use server": quien llama ya verificó admin.
//
// Cada paso queda ligado a la venta en cuanto existe: si algo falla a la mitad
// se puede repetir sin duplicar cliente ni proyecto.

import type { SupabaseClient } from "@supabase/supabase-js"
import type { DeliverableCadence } from "@/lib/types"
import { createProject } from "@/lib/actions/projects"
import { getExchangeRate } from "@/lib/actions/finances"
import { samePerson } from "@/lib/sales/core"
import { changeDeal, getDeal } from "@/lib/sales/deals"
import { check, isLive, pushDeal, quotesOf, saveDeal, type Deal, type Who } from "@/lib/sales/sync"
import { ghlReady } from "@/lib/sales/ghl"
import { PROPOSAL_TYPES } from "@/lib/quotes/core"

export const todayMx = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" })
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)

// ── Ganada / perdida ──────────────────────────────────────────────

export async function winDeal(db: SupabaseClient, id: string, input: { quoteId?: string | null; value?: number | null }, who: Who): Promise<{ deal: Deal; notice: string | null }> {
  const deal = await getDeal(db, id)
  const now = new Date().toISOString()
  if (input.value != null && !(input.value >= 0)) throw new Error("El monto no es válido.")
  const quotes = await quotesOf(db, id)
  const chosen = input.quoteId ? quotes.find((q) => q.id === input.quoteId) : null
  if (input.quoteId && !chosen) throw new Error("Esa cotización no es de esta venta.")
  if (chosen) check(await db.from("quote_leads").update({ status: "ganada", closed_at: now, updated_at: now, ...(input.value != null ? { price: input.value } : {}) }).eq("id", chosen.id).select("id"))
  const value = input.value ?? chosen?.price ?? deal.value
  const saved = await saveDeal(db, deal, { stage: "ganada", value }, who)
  let notice: string | null = null
  if (saved !== deal && ghlReady() && await isLive(db)) try { await pushDeal(db, saved) } catch (e) { notice = `Guardado, pero GHL no lo aceptó: ${e instanceof Error ? e.message : e}` }
  return { deal: await getDeal(db, id), notice }
}

export async function loseDeal(db: SupabaseClient, id: string, reason: string, who: Who) {
  if (!reason.trim()) throw new Error("Falta el motivo.")
  return changeDeal(db, id, { stage: "perdida", lost_reason: reason, next_step: null, follow_up_at: null }, who)
}

// ── Anticipo → cliente, proyecto y cobro ──────────────────────────

export interface ScopeInput { offerIds: string[]; customs: { text: string; cadence: DeliverableCadence; quantity: number | null }[]; internal?: boolean }
export interface DepositInput {
  amount: number; currency: "MXN" | "USD"; date?: string
  customerId?: string | null        // vacío: el de siempre si se reconoce, o uno nuevo
  projectId?: string | null         // ya existe el proyecto: solo se liga
  projectName?: string; projectTypeId?: string | null; phaseIds?: string[]; memberIds?: string[]; scope?: ScopeInput
}

// Qué cliente es: el ligado, o uno que comparta teléfono o correo.
export async function matchCustomer(db: SupabaseClient, deal: Deal): Promise<{ id: string; name: string } | null> {
  const rows = check(await db.from("customers").select("id, name, phone, email").limit(2000)) as { id: string; name: string; phone: string | null; email: string | null }[]
  return rows.find((c) => c.id === deal.customer_id) ?? rows.find((c) => samePerson(c, deal)) ?? null
}

// Alcance que sale de la cotización ganada: su oferta del catálogo, o el sitio web.
export async function suggestedScope(db: SupabaseClient, deal: Deal): Promise<ScopeInput> {
  const quotes = await quotesOf(db, deal.id)
  const q = quotes.find((x) => x.status === "ganada") ?? quotes[0]
  const type = PROPOSAL_TYPES.find((p) => p.key === q?.proposal_type)
  if (type) return { offerIds: [], customs: [{ text: `Sitio ${type.label}`, cadence: "once", quantity: 1 }] }
  const name = (q?.proposal_type?.replace(/^otra:/, "") || q?.offer || "").trim()
  if (!name) return { offerIds: [], customs: [] }
  const { data } = await db.from("service_offers").select("id, name").eq("status", "active")
  const offer = (data ?? []).find((o) => (o.name as string).trim().toLowerCase() === name.toLowerCase())
  return offer ? { offerIds: [offer.id as string], customs: [] } : { offerIds: [], customs: [{ text: name, cadence: "once", quantity: 1 }] }
}

export async function registerDeposit(db: SupabaseClient, id: string, input: DepositInput, profileId: string, who: Who, trusted = false): Promise<{ deal: Deal; customer: string; project: string; created: { customer: boolean; project: boolean } }> {
  let deal = await getDeal(db, id)
  if (deal.stage !== "ganada") throw new Error("Primero marca la venta como ganada.")
  const date = input.date || todayMx()
  if (!isDate(date)) throw new Error("La fecha debe ser AAAA-MM-DD.")
  if (!(input.amount > 0)) throw new Error("Falta el monto del pago.")
  // Todo lo que puede fallar por fuera se revisa antes de crear algo.
  const rate = input.currency === "MXN" || deal.value != null ? await getExchangeRate(date) : 1
  if (!rate) throw new Error("No pude obtener el tipo de cambio de esa fecha; intenta de nuevo.")
  const projectId = deal.project_id ?? input.projectId ?? null
  const scope = projectId ? null : input.scope?.offerIds.length || input.scope?.customs.length ? input.scope! : await suggestedScope(db, deal)
  if (scope && !scope.offerIds.length && !scope.customs.length) throw new Error("Falta el alcance: elige una oferta o escribe qué se entrega.")

  // Cliente
  let customer: { id: string; name: string } | null = null
  if (input.customerId) customer = check(await db.from("customers").select("id, name").eq("id", input.customerId).single())
  customer ??= await matchCustomer(db, deal)
  const newCustomer = !customer
  customer ??= check(await db.from("customers").insert({ name: deal.name, company: deal.company, email: deal.email, phone: deal.phone, status: "Active" }).select("id, name").single()) as { id: string; name: string }
  if (!newCustomer) check(await db.from("customers").update({ status: "Active" }).eq("id", customer.id).select("id"))
  deal = await saveDeal(db, deal, { customer_id: customer.id }, who)

  // Proyecto
  let project: { id: string; name: string }
  if (projectId) {
    project = check(await db.from("projects").select("id, name").eq("id", projectId).single())
    deal = await saveDeal(db, deal, { project_id: project.id }, who)
  } else {
    const name = input.projectName?.trim() || deal.company || deal.name
    const fd = new FormData()
    fd.set("name", name)
    fd.set("customer_id", customer.id)
    if (input.projectTypeId) fd.set("project_type_id", input.projectTypeId)
    fd.set("start_date", date)
    // El valor del proyecto se guarda en dólares; la venta está en pesos.
    if (deal.value != null) fd.set("project_value", String(Math.round((Number(deal.value) / rate) * 100) / 100))
    if (deal.need) fd.set("description", deal.need)
    fd.set("offer_ids_json", JSON.stringify(scope!.offerIds))
    fd.set("custom_deliverables_json", JSON.stringify(scope!.customs))
    const { id: pid } = await createProject(fd, input.phaseIds, input.memberIds, trusted ? profileId : undefined)
    project = { id: pid, name }
    deal = await saveDeal(db, deal, { project_id: pid }, who)
  }

  // Sus chats de WhatsApp dejan de ser de prospecto: el piloto ya saca tareas del proyecto.
  check(await db.from("whatsapp_chats").update({ kind: "cliente", project_id: project.id }).eq("deal_id", id).eq("kind", "prospecto").select("jid"))
  await addPayment(db, deal, { amount: input.amount, currency: input.currency, date, label: "Anticipo", rate })
  return { deal, customer: customer.name, project: project.name, created: { customer: newCustomer, project: !projectId } }
}

// Cobro de la venta: un ingreso del proyecto, igual que en Finanzas.
export async function addPayment(db: SupabaseClient, deal: Deal, p: { amount: number; currency: "MXN" | "USD"; date?: string; label?: string; rate?: number }): Promise<void> {
  if (!deal.project_id) throw new Error("La venta todavía no tiene proyecto: registra el anticipo.")
  if (!(p.amount > 0)) throw new Error("Falta el monto del pago.")
  const date = p.date || todayMx()
  if (!isDate(date)) throw new Error("La fecha debe ser AAAA-MM-DD.")
  // El mismo monto el mismo día casi siempre es un doble clic.
  const same = check(await db.from("income").select("id").eq("project_id", deal.project_id).eq("date", date).eq("original_amount", p.amount).eq("currency", p.currency)) as unknown[]
  if (same.length) throw new Error("Ese pago ya está registrado (mismo monto y fecha).")
  const rate = p.currency === "USD" ? 1 : p.rate ?? await getExchangeRate(date)
  if (!rate) throw new Error("No pude obtener el tipo de cambio de esa fecha; intenta de nuevo.")
  check(await db.from("income").insert({
    project_id: deal.project_id, amount: Math.round((p.amount / rate) * 100) / 100, currency: p.currency, original_amount: p.amount, exchange_rate: rate, date,
    description: `${p.label ?? "Pago"} - ${deal.company || deal.name}`,
  }).select("id"))
}
