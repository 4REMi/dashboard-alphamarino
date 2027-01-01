// Chats de prospecto ↔ Ventas (sales_deals). Marcar un chat como Prospecto lo
// liga a su venta (la que ya existía o una nueva). Lo que la IA entiende de la
// conversación entra solo si es un dato o el próximo paso; etapa, precio y
// cierre esperan a una persona. Ver docs/agent-guides/ventas.md.
//
// SIN "use server": usa el cliente admin. Lo llaman las rutas de la extensión
// (después de withExtensionAuth), el Watcher y las tools del MCP.

import { createAdminClient } from "@/lib/supabase/admin"
import { ExtensionError } from "@/lib/ad-lab/extension"
import type { ChatConfig } from "@/lib/inbox/chats"
import type { VentasData } from "@/lib/inbox/whatsapp"
import { chatPhone, saleByName } from "@/lib/inbox/names"
import { DEAL_STAGES, isClosed, samePerson, type DealStage, type Facts, type FactSource } from "@/lib/sales/core"
import { addQuote, changeDeal, enrichDeal, getDeal, openDeal } from "@/lib/sales/deals"
import { contactByName, ghlReady } from "@/lib/sales/ghl"
import { loseDeal, winDeal } from "@/lib/sales/close"
import { check, openQuote, quotesOf, type Deal, type DealPatch, type Who } from "@/lib/sales/sync"

const db = () => createAdminClient()
const FIELD_NAME: Record<string, string> = {
  company: "negocio", giro: "giro", need: "qué necesita", budget: "presupuesto", phone: "teléfono", email: "correo", name: "nombre", referred_by: "quién recomendó", origin: "cómo llegó", next_step: "próximo paso", follow_up_at: "fecha",
}
export const stageName = (s: string | null | undefined) => DEAL_STAGES.find((x) => x.key === s)?.label ?? s ?? ""

export const openSales = async (): Promise<Deal[]> =>
  (check(await db().from("sales_deals").select("*").limit(1000)) as Deal[]).filter((d) => !isClosed(d.stage))

export interface SaleHints { dealId?: string | null; quoteLeadId?: string | null; facts?: Facts & { next_step?: string | null; follow_up_at?: string | null }; source?: FactSource; talk?: "in" | "out" | null }

// La venta del chat; si no tiene, la busca (id sugerido, su cotización, su
// teléfono, su nombre) y si no existe la abre. Si WhatsApp no muestra el
// teléfono, se toma del contacto de GHL que se llama exactamente igual.
export async function ensureSale(chat: ChatConfig, who: Who, hints: SaleHints = {}): Promise<{ dealId: string; existed: boolean }> {
  if (chat.dealId) return { dealId: chat.dealId, existed: true }
  const phone = chatPhone(chat.jid, chat.name)
  let id: string | null = null
  if (hints.dealId) id = ((await db().from("sales_deals").select("id").eq("id", hints.dealId).maybeSingle()).data?.id as string | undefined) ?? null
  const lead = hints.quoteLeadId ?? chat.quoteLeadId
  if (!id && lead) id = ((await db().from("quote_leads").select("deal_id").eq("id", lead).maybeSingle()).data?.deal_id as string | null | undefined) ?? null
  if (!id && !phone) id = saleByName(chat.name, await openSales())?.id ?? null
  const existed = !!id
  let r = { existed }
  if (!id) {
    const old: Record<string, DealStage> = { conversando: "respondio", propuesta: "por_cotizar", negociacion: "considerando" }
    const stage = old[chat.stage ?? ""] ?? (hints.talk === "in" ? "respondio" : hints.talk === "out" ? "contactado" : "nuevo")
    const contact = !phone && !chat.jid.endsWith("@g.us") && ghlReady()
      ? await contactByName(chat.name).catch((e) => { console.error("[ventas] sin contacto de GHL:", e instanceof Error ? e.message : e); return null }) : null
    const opened = await openDeal(db(), { name: chat.name, phone: phone ?? contact?.phone, email: contact?.email, ghl_contact_id: contact?.id, stage }, who, { byName: true })
    id = opened.deal.id
    r = { existed: opened.existed }
  }
  check(await db().from("whatsapp_chats").update({ deal_id: id, updated_at: new Date().toISOString() }).eq("id", chat.id).select("id"))
  // Lo que ya sabía el chat (ficha anterior) y lo que sugirió la IA.
  const p = chat.prospect
  await enrichDeal(db(), id, { company: p.negocio, need: p.necesidad, budget: p.presupuesto, next_step: chat.nextStep, follow_up_at: chat.followUpAt }, "ia", { ...who, actor: "ia" })
  if (hints.facts) await enrichDeal(db(), id, hints.facts, hints.source ?? "ia", { ...who, actor: hints.source === "persona" ? "persona" : "ia" })
  return { dealId: id, ...r }
}

// Cambios a mano desde el panel de la extensión.
export async function editSale(chat: ChatConfig, profileId: string, raw: Record<string, unknown>): Promise<{ notice: string | null }> {
  const who: Who = { actor: "persona", via: "extension", profile_id: profileId }
  if (chat.kind !== "prospecto") throw new ExtensionError("Este chat no está marcado como prospecto")
  if (raw.link === true) { await ensureSale(chat, who); return { notice: null } }
  if (!chat.dealId) throw new ExtensionError("Este chat todavía no tiene venta")
  if (raw.separate === true) {
    const { deal } = await openDeal(db(), { name: chat.name, phone: chatPhone(chat.jid, chat.name), stage: "respondio" }, who)
    if (deal.id === chat.dealId) throw new ExtensionError("Es la misma persona (mismo teléfono): cámbialo en Ventas.")
    check(await db().from("whatsapp_chats").update({ deal_id: deal.id, quote_lead_id: null }).eq("id", chat.id).select("id"))
    return { notice: "Quedó en una venta nueva." }
  }
  if (typeof raw.phone === "string") return setPhone(chat, raw.phone.trim(), who)
  const patch: DealPatch = {}
  if (typeof raw.nextStep === "string") patch.next_step = raw.nextStep.trim().slice(0, 500) || null
  if ("followUpAt" in raw) patch.follow_up_at = typeof raw.followUpAt === "string" && raw.followUpAt ? raw.followUpAt : null
  return { notice: (await changeDeal(db(), chat.dealId, patch, who)).notice }
}

// WhatsApp ya no deja ver el teléfono de un contacto guardado: se escribe una
// vez. Si ya es de otra venta abierta, el chat se pasa a esa.
async function setPhone(chat: ChatConfig, phone: string, who: Who) {
  if (phone.replace(/[^0-9]/g, "").length < 10) throw new ExtensionError("El teléfono necesita 10 dígitos.")
  const deal = await getDeal(db(), chat.dealId!)
  const other = (await openSales()).find((d) => d.id !== deal.id && samePerson(d, { phone }))
  if (!other) return { notice: (await changeDeal(db(), deal.id, { phone }, who)).notice }
  const bare = !deal.ghl_opportunity_id && !deal.project_id && !(await quotesOf(db(), deal.id)).length
  if (!bare) throw new ExtensionError(`Ese teléfono ya es de la venta «${other.company || other.name}». Si es la misma persona, únelas en Ventas.`)
  await enrichDeal(db(), other.id, { company: deal.company, need: deal.need, budget: deal.budget, giro: deal.giro }, "ia", { ...who, actor: "ia" })
  check(await db().from("whatsapp_chats").update({ deal_id: other.id }).eq("deal_id", deal.id).select("id"))
  check(await db().from("sales_deals").delete().eq("id", deal.id).select("id"))
  return { notice: `Ya estaba en Ventas: «${other.company || other.name}».` }
}

// ── Lo que propone la IA ──────────────────────────────────────────

const factsOf = (v: Partial<VentasData>) => ({
  company: v.empresa ?? v.negocio, giro: v.giro, need: v.necesidad, budget: v.presupuesto, phone: v.telefono, email: v.correo, next_step: v.siguientePaso, follow_up_at: v.fechaSeguimiento,
})

// Guarda datos y próximo paso. Devuelve qué guardó (para deshacer) y lo que no
// tocó porque lo escribió una persona.
export async function saveSaleFacts(dealId: string, v: Partial<VentasData>, who: Who): Promise<{ label: string | null; undo: string[] }> {
  const { deal, saved, conflicts } = await enrichDeal(db(), dealId, factsOf(v), "ia", who)
  // Un chat sin contacto guardado se llama como su teléfono hasta saber el nombre.
  if (v.nombre && /^[+\d\s()\-. ]+$/.test(deal.name)) { await changeDeal(db(), dealId, { name: v.nombre }, who); saved.push("name") }
  const { data } = saved.length
    ? await db().from("sales_events").select("id, field").eq("deal_id", dealId).eq("actor", "ia").in("field", saved.filter((f) => f !== "name")).order("created_at", { ascending: false }).limit(40)
    : { data: [] }
  const undo = saved.flatMap((f) => (data ?? []).find((e) => e.field === f)?.id ?? []) as string[]
  const names = (list: string[]) => list.map((f) => FIELD_NAME[f] ?? f).join(", ")
  const label = [
    saved.length ? `Guardado en Ventas: ${names(saved)}` : null,
    conflicts.length ? `No cambié ${names(conflicts.map((c) => c.field))}: ya lo había escrito una persona` : null,
  ].filter(Boolean).join(". ")
  return { label: label || null, undo }
}

// Lo que sí espera visto bueno de una propuesta de la IA (null = nada).
export async function saleDecision(dealId: string, v: VentasData): Promise<VentasData | null> {
  const deal = await getDeal(db(), dealId)
  const etapa = v.etapa && v.etapa !== deal.stage ? v.etapa : null
  const precio = v.precio && Number(v.precio) !== Number(deal.value) ? v.precio : null
  if (!etapa && !precio) return null
  const empty = Object.fromEntries(Object.keys(v).map((k) => [k, null])) as unknown as VentasData
  return { ...empty, etapa, precio, motivo: etapa === "perdida" ? v.motivo : null }
}

// Una persona aprobó el paso. Lo que ella editó manda; lo demás entra como IA.
export async function approveSale(chat: ChatConfig, item: { tipo: string; ventas?: VentasData | null; descripcion?: string | null; cita?: string | null }, original: Partial<VentasData> | null, profileId: string, via: string): Promise<string> {
  const me: Who = { actor: "persona", via, profile_id: profileId }
  const v = item.ventas ?? ({} as VentasData)
  if (v.etapa === "ganada" || v.etapa === "perdida" || v.precio) {
    const { data } = await db().from("profiles").select("role").eq("id", profileId).maybeSingle()
    if (data?.role !== "admin") throw new ExtensionError("El precio y el cierre solo los aprueba un admin.")
  }
  if (v.etapa === "perdida" && !v.motivo) throw new ExtensionError("Escribe el motivo antes de aprobar.")
  const { dealId } = await ensureSale(chat, me)
  const edited = Object.fromEntries(Object.entries(v).filter(([k, x]) => x && x !== (original?.[k as keyof VentasData] ?? null))) as Partial<VentasData>
  const same = Object.fromEntries(Object.entries(v).filter(([k]) => !(k in edited))) as Partial<VentasData>
  const done: string[] = []
  const facts = await saveSaleFacts(dealId, same, { ...me, actor: "ia" })
  if (facts.label) done.push(facts.label)
  const mine = await enrichDeal(db(), dealId, factsOf(edited), "persona", me)
  if (mine.saved.length) done.push(`Guardado: ${mine.saved.map((f) => FIELD_NAME[f] ?? f).join(", ")}`)

  if (item.tipo === "propuesta") {
    const quotes = await quotesOf(db(), dealId)
    const pending = quotes.find((q) => openQuote(q) && q.status !== "enviada")
    const id = pending?.id ?? await addQuote(db(), dealId, me)
    const day = new Date().toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" })
    const notes = [pending?.notes, item.descripcion, item.cita && `Lo que se dijo:\n${item.cita}`, `— Desde WhatsApp («${chat.name}», ${day})`].filter(Boolean).join("\n\n")
    check(await db().from("quote_leads").update({ notes, updated_at: new Date().toISOString() }).eq("id", id).select("id"))
    check(await db().from("whatsapp_chats").update({ quote_lead_id: id }).eq("id", chat.id).select("id"))
    done.push(pending ? "Ya estaba por cotizar: se agregó lo nuevo" : "Quedó por cotizar en Ventas")
  }

  const price = v.precio ? Number(v.precio) : null
  if (v.etapa === "ganada") {
    const live = (await quotesOf(db(), dealId)).filter((q) => q.status !== "perdida")
    if (live.length > 1) throw new ExtensionError("Tiene varias cotizaciones: márcala ganada en Ventas para elegir cuál.")
    const r = await winDeal(db(), dealId, { quoteId: live[0]?.id ?? null, value: price }, me)
    done.push("Marcada ganada", ...(r.notice ? [r.notice] : []))
  } else {
    if (price != null) { const r = await changeDeal(db(), dealId, { value: price }, me); done.push(`Precio: $${price.toLocaleString("es-MX")}`, ...(r.notice ? [r.notice] : [])) }
    if (v.etapa && v.etapa !== (await getDeal(db(), dealId)).stage) {
      const r = v.etapa === "perdida" ? await loseDeal(db(), dealId, v.motivo!, me) : await changeDeal(db(), dealId, { stage: v.etapa as DealStage }, me)
      done.push(`Etapa: ${stageName(v.etapa)}`, ...(r.notice ? [r.notice] : []))
    }
  }
  return done.join(". ") || "Sin cambios"
}
