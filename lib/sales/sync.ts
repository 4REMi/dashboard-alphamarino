// Ventas unificadas: guarda la ficha (sales_deals) con su historial y la
// mantiene igual que su oportunidad en GHL. Lo usan el cron
// /api/cron/sync-sales, el hub de cotizaciones y las tools de ventas del MCP.
// SIN "use server": usa el cliente admin.
//
// Nada corre hasta que se hace la carga inicial (tool cargar_ventas con
// terminar): antes de eso GHL y el hub se contradicen y el espejo copiaría
// datos viejos. La marca es un evento con via = 'carga'.

import type { SupabaseClient } from "@supabase/supabase-js"
import type { QuoteLead } from "@/lib/quotes/core"
import { namedOnlySale } from "@/lib/inbox/names"
import { notify } from "@/lib/notifications/notify"
import { DEAL_STAGES, FACT_FIELDS, dealValue, ghlStage, ghlStatus, isClosed, samePerson, stageAfterQuote, whoWins, type DealStage, type FactField, type FactSource, type GhlOpp } from "@/lib/sales/core"
import { createOpportunity, findOrCreateContact, ghlReady, GhlError, listOpportunities, updateOpportunity, type OppPatch } from "@/lib/sales/ghl"

export interface Deal {
  id: string; name: string; company: string | null; phone: string | null; email: string | null
  stage: DealStage; stage_changed_at: string; value: number | null; closed_at: string | null
  ghl_contact_id: string | null; ghl_opportunity_id: string | null
  created_at: string; updated_at: string
  next_step: string | null; follow_up_at: string | null; lost_reason: string | null
  origin: string | null; referred_by: string | null; giro: string | null; need: string | null; budget: string | null
  socials: string | null; website: string | null; business_size: string | null; notes: string | null
  field_sources: Partial<Record<FactField, FactSource>>
  customer_id: string | null; project_id: string | null
}
export interface Who { actor: "persona" | "ia" | "sistema"; via: string; profile_id?: string | null }
const SYSTEM: Who = { actor: "sistema", via: "ghl" }
const IN_GHL: Who = { actor: "persona", via: "ghl" }

export const check = <T,>({ data, error }: { data: T; error: { message: string } | null }): NonNullable<T> => {
  if (error) throw new Error(error.message)
  return data as NonNullable<T>
}
const stageLabel = (s: string) => DEAL_STAGES.find((x) => x.key === s)?.label ?? s
const title = (d: { name: string; company: string | null }) => d.company || d.name
const money = (n: number) => `$${n.toLocaleString("es-MX")}`

// ── Guardar con historial ─────────────────────────────────────────

export async function isLive(db: SupabaseClient): Promise<boolean> {
  const { data } = await db.from("sales_events").select("id").eq("via", "carga").limit(1)
  return !!data?.length
}

export async function createDeal(db: SupabaseClient, row: Partial<Deal> & { name: string; stage: DealStage } & Record<string, unknown>, who: Who): Promise<Deal> {
  const deal = check(await db.from("sales_deals").insert({ ...row, ...(isClosed(row.stage) ? { closed_at: new Date().toISOString() } : {}) }).select("*").single()) as Deal
  check(await db.from("sales_events").insert({ deal_id: deal.id, ...who, field: "creada", new_value: row.stage }).select("id"))
  return deal
}

export const DEAL_EDITABLE = ["name", "company", "phone", "email", "stage", "value", "next_step", "follow_up_at", "lost_reason", "origin", "referred_by", "giro", "need", "budget", "socials", "website", "business_size", "notes", "customer_id", "project_id", "ghl_contact_id", "ghl_opportunity_id"] as const
export type DealPatch = Partial<Pick<Deal, (typeof DEAL_EDITABLE)[number]>>
export async function saveDeal(db: SupabaseClient, deal: Deal, input: DealPatch, who: Who, factSource?: FactSource): Promise<Deal> {
  const patch: Record<string, unknown> = {}
  const before = deal as unknown as Record<string, unknown>
  for (const k of DEAL_EDITABLE) {
    if (input[k] === undefined) continue
    const v = typeof input[k] === "string" ? (input[k] as string).trim() || null : input[k]
    if (v !== (before[k] ?? null)) patch[k] = v
  }
  const changed = Object.keys(patch)
  if (!changed.length) return deal
  const now = new Date().toISOString()
  const row: Record<string, unknown> = { ...patch, updated_at: now }
  if ("stage" in patch) Object.assign(row, { stage_changed_at: now, closed_at: isClosed(patch.stage as DealStage) ? now : null })
  const facts = FACT_FIELDS.filter((k) => k in patch)
  const source = factSource ?? (who.actor === "sistema" ? null : who.actor)
  if (facts.length && source) {
    const sources = { ...deal.field_sources }
    for (const k of facts) if (patch[k] == null) delete sources[k]; else sources[k] = source
    row.field_sources = sources
  }
  const saved = check(await db.from("sales_deals").update(row).eq("id", deal.id).select("*").single()) as Deal
  check(await db.from("sales_events").insert(changed.map((k) => ({
    deal_id: deal.id, ...who, field: k, old_value: before[k] == null ? null : String(before[k]), new_value: patch[k] == null ? null : String(patch[k]),
  }))).select("id"))
  return saved
}

// Llena solo lo que la ficha tiene vacío; nunca cambia un dato que ya está.
export async function fillEmpty(db: SupabaseClient, deal: Deal, known: DealPatch, source: FactSource, who: Who): Promise<Deal> {
  const patch = Object.fromEntries(Object.entries(known).filter(([k, v]) => v && deal[k as keyof Deal] == null)) as DealPatch
  return saveDeal(db, deal, patch, who, source)
}

export const quotesOf = async (db: SupabaseClient, dealId: string) =>
  check(await db.from("quote_leads").select("*").eq("deal_id", dealId)) as QuoteLead[]
export const openQuote = (q: { status: string }) => q.status !== "ganada" && q.status !== "perdida"

export async function alertAdmins(db: SupabaseClient, deal: Deal, text: string) {
  const { data } = await db.from("profiles").select("id").eq("role", "admin")
  for (const p of data ?? []) await notify(p.id as string, "sales_alert", { deal: title(deal), text })
}

// ── Dashboard → GHL ───────────────────────────────────────────────

const mirror = (d: Deal): OppPatch & { status: string } => ({
  pipelineStageId: DEAL_STAGES.find((s) => s.key === d.stage)!.ghlStageId,
  status: ghlStatus(d.stage),
  ...(d.value != null ? { monetaryValue: Number(d.value) } : {}),
})

// Deja la oportunidad igual que la ficha; si no existe, la liga o la crea.
// Devuelve false si todavía no se puede (sin teléfono ni correo).
export async function pushDeal(db: SupabaseClient, deal: Deal): Promise<boolean> {
  if (deal.ghl_opportunity_id) { await updateOpportunity(deal.ghl_opportunity_id, mirror(deal)); return true }
  if (isClosed(deal.stage)) return false
  const contactId = deal.ghl_contact_id ?? await findOrCreateContact(deal)
  if (!contactId) return false
  const taken = async (id: string) => !!check(await db.from("sales_deals").select("id").eq("ghl_opportunity_id", id)).length
  let oppId: string | null = null
  for (const o of await listOpportunities({ contactId })) if (o.status === "open" && !(await taken(o.id))) { oppId = o.id; break }
  if (oppId) await updateOpportunity(oppId, mirror(deal))
  else {
    try { oppId = await createOpportunity({ ...mirror(deal), name: title(deal), contactId }) } catch (e) {
      // GHL puede limitar a una oportunidad por contacto.
      if (!(e instanceof GhlError) || e.code !== "OPPORTUNITY_NO_DUPLICATE" || !e.existingId || await taken(e.existingId)) throw e
      oppId = e.existingId
      await updateOpportunity(oppId, mirror(deal))
    }
  }
  await saveDeal(db, deal, { ghl_contact_id: contactId, ghl_opportunity_id: oppId }, SYSTEM)
  return true
}

// ── Hub de cotizaciones → ficha ───────────────────────────────────

// Una cotización cambió de etapa o de precio. Nunca lanza: si GHL falla, la
// revisión periódica lo vuelve a intentar.
export async function onQuoteChanged(db: SupabaseClient, quoteId: string, statusChanged: boolean, via = "dashboard"): Promise<void> {
  try {
    const q = check(await db.from("quote_leads").select("*").eq("id", quoteId).single()) as QuoteLead
    if (!q.deal_id || !(await isLive(db))) return
    const deal = check(await db.from("sales_deals").select("*").eq("id", q.deal_id).single()) as Deal
    const all = await quotesOf(db, deal.id)
    const saved = await saveDeal(db, deal, {
      value: dealValue(all) ?? deal.value,
      ...(statusChanged ? { stage: stageAfterQuote(deal.stage, q.status, all.filter((x) => x.id !== q.id).map((x) => x.status)) } : {}),
    }, { actor: "persona", via })
    if (saved !== deal && ghlReady()) await pushDeal(db, saved)
  } catch (e) { console.error("[ventas] cotización sin reflejar:", e instanceof Error ? e.message : e) }
}

// Liga una cotización nueva a la venta abierta de esa persona, o crea la venta.
// La venta que nació de un chat puede no tener teléfono: esa se reconoce por su
// nombre completo, y la cotización le deja los datos que le faltan.
async function linkQuote(db: SupabaseClient, q: QuoteLead, open: Deal[]): Promise<Deal> {
  const match = open.find((d) => (q.ghl_opportunity_id && d.ghl_opportunity_id === q.ghl_opportunity_id) || samePerson(d, q)) ?? namedOnlySale(q.name, open)
  const wants: DealStage = q.status === "enviada" ? "enviada" : "por_cotizar"
  let deal: Deal
  if (match) {
    const early = ["nuevo", "contactado", "respondio", "diferida"].includes(match.stage) || (match.stage === "por_cotizar" && wants === "enviada")
    deal = early ? await saveDeal(db, match, { stage: wants }, { actor: "sistema", via: "dashboard" }) : match
    const known = dealFromQuote(q)
    deal = await fillEmpty(db, deal, { ...Object.fromEntries(FACT_FIELDS.map((k) => [k, known[k as keyof typeof known]])), ghl_contact_id: q.ghl_contact_id }, q.source === "ghl" ? "formulario" : "persona", { actor: "sistema", via: "dashboard" })
  } else {
    deal = await createDeal(db, {
      ...dealFromQuote(q), stage: wants, value: q.price,
      origin: q.source === "ghl" ? "campana" : null, ghl_contact_id: q.ghl_contact_id, ghl_opportunity_id: q.ghl_opportunity_id,
    }, { actor: "sistema", via: "dashboard" })
  }
  check(await db.from("quote_leads").update({ deal_id: deal.id }).eq("id", q.id).select("id"))
  return saveDeal(db, deal, { value: dealValue(await quotesOf(db, deal.id)) ?? deal.value }, { actor: "sistema", via: "dashboard" })
}

// Lo que ya se sabe de la persona, con su origen.
export function dealFromQuote(q: QuoteLead) {
  const facts = { company: q.company, phone: q.phone, email: q.email, giro: q.giro, need: q.problem, budget: q.investment, socials: q.socials, website: q.website, business_size: q.business_size }
  const from = q.source === "ghl" ? "formulario" : "persona"
  return { name: q.name, ...facts, field_sources: Object.fromEntries(Object.entries(facts).filter(([, v]) => v).map(([k]) => [k, from])) }
}

// ── GHL → ficha ───────────────────────────────────────────────────

// Alguien movió la venta (en GHL o en la pantalla Ventas): se refleja en sus
// cotizaciones. Devuelve lo que falta que decida una persona.
export async function mirrorToQuotes(db: SupabaseClient, deal: Deal, source = "ghl"): Promise<string | null> {
  const quotes = await quotesOf(db, deal.id)
  const open = quotes.filter(openQuote)
  const now = new Date().toISOString()
  const setStatus = async (ids: string[], row: Record<string, unknown>) => { if (ids.length) check(await db.from("quote_leads").update({ ...row, updated_at: now }).in("id", ids).select("id")) }
  if (deal.stage === "por_cotizar" && !quotes.length) check(await db.from("quote_leads").insert(quoteFromDeal(deal, source)).select("id"))
  if (deal.stage === "enviada" && !open.some((q) => q.status === "enviada")) {
    if (open.length !== 1) return open.length ? "Tiene varias cotizaciones: marca cuál se envió." : "No tiene cotización en el dashboard."
    await setStatus([open[0].id], { status: "enviada", sent_at: now })
  }
  if (deal.stage === "perdida") {
    await setStatus(open.map((q) => q.id), { status: "perdida", closed_at: now })
    return deal.lost_reason ? null : "Falta anotar el motivo."
  }
  if (deal.stage === "ganada") {
    if (quotes.some((q) => q.status === "ganada")) return null
    if (open.length === 1) await setStatus([open[0].id], { status: "ganada", closed_at: now })
    return `Confirma qué cotización y en cuánto${deal.value != null ? ` (hoy dice ${money(Number(deal.value))})` : ""}.`
  }
  return null
}

// Una cotización nueva ya con lo que se sabe de la venta.
export const quoteFromDeal = (d: Deal, source = "manual") => ({
  source, status: "nuevo", name: d.name, company: d.company, phone: d.phone, email: d.email,
  giro: d.giro, problem: d.need, investment: d.budget, socials: d.socials, website: d.website, business_size: d.business_size,
  ghl_contact_id: d.ghl_contact_id, ghl_opportunity_id: d.ghl_opportunity_id, deal_id: d.id,
})

async function reconcile(db: SupabaseClient, deal: Deal, o: GhlOpp): Promise<"igual" | "ghl" | "dashboard"> {
  const winner = whoWins(deal, o)
  const theirs = Number(o.monetaryValue ?? 0)
  let d = deal
  if (winner === "ghl") {
    d = await saveDeal(db, d, { stage: ghlStage(o)! }, IN_GHL)
    const alert = await mirrorToQuotes(db, d)
    if (alert) await alertAdmins(db, d, `en GHL quedó en ${stageLabel(d.stage)}. ${alert}`)
  }
  if (d.value == null && theirs > 0) d = await saveDeal(db, d, { value: theirs }, IN_GHL)
  // El precio manda desde el dashboard: si en GHL dice otra cosa, se corrige y se avisa.
  const price = d.value != null && Number(d.value) !== theirs
  if (winner === "dashboard") await updateOpportunity(o.id, mirror(d))
  else if (price) await updateOpportunity(o.id, { monetaryValue: Number(d.value) })
  if (price && theirs > 0) await alertAdmins(db, d, `GHL decía ${money(theirs)} y quedó en ${money(Number(d.value))}, el precio del dashboard.`)
  return winner === "igual" && price ? "dashboard" : winner
}

// Revisión completa: liga lo suelto y corrige lo que no coincida.
export async function syncSales(db: SupabaseClient) {
  const r = { activo: await isLive(db), nuevas: 0, desdeGhl: 0, haciaGhl: 0, sinContacto: 0, errores: [] as string[] }
  if (!r.activo) return r
  const each = async <T,>(items: T[], label: (x: T) => string, fn: (x: T) => Promise<void>) => {
    for (const x of items) try { await fn(x) } catch (e) { r.errores.push(`${label(x)}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  const readDeals = async () => check(await db.from("sales_deals").select("*").limit(1000)) as Deal[]

  const opps = await listOpportunities()
  const loose = (check(await db.from("quote_leads").select("*").is("deal_id", null).limit(500)) as QuoteLead[]).filter(openQuote)
  await each(loose, title, async (q) => { await linkQuote(db, q, (await readDeals()).filter((d) => !isClosed(d.stage))) })

  const deals = await readDeals()
  await each(opps, (o) => o.contact?.name || o.name || o.id, async (o) => {
    let deal = deals.find((d) => d.ghl_opportunity_id === o.id)
    if (!deal) {
      const stage = ghlStage(o)
      if (!stage || stage === "perdida") return
      const who = { phone: o.contact?.phone, email: o.contact?.email, ghl_contact_id: o.contactId }
      let i = isClosed(stage) ? -1 : deals.findIndex((d) => !d.ghl_opportunity_id && !isClosed(d.stage) && samePerson(d, who))
      if (i < 0 && !isClosed(stage)) {
        const named = namedOnlySale(o.contact?.name ?? "", deals.filter((d) => !isClosed(d.stage)))
        if (named && !named.ghl_opportunity_id) i = deals.indexOf(named)
      }
      if (i >= 0) deal = deals[i] = await saveDeal(db, deals[i], {
        ghl_opportunity_id: o.id, ghl_contact_id: o.contactId ?? null, phone: deals[i].phone ?? who.phone ?? null, email: deals[i].email ?? who.email ?? null,
      }, SYSTEM)
      else {
        deals.push(await createDeal(db, {
          name: o.contact?.name || o.name || "Sin nombre", company: o.contact?.companyName || null, phone: o.contact?.phone ?? null, email: o.contact?.email ?? null,
          stage, stage_changed_at: o.lastStageChangeAt ?? new Date().toISOString(), value: Number(o.monetaryValue ?? 0) || null, ghl_contact_id: o.contactId ?? null, ghl_opportunity_id: o.id,
        }, SYSTEM))
        r.nuevas++
        return
      }
    }
    const winner = await reconcile(db, deal, o)
    if (winner === "ghl") r.desdeGhl++
    if (winner === "dashboard") r.haciaGhl++
  })

  await each(deals.filter((d) => !d.ghl_opportunity_id && !isClosed(d.stage)), title, async (d) => {
    if (await pushDeal(db, d)) r.haciaGhl++; else r.sinContacto++
  })
  return r
}

export { stageLabel, title as dealTitle }
