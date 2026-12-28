// Prueba el espejo de ventas (lib/sales/sync.ts) contra una base y un GHL
// simulados en memoria: no usa red ni credenciales. `pnpm test:sales`.
import { registerHooks } from "node:module"
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"

const root = new URL("../", import.meta.url)
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/lib/notifications/notify") return { url: "data:text/javascript,export const notify = async (id, key, data) => { globalThis.alerts.push(data.text) }", shortCircuit: true }
    return next(spec.startsWith("@/") ? new URL(`${spec.slice(2)}.ts`, root).href : spec, ctx)
  },
})
process.env.GHL_PRIVATE_TOKEN = "prueba"
const { syncSales, onQuoteChanged } = await import("../lib/sales/sync.ts")
const { DEAL_STAGES } = await import("../lib/sales/core.ts")
const col = (k) => DEAL_STAGES.find((s) => s.key === k).ghlStageId
const OLD = "2026-01-01T00:00:00Z", LATER = "2099-01-01T00:00:00Z"

// Lo mínimo de supabase-js que usa sync.ts.
let tables, n
const db = {
  from(name) {
    const rows = (tables[name] ??= [])
    let op = "select", payload, one = false, max = Infinity
    const filters = []
    const run = () => {
      const hit = () => rows.filter((r) => filters.every((f) => f(r)))
      let data
      if (op === "insert") {
        data = [payload].flat().map((p) => ({ id: `${name}-${++n}`, created_at: OLD, ...(name === "sales_deals" ? { company: null, phone: null, email: null, value: null, ghl_contact_id: null, ghl_opportunity_id: null, stage_changed_at: new Date().toISOString() } : {}), ...(name === "quote_leads" ? { deal_id: null } : {}), ...p }))
        rows.push(...data)
      } else { data = hit(); if (op === "update") data.forEach((r) => Object.assign(r, payload)) }
      data = data.slice(0, max).map((r) => ({ ...r }))
      return { data: one ? data[0] : data, error: one && !data[0] ? { message: "sin fila" } : null }
    }
    const q = {
      select: () => q, insert: (p) => (op = "insert", payload = p, q), update: (p) => (op = "update", payload = p, q),
      eq: (k, v) => (filters.push((r) => r[k] === v), q), is: (k, v) => (filters.push((r) => (r[k] ?? null) === v), q), in: (k, v) => (filters.push((r) => v.includes(r[k])), q),
      limit: (m) => (max = m, q), single: () => (one = true, q), then: (ok, no) => Promise.resolve().then(run).then(ok, no),
    }
    return q
  },
}

let ghl, noDuplicates
globalThis.fetch = async (url, { method, body }) => {
  const u = new URL(url), b = body && JSON.parse(body), json = (d, status = 200) => new Response(JSON.stringify(d), { status })
  if (method !== "GET") ghl.writes.push([method, u.pathname, b])
  if (u.pathname === "/opportunities/search") return json({ opportunities: ghl.opps.filter((o) => !u.searchParams.get("contactId") || o.contactId === u.searchParams.get("contactId")) })
  if (u.pathname === "/contacts/") return json({ contacts: ghl.contacts.filter((c) => c.phone === u.searchParams.get("query") || c.email === u.searchParams.get("query")) })
  if (u.pathname === "/contacts/upsert") { const c = { id: `c-${++n}`, ...b }; ghl.contacts.push(c); return json({ new: true, contact: c }, 201) }
  if (method === "POST" && u.pathname === "/opportunities/") {
    const dup = noDuplicates && ghl.opps.find((o) => o.contactId === b.contactId)
    if (dup) return json({ message: "duplicada", code: "OPPORTUNITY_NO_DUPLICATE", meta: { existingId: dup.id } }, 400)
    const o = { id: `o-${++n}`, lastStageChangeAt: new Date().toISOString(), ...b }; ghl.opps.push(o); return json({ opportunity: o }, 201)
  }
  if (method === "PUT") { const o = ghl.opps.find((x) => u.pathname.endsWith(`/${x.id}`)); Object.assign(o, b, b.pipelineStageId ? { lastStageChangeAt: new Date().toISOString() } : {}); return json({ opportunity: o }) }
  return json({ message: "ruta desconocida" }, 404)
}

const opp = (id, stage, extra = {}) => ({ id, name: id, status: "open", pipelineStageId: col(stage), contactId: `c-${id}`, monetaryValue: 0, lastStageChangeAt: OLD, lastStatusChangeAt: OLD, contact: { name: id, phone: null, email: null }, ...extra })
const deal = (id, stage, extra = {}) => ({ id, name: id, company: null, phone: null, email: null, value: null, stage, stage_changed_at: "2026-06-01T00:00:00Z", ghl_contact_id: null, ghl_opportunity_id: null, ...extra })
const quote = (id, status, extra = {}) => ({ id, name: id, company: null, phone: null, email: null, price: null, source: "manual", status, deal_id: null, ghl_contact_id: null, ghl_opportunity_id: null, ...extra })

beforeEach(() => {
  n = 0; noDuplicates = false; globalThis.alerts = []
  ghl = { opps: [], contacts: [], writes: [] }
  tables = { sales_deals: [], quote_leads: [], profiles: [{ id: "admin", role: "admin" }], sales_events: [{ id: "e0", via: "carga" }] }
})
const sync = async () => { const r = await syncSales(db); assert.deepEqual(r.errores, []); return r }

test("sin la carga inicial no toca nada", async () => {
  tables.sales_events = []; ghl.opps = [opp("a", "nuevo")]; tables.quote_leads = [quote("q", "nuevo", { phone: "4491234567" })]
  assert.equal((await syncSales(db)).activo, false)
  assert.equal(tables.sales_deals.length, 0); assert.equal(ghl.writes.length, 0)
})

test("importa lo nuevo de GHL una sola vez y se salta lo perdido o abandonado", async () => {
  ghl.opps = [opp("a", "respondio"), opp("b", "perdida"), opp("c", "nuevo", { status: "abandoned", lastStatusChangeAt: LATER })]
  await sync(); await sync()
  assert.deepEqual(tables.sales_deals.map((d) => [d.name, d.stage]), [["a", "respondio"]])
  assert.equal(ghl.writes.length, 0)
})

test("alguien mueve en GHL: la ficha y su cotización lo siguen", async () => {
  ghl.opps = [opp("a", "enviada", { lastStageChangeAt: LATER })]
  tables.sales_deals = [deal("d", "por_cotizar", { ghl_opportunity_id: "a" })]
  tables.quote_leads = [quote("q", "generada", { deal_id: "d" })]
  assert.equal((await sync()).desdeGhl, 1)
  assert.equal(tables.sales_deals[0].stage, "enviada"); assert.equal(tables.quote_leads[0].status, "enviada")
  assert.equal(ghl.writes.length, 0); assert.equal(alerts.length, 0)
})

test("si el dashboard se movió después, se corrige GHL y queda estable", async () => {
  ghl.opps = [opp("a", "respondio")]; tables.sales_deals = [deal("d", "diferida", { ghl_opportunity_id: "a", value: 100 })]
  await sync()
  assert.equal(ghl.opps[0].pipelineStageId, col("diferida")); assert.equal(ghl.opps[0].monetaryValue, 100)
  const before = ghl.writes.length; await sync(); assert.equal(ghl.writes.length, before)
})

test("el precio manda desde el dashboard y avisa", async () => {
  ghl.opps = [opp("a", "enviada", { monetaryValue: 15900 })]; tables.sales_deals = [deal("d", "enviada", { ghl_opportunity_id: "a", value: 18799 })]
  await sync()
  assert.equal(ghl.opps[0].monetaryValue, 18799); assert.equal(alerts.length, 1)
})

test("ganada en GHL con varias cotizaciones pide confirmar y no elige", async () => {
  ghl.opps = [opp("a", "enviada", { status: "won", lastStatusChangeAt: LATER })]
  tables.sales_deals = [deal("d", "enviada", { ghl_opportunity_id: "a" })]
  tables.quote_leads = [quote("q1", "enviada", { deal_id: "d" }), quote("q2", "enviada", { deal_id: "d" })]
  await sync()
  assert.equal(tables.sales_deals[0].stage, "ganada"); assert.deepEqual(tables.quote_leads.map((q) => q.status), ["enviada", "enviada"]); assert.equal(alerts.length, 1)
})

test("cotización nueva: encuentra el contacto +521 y no lo duplica", async () => {
  ghl.contacts = [{ id: "c1", phone: "+5214490000001" }]; tables.quote_leads = [quote("q", "generada", { phone: "+524490000001", price: 24499 })]
  await sync(); await sync()
  assert.equal(ghl.contacts.length, 1); assert.equal(ghl.opps.length, 1); assert.equal(tables.sales_deals.length, 1)
  assert.deepEqual([ghl.opps[0].contactId, ghl.opps[0].monetaryValue, ghl.opps[0].pipelineStageId], ["c1", 24499, col("por_cotizar")])
})

test("cotización de alguien que ya estaba en GHL se liga a esa venta", async () => {
  ghl.opps = [opp("a", "respondio", { contact: { name: "Ana", phone: "+5214491234567" } })]; await sync()
  tables.quote_leads = [quote("q", "nuevo", { phone: "4491234567", price: 27000 })]; await sync()
  assert.equal(tables.sales_deals.length, 1); assert.equal(tables.quote_leads[0].deal_id, tables.sales_deals[0].id)
  assert.equal(ghl.opps[0].pipelineStageId, col("por_cotizar")); assert.equal(ghl.opps[0].monetaryValue, 27000)
})

test("sin teléfono ni correo se queda en el dashboard", async () => {
  tables.quote_leads = [quote("q", "nuevo")]
  assert.equal((await sync()).sinContacto, 1); assert.equal(ghl.writes.length, 0)
})

test("si GHL no permite otra oportunidad, no pisa la que es de otra venta", async () => {
  noDuplicates = true; ghl.opps = [opp("a", "enviada", { contactId: "c1" })]
  tables.sales_deals = [deal("d1", "enviada", { ghl_opportunity_id: "a" }), deal("d2", "por_cotizar", { ghl_contact_id: "c1" })]
  const r = await syncSales(db)
  assert.equal(r.errores.length, 1); assert.equal(ghl.opps[0].pipelineStageId, col("enviada"))
})

test("mover una cotización en el hub llega a GHL; perder una de dos no cierra la venta", async () => {
  ghl.opps = [opp("a", "por_cotizar")]; tables.sales_deals = [deal("d", "por_cotizar", { ghl_opportunity_id: "a" })]
  tables.quote_leads = [quote("q1", "enviada", { deal_id: "d", price: 27499 }), quote("q2", "enviada", { deal_id: "d", price: 37499 })]
  await onQuoteChanged(db, "q1", true)
  assert.equal(ghl.opps[0].pipelineStageId, col("enviada")); assert.equal(ghl.opps[0].monetaryValue, 37499)
  tables.quote_leads[1].status = "perdida"; await onQuoteChanged(db, "q2", true)
  assert.equal(tables.sales_deals[0].stage, "enviada"); assert.equal(ghl.opps[0].monetaryValue, 27499)
  tables.quote_leads[0].status = "ganada"; await onQuoteChanged(db, "q1", true)
  assert.equal(ghl.opps[0].status, "won"); assert.equal(ghl.opps[0].pipelineStageId, col("ganada"))
})
