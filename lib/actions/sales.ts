"use server"

import { revalidatePath } from "next/cache"
import { requireRole } from "@/lib/auth/guards"
import { createAdminClient } from "@/lib/supabase/admin"
import { addQuote, changeDeal, dealDetail, getDeal, mergeDeals, openDeal, separateQuote, undoEvent, type ChangeResult } from "@/lib/sales/deals"
import { addPayment, loseDeal, matchCustomer, registerDeposit, suggestedScope, winDeal, type DepositInput } from "@/lib/sales/close"
import type { DealPatch, Who } from "@/lib/sales/sync"
import type { DealStage } from "@/lib/sales/core"
import type { ScopeOffer } from "@/components/projects/scope-picker"

// Pantalla Ventas (solo admin). La lógica vive en lib/sales/.

// Lo que se edita a mano. Las ligas (GHL, cliente, proyecto) y el cierre van
// por su propia acción.
const FIELDS = ["name", "company", "phone", "email", "value", "next_step", "follow_up_at", "lost_reason", "origin", "referred_by", "giro", "need", "budget", "socials", "website", "business_size", "notes"] as const
export type SaleFields = Pick<DealPatch, (typeof FIELDS)[number]>
const only = (patch: SaleFields): DealPatch => Object.fromEntries(FIELDS.filter((k) => k in patch).map((k) => [k, patch[k]]))

const me = (profile_id: string): Who => ({ actor: "persona", via: "dashboard", profile_id })
const done = () => revalidatePath("/ventas")

export async function getSaleDetail(id: string) {
  await requireRole(["admin"])
  return dealDetail(createAdminClient(), id)
}

export async function updateSale(id: string, patch: SaleFields): Promise<ChangeResult> {
  const who = me(await requireRole(["admin"]))
  const r = await changeDeal(createAdminClient(), id, only(patch), who)
  done()
  return r
}

export async function moveSale(id: string, stage: DealStage): Promise<ChangeResult> {
  const who = me(await requireRole(["admin"]))
  if (stage === "ganada" || stage === "perdida") throw new Error("Para cerrar usa Ganada o Perdida.")
  const r = await changeDeal(createAdminClient(), id, { stage }, who)
  done()
  return r
}

export async function createSale(input: SaleFields & { name: string }): Promise<{ id: string; existed: boolean }> {
  const who = me(await requireRole(["admin"]))
  const r = await openDeal(createAdminClient(), { ...only(input), name: input.name }, who, { byName: true })
  done()
  return { id: r.deal.id, existed: r.existed }
}

export async function mergeSales(id: string, otherId: string): Promise<ChangeResult> {
  const who = me(await requireRole(["admin"]))
  const r = await mergeDeals(createAdminClient(), id, otherId, who)
  done()
  return r
}

export async function winSale(id: string, input: { quoteId?: string | null; value?: number | null }) {
  const who = me(await requireRole(["admin"]))
  const r = await winDeal(createAdminClient(), id, input, who)
  done()
  return r
}

export async function loseSale(id: string, reason: string): Promise<ChangeResult> {
  const who = me(await requireRole(["admin"]))
  const r = await loseDeal(createAdminClient(), id, reason, who)
  done()
  return r
}

export async function undoSaleEvent(eventId: string): Promise<ChangeResult> {
  const who = me(await requireRole(["admin"]))
  const r = await undoEvent(createAdminClient(), eventId, who)
  done()
  return r
}

export async function addSaleQuote(dealId: string): Promise<string> {
  const who = me(await requireRole(["admin"]))
  const id = await addQuote(createAdminClient(), dealId, who)
  done()
  return id
}

export async function separateSaleQuote(quoteId: string): Promise<string> {
  const who = me(await requireRole(["admin"]))
  const deal = await separateQuote(createAdminClient(), quoteId, who)
  done()
  return deal.id
}

// Lo que necesita la ventana de anticipo, ya propuesto.
export async function getDepositOptions(dealId: string) {
  await requireRole(["admin"])
  const db = createAdminClient()
  const deal = await getDeal(db, dealId)
  const [customer, scope, customers, projects, types, phases, offers, people] = await Promise.all([
    matchCustomer(db, deal), suggestedScope(db, deal),
    db.from("customers").select("id, name, company").order("name"),
    db.from("projects").select("id, name, customer_id").eq("status", "Active").order("name"),
    db.from("project_types").select("id, name, default_phase_set_id").order("name"),
    db.from("phase_set_phases").select("id, name, phase_set_id").order("phase_order"),
    db.from("service_offers").select("id, category, name, deliverables").eq("status", "active").order("category"),
    db.from("profiles").select("id, full_name").order("full_name"),
  ])
  return {
    customer, scope,
    customers: (customers.data ?? []) as { id: string; name: string; company: string | null }[],
    projects: (projects.data ?? []) as { id: string; name: string; customer_id: string | null }[],
    types: (types.data ?? []).map((t) => ({ id: t.id as string, name: t.name as string, phases: (phases.data ?? []).filter((p) => p.phase_set_id === t.default_phase_set_id).map((p) => ({ id: p.id as string, name: p.name as string })) })),
    offers: (offers.data ?? []) as unknown as ScopeOffer[],
    people: (people.data ?? []) as { id: string; full_name: string | null }[],
  }
}

export async function registerSaleDeposit(dealId: string, input: DepositInput) {
  const profileId = await requireRole(["admin"])
  const r = await registerDeposit(createAdminClient(), dealId, input, profileId, me(profileId))
  done()
  for (const p of ["/projects", "/customers", "/finances"]) revalidatePath(p)
  return r
}

export async function registerSalePayment(dealId: string, input: { amount: number; currency: "MXN" | "USD"; date?: string }): Promise<void> {
  await requireRole(["admin"])
  const db = createAdminClient()
  await addPayment(db, await getDeal(db, dealId), input)
  done()
  revalidatePath("/finances")
}
