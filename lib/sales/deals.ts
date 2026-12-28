// Pantalla Ventas: leer y cambiar ventas con su historial, su reflejo en las
// cotizaciones y en GHL. Lo usan las server actions de Ventas, la extensión y
// las tools del MCP. SIN "use server": usa el cliente admin; quien llama ya
// verificó que sea admin.

import type { SupabaseClient } from "@supabase/supabase-js"
import type { QuoteLead } from "@/lib/quotes/core"
import { dealValue, FACT_FIELDS, isClosed, latestTouch, mergeFacts, samePerson, stageAfterQuote, type FactConflict, type Facts, type FactSource, type Touch } from "@/lib/sales/core"
import { ghlContactUrl, ghlReady, lastTouches, saveNextStep } from "@/lib/sales/ghl"
import { check, createDeal, dealFromQuote, isLive, mirrorToQuotes, openQuote, pushDeal, quoteFromDeal, quotesOf, saveDeal, type Deal, type DealPatch, type Who } from "@/lib/sales/sync"

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function getDeal(db: SupabaseClient, id: string): Promise<Deal> {
  const { data, error } = await db.from("sales_deals").select("*").eq("id", id).maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error("No encontré esa venta.")
  return data as Deal
}

// ── Leer ──────────────────────────────────────────────────────────

export interface SalesData { deals: Deal[]; quotes: QuoteLead[]; touches: Record<string, Touch>; warning: string | null }

export async function loadSales(db: SupabaseClient): Promise<SalesData> {
  const { data, error } = await db.from("sales_deals").select("*").order("stage_changed_at", { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  const deals = (data ?? []) as Deal[]
  const [quotes, chats, ghl] = await Promise.all([
    db.from("quote_leads").select("*").not("deal_id", "is", null).order("created_at", { ascending: false }).limit(1000),
    db.from("whatsapp_chats").select("deal_id, last_in_at, last_out_at").not("deal_id", "is", null),
    // GHL lento o caído no debe tumbar la pantalla.
    ghlReady()
      ? Promise.race([lastTouches(), new Promise<never>((_, no) => setTimeout(() => no(new Error("GHL tardó demasiado")), 6_000))]).then((map) => ({ map, error: null }), (e) => ({ map: new Map<string, Touch>(), error: errText(e) }))
      : { map: new Map<string, Touch>(), error: "Falta conectar GHL" },
  ])
  const touches: Record<string, Touch> = {}
  for (const d of deals) {
    const mine = (chats.data ?? []).filter((c) => c.deal_id === d.id).flatMap((c) => [
      c.last_in_at ? { from: "ellos" as const, at: c.last_in_at as string } : null, c.last_out_at ? { from: "nosotros" as const, at: c.last_out_at as string } : null,
    ])
    const t = latestTouch(d.ghl_contact_id ? ghl.map.get(d.ghl_contact_id) : null, ...mine)
    if (t) touches[d.id] = t
  }
  return { deals, quotes: (quotes.data ?? []) as QuoteLead[], touches, warning: ghl.error ? `No pude leer las conversaciones de GHL: ${ghl.error}` : null }
}

export interface SaleEvent { id: string; created_at: string; actor: Who["actor"]; via: string; field: string; old_value: string | null; new_value: string | null; undone_at: string | null; who: string | null }
export interface Payment { id: string; date: string; amount: number; currency: string; original_amount: number | null; description: string | null }

export async function dealDetail(db: SupabaseClient, id: string) {
  const deal = await getDeal(db, id)
  const [events, payments, chats, project, customer] = await Promise.all([
    db.from("sales_events").select("*, profile:profiles(full_name)").eq("deal_id", id).order("created_at", { ascending: false }).limit(60),
    deal.project_id ? db.from("income").select("id, date, amount, currency, original_amount, description").eq("project_id", deal.project_id).order("date") : { data: [] },
    db.from("whatsapp_chats").select("id, name").eq("deal_id", id),
    deal.project_id ? db.from("projects").select("id, name").eq("id", deal.project_id).maybeSingle() : { data: null },
    deal.customer_id ? db.from("customers").select("id, name, company").eq("id", deal.customer_id).maybeSingle() : { data: null },
  ])
  return {
    events: (events.data ?? []).map((e) => ({ ...e, who: (e.profile as { full_name: string | null } | null)?.full_name ?? null })) as SaleEvent[],
    payments: (payments.data ?? []) as Payment[],
    chats: (chats.data ?? []) as { id: string; name: string }[],
    project: project.data as { id: string; name: string } | null,
    customer: customer.data as { id: string; name: string; company: string | null } | null,
    ghlUrl: deal.ghl_contact_id ? ghlContactUrl(deal.ghl_contact_id) : null,
  }
}

// ── Cambiar ───────────────────────────────────────────────────────

// Los datos de la venta que también vive en sus cotizaciones (Make las lee de ahí).
const QUOTE_FIELD: Partial<Record<keyof DealPatch, keyof QuoteLead>> = {
  name: "name", company: "company", phone: "phone", email: "email", giro: "giro", need: "problem", budget: "investment", socials: "socials", website: "website", business_size: "business_size",
}

export interface ChangeResult { deal: Deal; notice: string | null }

// Guarda, refleja en las cotizaciones y en GHL. Si GHL falla lo dice; la
// etapa y el monto se reintentan solos en la revisión de cada 10 minutos.
export async function changeDeal(db: SupabaseClient, id: string, patch: DealPatch, who: Who, factSource?: FactSource): Promise<ChangeResult> {
  const before = await getDeal(db, id)
  if (patch.name !== undefined && !patch.name?.trim()) throw new Error("La venta necesita un nombre.")
  if (patch.follow_up_at && !/^\d{4}-\d{2}-\d{2}$/.test(patch.follow_up_at)) throw new Error("La fecha debe ser AAAA-MM-DD.")
  if (patch.value !== undefined && patch.value !== before.value) {
    if (patch.value != null && !(Number(patch.value) >= 0)) throw new Error("El monto no es válido.")
    const priced = (await quotesOf(db, id)).filter((q) => q.status !== "perdida")
    if (priced.length > 1) throw new Error("Tiene varias cotizaciones: cambia el precio en la que corresponda.")
    if (priced.length) check(await db.from("quote_leads").update({ price: patch.value, updated_at: new Date().toISOString() }).eq("id", priced[0].id).select("id"))
  }
  const deal = await saveDeal(db, before, patch, who, factSource)
  if (deal === before) return { deal, notice: null }
  const notices: string[] = []

  const facts = Object.fromEntries((Object.keys(QUOTE_FIELD) as (keyof DealPatch)[]).filter((k) => deal[k] !== before[k]).map((k) => [QUOTE_FIELD[k]!, deal[k]]))
  if (Object.keys(facts).length) {
    const open = (await quotesOf(db, id)).filter(openQuote).map((q) => q.id)
    if (open.length) check(await db.from("quote_leads").update(facts).in("id", open).select("id"))
  }
  if (deal.stage !== before.stage) { const n = await mirrorToQuotes(db, deal, "manual"); if (n) notices.push(n) }

  if (ghlReady() && await isLive(db)) {
    if (deal.stage !== before.stage || deal.value !== before.value) try { await pushDeal(db, deal) } catch (e) { notices.push(`Guardado, pero GHL no lo aceptó: ${errText(e)}`) }
    if (deal.ghl_contact_id && (deal.next_step !== before.next_step || deal.follow_up_at !== before.follow_up_at)) {
      try { await saveNextStep(deal.ghl_contact_id, deal.next_step, deal.follow_up_at) } catch (e) { notices.push(`El próximo paso no se copió a GHL: ${errText(e)}`) }
    }
  }
  return { deal: notices.length ? await getDeal(db, id) : deal, notice: notices.join(" ") || null }
}

// Lo que se supo en una conversación: llena lo vacío y no pisa lo de una
// persona. Lo que se contradice se devuelve para que alguien decida.
export async function enrichDeal(db: SupabaseClient, id: string, incoming: Facts & { next_step?: string | null; follow_up_at?: string | null }, from: FactSource, who: Who): Promise<{ deal: Deal; saved: string[]; conflicts: FactConflict[] }> {
  const deal = await getDeal(db, id)
  const { patch, conflicts } = mergeFacts(deal, deal.field_sources ?? {}, incoming, from)
  const full: DealPatch = { ...patch }
  if (incoming.next_step?.trim()) full.next_step = incoming.next_step
  if (incoming.follow_up_at) full.follow_up_at = incoming.follow_up_at
  if (!Object.keys(full).length) return { deal, saved: [], conflicts }
  const r = await changeDeal(db, id, full, who, from)
  const saved = Object.keys(full).filter((k) => r.deal[k as keyof Deal] !== deal[k as keyof Deal])
  return { deal: r.deal, saved, conflicts }
}

// Deshacer un cambio que la IA guardó sola, si nadie lo cambió después.
export async function undoEvent(db: SupabaseClient, eventId: string, who: Who): Promise<ChangeResult> {
  const { data: e } = await db.from("sales_events").select("*").eq("id", eventId).maybeSingle()
  if (!e || e.actor !== "ia" || e.undone_at) throw new Error("Ese cambio ya no se puede deshacer.")
  if (![...FACT_FIELDS, "next_step", "follow_up_at"].includes(e.field)) throw new Error("Solo se deshacen datos y próximo paso.")
  const deal = await getDeal(db, e.deal_id)
  const now = (deal as unknown as Record<string, unknown>)[e.field]
  if (String(now ?? "") !== String(e.new_value ?? "")) throw new Error("Alguien ya cambió ese dato después.")
  const r = await changeDeal(db, deal.id, { [e.field]: e.old_value }, who, "ia")
  check(await db.from("sales_events").update({ undone_at: new Date().toISOString() }).eq("id", eventId).select("id"))
  return r
}

// Nueva venta, o la que ya está abierta de esa misma persona.
export async function openDeal(db: SupabaseClient, input: DealPatch & { name: string }, who: Who): Promise<{ deal: Deal; existed: boolean }> {
  const row = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === "string" ? v.trim() || null : v]).filter(([, v]) => v != null)) as DealPatch
  if (!row.name) throw new Error("Falta el nombre.")
  const open = (check(await db.from("sales_deals").select("*").limit(1000)) as Deal[]).filter((d) => !isClosed(d.stage))
  const match = open.find((d) => samePerson(d, row))
  if (match) return { deal: match, existed: true }
  const source: FactSource = who.actor === "ia" ? "ia" : "persona"
  const deal = await createDeal(db, {
    ...row, name: row.name, stage: row.stage ?? "nuevo", created_by: who.profile_id ?? null,
    field_sources: Object.fromEntries(FACT_FIELDS.filter((k) => row[k]).map((k) => [k, source])),
  }, who)
  if (ghlReady() && await isLive(db)) try { await pushDeal(db, deal) } catch (e) { console.error("[ventas] venta nueva sin reflejar:", errText(e)) }
  return { deal: await getDeal(db, deal.id), existed: false }
}

// ── Cotizaciones de la venta ──────────────────────────────────────

export async function addQuote(db: SupabaseClient, dealId: string, who: Who): Promise<string> {
  const deal = await getDeal(db, dealId)
  const others = await quotesOf(db, dealId)
  // La oportunidad de GHL solo puede ir en una cotización.
  const row = { ...quoteFromDeal(deal), ...(others.length ? { ghl_opportunity_id: null } : {}) }
  const [q] = check(await db.from("quote_leads").insert(row).select("id")) as { id: string }[]
  const stage = stageAfterQuote(deal.stage, "nuevo", others.map((o) => o.status))
  if (stage !== deal.stage) await changeDeal(db, dealId, { stage }, who)
  return q.id
}

// Una cotización que en realidad es de otro negocio: se va a su propia venta.
export async function separateQuote(db: SupabaseClient, quoteId: string, who: Who): Promise<Deal> {
  const { data } = await db.from("quote_leads").select("*").eq("id", quoteId).maybeSingle()
  const q = data as QuoteLead | null
  if (!q?.deal_id) throw new Error("Esa cotización no está ligada a una venta.")
  const from = await getDeal(db, q.deal_id)
  if ((await quotesOf(db, from.id)).length < 2) throw new Error("Es la única cotización de esta venta.")
  const stage = q.status === "enviada" || q.status === "ganada" || q.status === "perdida" ? q.status : "por_cotizar"
  const deal = await createDeal(db, { ...dealFromQuote(q), stage, value: q.price, origin: from.origin, referred_by: from.referred_by, ghl_contact_id: from.ghl_contact_id }, who)
  check(await db.from("quote_leads").update({ deal_id: deal.id, ghl_opportunity_id: null }).eq("id", quoteId).select("id"))
  const rest = await quotesOf(db, from.id)
  const saved = await saveDeal(db, from, { value: dealValue(rest) }, who)
  if (saved !== from && ghlReady() && await isLive(db)) try { await pushDeal(db, saved) } catch (e) { console.error("[ventas]", errText(e)) }
  return deal
}
