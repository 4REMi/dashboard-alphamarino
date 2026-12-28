import { NextRequest, NextResponse } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"
import type { SupabaseClient } from "@supabase/supabase-js"
import { checkSecret, ghlResendPatch, mapGhlPayload, type QuoteLead } from "@/lib/quotes/core"
import { samePerson } from "@/lib/sales/core"

// Webhook de un workflow de GHL ("la oportunidad entra a Proposal Pending").
// Auth: ?secret=… o header x-quotes-secret con QUOTES_WEBHOOK_SECRET.
export async function POST(req: NextRequest) {
  if (!checkSecret(req.headers.get("x-quotes-secret") ?? req.nextUrl.searchParams.get("secret"))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })
  }
  let body: unknown
  try { body = await req.json() } catch { return NextResponse.json({ ok: false, error: "JSON inválido" }, { status: 400 }) }
  const lead = mapGhlPayload(body)
  const db = createAdminClient()
  const now = new Date().toISOString()
  // Ya está en el hub: la misma oportunidad, o un lead abierto de la misma
  // persona que se capturó a mano o llegó por WhatsApp (se liga, no se duplica).
  const existing = await findExisting(db, lead)
  if (existing) {
    const { error } = await db.from("quote_leads").update({ ...ghlResendPatch(existing, lead), raw: body as object, updated_at: now }).eq("id", existing.id)
    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, id: existing.id, updated: true })
  }
  const row = { ...lead, source: "ghl", raw: body as object, updated_at: now }
  const { data, error } = await db.from("quote_leads").insert({ ...row, status: "nuevo" }).select("id").single()
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, id: data.id })
}

async function findExisting(db: SupabaseClient, lead: ReturnType<typeof mapGhlPayload>) {
  if (lead.ghl_opportunity_id) {
    const { data, error } = await db.from("quote_leads").select("*").eq("ghl_opportunity_id", lead.ghl_opportunity_id).maybeSingle()
    if (error) throw new Error(error.message)
    if (data) return data as QuoteLead & Record<string, unknown>
  }
  // Leads abiertos sin oportunidad ligada; si hay varios, el más reciente.
  const { data, error } = await db.from("quote_leads").select("*").is("ghl_opportunity_id", null)
    .not("status", "in", "(ganada,perdida)").order("created_at", { ascending: false }).limit(500)
  if (error) throw new Error(error.message)
  return ((data ?? []) as (QuoteLead & Record<string, unknown>)[]).find((l) => samePerson(l, lead)) ?? null
}
