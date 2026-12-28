import type { SupabaseClient } from "@supabase/supabase-js"
import { contextForMake, hasTemplate, PROPOSAL_TYPES, type QuoteLead, type QuoteStatus } from "@/lib/quotes/core"
import { onQuoteChanged, saveDeal, type Deal } from "@/lib/sales/sync"
import { signLead } from "@/lib/quotes/sign"

// Operaciones del hub con un cliente ya autorizado (admin). Las usan las
// server actions (dashboard) y el MCP — misma lógica en los dos.

export const EDITABLE = ["name", "company", "email", "phone", "giro", "website", "socials", "problem", "investment", "business_size", "offer", "ai_summary", "notes", "proposal_type", "price", "status", "proposal_pdf_url", "proposal_slides_url"] as const
export type QuotePatch = Partial<Pick<QuoteLead, (typeof EDITABLE)[number]>>

export async function listLeads(db: SupabaseClient): Promise<QuoteLead[]> {
  const { data, error } = await db.from("quote_leads").select("*").order("created_at", { ascending: false }).limit(500)
  if (error) return [] // sin la migración 119
  return (data ?? []) as QuoteLead[]
}

export async function updateLead(db: SupabaseClient, id: string, patch: QuotePatch, via?: string): Promise<void> {
  const clean: Record<string, unknown> = {}
  for (const k of EDITABLE) if (k in patch) { const v = (patch as Record<string, unknown>)[k]; clean[k] = v === "" ? null : v }
  const now = new Date().toISOString()
  let moved = false
  if (patch.status) {
    const { data: cur } = await db.from("quote_leads").select("status").eq("id", id).single()
    if (cur && cur.status !== patch.status) {
      moved = true
      if (patch.status === "enviada") clean.sent_at = now
      if (patch.status === "ganada" || patch.status === "perdida") clean.closed_at = now
      else clean.closed_at = null
    }
  }
  clean.updated_at = now
  let { error } = await db.from("quote_leads").update(clean).eq("id", id)
  if (error && /sent_at|closed_at/.test(error.message)) {
    // Sin la migración 120 todavía: se guarda sin esas fechas.
    delete clean.sent_at; delete clean.closed_at
    ;({ error } = await db.from("quote_leads").update(clean).eq("id", id))
  }
  if (error) throw new Error(error.message)
  if (moved || "price" in patch) await onQuoteChanged(db, id, moved, via)
  await factsToDeal(db, id, clean, via)
}

// Los datos del negocio son de la venta: lo que se corrige en una cotización
// también se corrige en su ficha.
const DEAL_FIELD: Record<string, keyof Deal> = { company: "company", phone: "phone", email: "email", giro: "giro", problem: "need", investment: "budget", socials: "socials", website: "website", business_size: "business_size" }
async function factsToDeal(db: SupabaseClient, quoteId: string, clean: Record<string, unknown>, via = "dashboard") {
  const facts = Object.fromEntries(Object.entries(DEAL_FIELD).filter(([k]) => clean[k]).map(([k, f]) => [f, clean[k]]))
  if (!Object.keys(facts).length) return
  const { data: q } = await db.from("quote_leads").select("deal_id").eq("id", quoteId).single()
  if (!q?.deal_id) return
  const { data: deal } = await db.from("sales_deals").select("*").eq("id", q.deal_id).maybeSingle()
  if (deal) await saveDeal(db, deal as Deal, facts, { actor: "persona", via })
}

export async function createLead(db: SupabaseClient, input: QuotePatch & { name: string; source?: string }): Promise<string> {
  if (!input.name?.trim()) throw new Error("Falta el nombre")
  const row: Record<string, unknown> = { source: input.source ?? "manual", status: "nuevo" }
  for (const k of EDITABLE) if (k in input) { const v = (input as Record<string, unknown>)[k]; row[k] = typeof v === "string" ? v.trim() || null : v }
  const { data, error } = await db.from("quote_leads").insert(row).select("id").single()
  if (error) throw new Error(error.message)
  return data.id
}

// Imagen vacía válida (1×1 px): el escenario de Make siempre manda una imagen a OpenAI.
const BLANK_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="

// Dirección firmada para que Make ligue el PDF de esta cotización: así el
// escenario no necesita guardar ninguna clave.
function callbackUrl(leadId: string): string {
  const base = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "") || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "")
  const sig = signLead(leadId)
  return base && sig ? `${base}/api/quotes/make-callback?lead=${leadId}&sig=${sig}` : ""
}

export async function generateProposal(db: SupabaseClient, id: string): Promise<QuoteLead> {
  const url = process.env.MAKE_QUOTE_WEBHOOK_URL
  if (!url) throw new Error("Falta configurar MAKE_QUOTE_WEBHOOK_URL (webhook del escenario Cotizador de Make).")
  const { data } = await db.from("quote_leads").select("*").eq("id", id).single()
  const lead = data as QuoteLead | null
  if (!lead) throw new Error("Lead no encontrado")
  if (!hasTemplate(lead.proposal_type)) throw new Error("Este tipo de propuesta todavía no tiene plantilla de Slides.")
  const type = PROPOSAL_TYPES.find((p) => p.key === lead.proposal_type)!
  const price = lead.price ?? type.defaultPrice
  const res = await fetch(url, {
    method: "POST",
    // El webhook "Cotizador — Intake" de Make pide la API key en x-make-apikey.
    headers: { "Content-Type": "application/json", ...(process.env.MAKE_QUOTE_WEBHOOK_APIKEY ? { "x-make-apikey": process.env.MAKE_QUOTE_WEBHOOK_APIKEY } : {}) },
    body: JSON.stringify({ texto: contextForMake({ ...lead, price }), imagen_mime: "image/png", imagen_data: BLANK_PNG, lead_id: lead.id, origen: "dashboard", callback_url: callbackUrl(lead.id) }),
  })
  if (!res.ok) throw new Error(`Make respondió ${res.status}`)
  // Sin esperar el aviso de regreso de Make: en cuanto Make acepta, la
  // propuesta se da por generada. El aviso (callback_url) solo liga el PDF.
  const now = new Date().toISOString()
  const patch = { status: "generada" as QuoteStatus, price, last_error: null, proposal_generated_at: now, updated_at: now }
  await db.from("quote_leads").update(patch).eq("id", id)
  await onQuoteChanged(db, id, lead.status !== patch.status)
  return { ...lead, ...patch }
}
