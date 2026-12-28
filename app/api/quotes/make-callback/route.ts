import { NextRequest, NextResponse } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { checkSecret } from "@/lib/quotes/core"
import { validLeadSignature } from "@/lib/quotes/sign"

// Make avisa que terminó una propuesta. Con lead_id actualiza ese lead; sin
// lead_id (vino del atajo del iPhone) crea uno nuevo para que también quede
// en el hub. Body: { lead_id?, business_name?, development_type?, price?,
// pdf_url?, slides_url?, error? }
//
// Auth: el secreto de siempre, o la dirección firmada que el dashboard le manda
// a Make en cada propuesta (?lead=…&sig=…), que solo sirve para esa cotización.
export async function POST(req: NextRequest) {
  const signed = req.nextUrl.searchParams.get("lead")
  const okSigned = validLeadSignature(signed, req.nextUrl.searchParams.get("sig"))
  if (!okSigned && !checkSecret(req.headers.get("x-quotes-secret") ?? req.nextUrl.searchParams.get("secret"))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })
  }
  let b: Record<string, unknown>
  try {
    b = (req.headers.get("content-type") ?? "").includes("form") ? Object.fromEntries(await req.formData()) : await req.json()
  } catch { return NextResponse.json({ ok: false, error: "Cuerpo inválido" }, { status: 400 }) }
  const s = (k: string) => (typeof b[k] === "string" && (b[k] as string).trim() ? (b[k] as string).trim() : null)
  const price = b.price != null && b.price !== "" && !Number.isNaN(Number(b.price)) ? Number(b.price) : null
  const type = (s("development_type") ?? "").toLowerCase().includes("ecommerce") ? "web_ecommerce" : s("development_type") ? "web_informativo" : null
  const err = s("error")
  const patch = {
    status: err ? "error" : "generada",
    last_error: err,
    ...(s("pdf_url") ? { proposal_pdf_url: s("pdf_url") } : {}),
    ...(s("slides_url") ? { proposal_slides_url: s("slides_url") } : {}),
    ...(price != null ? { price } : {}),
    ...(err ? {} : { proposal_generated_at: new Date().toISOString() }),
    updated_at: new Date().toISOString(),
  }
  const db = createAdminClient()
  const leadId = okSigned ? signed : s("lead_id")
  if (leadId) {
    // El precio y la etapa mandan desde el dashboard: si ya se envió mientras
    // Make trabajaba, el aviso solo liga los links.
    const { data: cur } = await db.from("quote_leads").select("status, price").eq("id", leadId).maybeSingle()
    if (!cur) return NextResponse.json({ ok: false, error: "No existe esa cotización" }, { status: 404 })
    const row: Record<string, unknown> = { ...patch }
    if (!["nuevo", "lista", "generando", "generada", "error"].includes(cur.status)) delete row.status
    if (cur.price != null) delete row.price
    const { error } = await db.from("quote_leads").update(row).eq("id", leadId)
    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, id: leadId })
  }
  const { data, error } = await db.from("quote_leads").insert({
    ...patch, source: "atajo", name: s("business_name") ?? "Propuesta del atajo", company: s("business_name"),
    proposal_type: type, raw: b,
  }).select("id").single()
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, id: data.id, created: true })
}
