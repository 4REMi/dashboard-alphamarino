// Prueba el espejo de ventas (lib/sales/sync.ts) contra una base y un GHL
// simulados en memoria: no usa red ni credenciales. `pnpm test:sales`.
import { registerHooks } from "node:module"
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"

const root = new URL("../", import.meta.url)
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/lib/notifications/notify") return { url: "data:text/javascript,export const notify = async (id, key, data) => { globalThis.alerts.push(data.text) }", shortCircuit: true }
    if (spec === "@/lib/actions/projects") return { url: "data:text/javascript,export const createProject = async (fd) => globalThis.newProject(fd)", shortCircuit: true }
    if (spec === "@/lib/actions/finances") return { url: "data:text/javascript,export const getExchangeRate = async () => 20", shortCircuit: true }
    if (spec === "@/lib/supabase/admin") return { url: "data:text/javascript,export const createAdminClient = () => globalThis.fakeDb", shortCircuit: true }
    if (spec === "@/lib/ad-lab/extension") return { url: "data:text/javascript,export class ExtensionError extends Error {}", shortCircuit: true }
    if (spec === "@/lib/inbox/agent-groups") return { url: "data:text/javascript,export const ensureTranscripts = async () => {}; export const groupMessages = async () => []", shortCircuit: true }
    return next(spec.startsWith("@/") ? new URL(`${spec.slice(2)}.ts`, root).href : spec, ctx)
  },
})
process.env.GHL_PRIVATE_TOKEN = "prueba"
const { syncSales, onQuoteChanged } = await import("../lib/sales/sync.ts")
const { addQuote, changeDeal, enrichDeal, openDeal, mergeDeals, separateQuote, undoEvent } = await import("../lib/sales/deals.ts")
const { addPayment, loseDeal, registerDeposit, winDeal } = await import("../lib/sales/close.ts")
const { DEAL_STAGES } = await import("../lib/sales/core.ts")
const { approveSale, editSale, ensureSale, saleDecision, saveSaleFacts } = await import("../lib/inbox/prospect.ts")
const { chatPhone, mayBeSame, saleByName } = await import("../lib/inbox/names.ts")
const { todayText } = await import("../lib/sales/today.ts")
const { registerAgentSalesTools } = await import("../lib/mcp/agent-sales-tools.ts")
const col = (k) => DEAL_STAGES.find((s) => s.key === k).ghlStageId
const OLD = "2026-01-01T00:00:00Z", LATER = "2099-01-01T00:00:00Z"

// Lo mínimo de supabase-js que usa sync.ts.
let tables, n
const db = {
  from(name) {
    const rows = (tables[name] ??= [])
    let op = "select", payload, one = false, maybe = false, max = Infinity
    const filters = []
    const run = () => {
      const hit = () => rows.filter((r) => filters.every((f) => f(r)))
      let data
      if (op === "insert") {
        data = [payload].flat().map((p) => ({ id: `${name}-${++n}`, created_at: OLD, ...(name === "sales_deals" ? { company: null, phone: null, email: null, value: null, ghl_contact_id: null, ghl_opportunity_id: null, stage_changed_at: new Date().toISOString() } : {}), ...(name === "quote_leads" ? { deal_id: null } : {}), ...p }))
        rows.push(...data)
      } else { data = hit(); if (op === "update") data.forEach((r) => Object.assign(r, payload)); if (op === "delete") tables[name] = rows.filter((r) => !data.includes(r)) }
      data = data.slice(0, max).map((r) => ({ ...r }))
      return { data: one ? data[0] ?? null : data, error: one && !maybe && !data[0] ? { message: "sin fila" } : null }
    }
    const q = {
      select: () => q, insert: (p) => (op = "insert", payload = p, q), update: (p) => (op = "update", payload = p, q), delete: () => (op = "delete", q),
      eq: (k, v) => (filters.push((r) => r[k] === v), q), is: (k, v) => (filters.push((r) => (r[k] ?? null) === v), q), in: (k, v) => (filters.push((r) => v.includes(r[k])), q),
      not: (k) => (filters.push((r) => r[k] != null), q), order: () => q, maybeSingle: () => (one = maybe = true, q), limit: (m) => (max = m, q), single: () => (one = true, q), then: (ok, no) => Promise.resolve().then(run).then(ok, no),
    }
    return q
  },
}

globalThis.fakeDb = db

let ghl, noDuplicates
globalThis.fetch = async (url, { method, body }) => {
  const u = new URL(url), b = body && JSON.parse(body), json = (d, status = 200) => new Response(JSON.stringify(d), { status })
  if (method !== "GET") ghl.writes.push([method, u.pathname, b])
  if (u.pathname === "/opportunities/search") return json({ opportunities: ghl.opps.filter((o) => !u.searchParams.get("contactId") || o.contactId === u.searchParams.get("contactId")) })
  if (u.pathname === "/contacts/") return json({ contacts: ghl.contacts.filter((c) => c.phone === u.searchParams.get("query") || c.email === u.searchParams.get("query") || c.contactName === u.searchParams.get("query")) })
  if (u.pathname.endsWith("/notes")) { if (method === "POST") { ghl.notes.push({ id: `n-${++n}`, ...b }); return json({ note: ghl.notes.at(-1) }, 201) } return json({ notes: ghl.notes }) }
  if (u.pathname.includes("/notes/")) { Object.assign(ghl.notes.find((x) => u.pathname.endsWith(x.id)), b); return json({}) }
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
  ghl = { opps: [], contacts: [], writes: [], notes: [] }
  globalThis.newProject = async (fd) => { const p = { id: `p-${++n}`, name: fd.get('name'), form: Object.fromEntries(fd) }; (tables.projects ??= []).push(p); return p }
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

// ── Pantalla Ventas y cierre ──────────────────────────────────────
const ME = { actor: "persona", via: "dashboard", profile_id: "admin" }, AI = { actor: "ia", via: "extension" }

test("arrastrar una venta mueve GHL y su cotización; el próximo paso va en una sola nota", async () => {
  ghl.opps = [opp("a", "por_cotizar")]; tables.sales_deals = [deal("d", "por_cotizar", { ghl_opportunity_id: "a", ghl_contact_id: "c-a" })]; tables.quote_leads = [quote("q", "generada", { deal_id: "d" })]
  await changeDeal(db, "d", { stage: "enviada" }, ME)
  assert.equal(ghl.opps[0].pipelineStageId, col("enviada")); assert.equal(tables.quote_leads[0].status, "enviada")
  await changeDeal(db, "d", { next_step: "Llamar" }, ME); await changeDeal(db, "d", { follow_up_at: "2026-12-30" }, ME)
  assert.deepEqual(ghl.notes.map((x) => x.body), ["Próximo paso (dashboard): Llamar · 2026-12-30"])
})

test("la IA llena lo vacío, no pisa a una persona y se puede deshacer", async () => {
  tables.sales_deals = [deal("d", "respondio", { need: "web", field_sources: { need: "persona" } })]; tables.quote_leads = [quote("q", "nuevo", { deal_id: "d" })]
  const r = await enrichDeal(db, "d", { need: "tienda", giro: "Comida", next_step: "Mandar ejemplos" }, "ia", AI)
  assert.deepEqual([r.deal.need, r.deal.giro, r.deal.next_step, r.conflicts.length], ["web", "Comida", "Mandar ejemplos", 1])
  assert.equal(tables.quote_leads[0].giro, "Comida")
  const e = tables.sales_events.find((x) => x.field === "giro")
  assert.equal((await undoEvent(db, e.id, ME)).deal.giro, null)
  await assert.rejects(undoEvent(db, e.id, ME))
})

test("no abre dos ventas de la misma persona", async () => {
  tables.sales_deals = [deal("d", "respondio", { phone: "+5214491234567" })]
  assert.equal((await openDeal(db, { name: "Ana", phone: "449 123 4567" }, ME)).existed, true)
  assert.equal((await openDeal(db, { name: "Otra" }, ME)).existed, false); assert.equal(tables.sales_deals.length, 2)
})

test("separar una cotización le hace su propia venta y corrige el monto", async () => {
  tables.sales_deals = [deal("d", "por_cotizar", { value: 500 })]; tables.quote_leads = [quote("q1", "nuevo", { deal_id: "d", price: 100 }), quote("q2", "enviada", { deal_id: "d", price: 500, company: "Otro" })]
  const nuevo = await separateQuote(db, "q2", ME)
  assert.deepEqual([nuevo.company, nuevo.stage, nuevo.value], ["Otro", "enviada", 500]); assert.equal(tables.sales_deals[0].value, 100)
  await assert.rejects(separateQuote(db, "q1", ME))
})

test("una segunda cotización no repite la oportunidad de GHL", async () => {
  tables.sales_deals = [deal("d", "respondio", { ghl_opportunity_id: "a" })]; ghl.opps = [opp("a", "respondio")]
  await addQuote(db, "d", ME); await addQuote(db, "d", ME)
  assert.deepEqual(tables.quote_leads.map((q) => q.ghl_opportunity_id), ["a", null]); assert.equal(tables.sales_deals[0].stage, "por_cotizar")
})

test("cierre: ganada → anticipo crea cliente, proyecto y un solo cobro", async () => {
  ghl.opps = [opp("a", "enviada")]
  tables.sales_deals = [deal("d", "enviada", { company: "Tacos", phone: "4491234567", ghl_opportunity_id: "a" })]
  tables.quote_leads = [quote("q", "enviada", { deal_id: "d", price: 27000, proposal_type: "web_informativo" })]
  await assert.rejects(registerDeposit(db, "d", { amount: 1000, currency: "MXN" }, "admin", ME), /ganada/)
  tables.whatsapp_chats = [{ id: "w1", jid: "1", deal_id: "d", kind: "prospecto" }, { id: "w2", jid: "2", deal_id: "d", kind: "equipo" }, { id: "w3", jid: "3", deal_id: "x", kind: "prospecto" }]
  await winDeal(db, "d", { quoteId: "q", value: 25000 }, ME)
  assert.deepEqual([tables.quote_leads[0].status, tables.quote_leads[0].price, ghl.opps[0].status, ghl.opps[0].monetaryValue], ["ganada", 25000, "won", 25000])
  const r = await registerDeposit(db, "d", { amount: 12500, currency: "MXN", date: "2026-12-28" }, "admin", ME)
  assert.deepEqual(r.created, { customer: true, project: true })
  assert.deepEqual(tables.whatsapp_chats.map((c) => [c.kind, c.project_id ?? null]), [["cliente", r.deal.project_id], ["equipo", null], ["prospecto", null]])
  assert.equal(tables.projects[0].form.project_value, "1250"); assert.match(tables.projects[0].form.custom_deliverables_json, /Informativo/)
  assert.deepEqual(tables.income.map((i) => [i.project_id, i.amount, i.original_amount]), [[r.deal.project_id, 625, 12500]])
  await assert.rejects(registerDeposit(db, "d", { amount: 12500, currency: "MXN", date: "2026-12-28" }, "admin", ME), /ya está registrado/)
  assert.deepEqual([tables.customers.length, tables.projects.length, tables.income.length], [1, 1, 1])
  await addPayment(db, r.deal, { amount: 12500, currency: "MXN", date: "2027-01-10" }); assert.equal(tables.income.length, 2)
})

test("cierre: reconoce al cliente que ya existía", async () => {
  tables.customers = [{ id: "c", name: "Tacos SA", phone: "+52 449 123 4567", email: null }]; tables.sales_deals = [deal("d", "ganada", { phone: "4491234567" })]
  const r = await registerDeposit(db, "d", { amount: 10, currency: "USD", scope: { offerIds: ["o"], customs: [] } }, "admin", ME)
  assert.equal(r.created.customer, false); assert.equal(r.deal.customer_id, "c")
})

test("perdida pide motivo y limpia el pendiente", async () => {
  tables.sales_deals = [deal("d", "enviada", { next_step: "Llamar" })]; tables.quote_leads = [quote("q", "enviada", { deal_id: "d" })]
  await assert.rejects(loseDeal(db, "d", " ", ME)); await loseDeal(db, "d", "Precio", ME)
  assert.deepEqual([tables.sales_deals[0].stage, tables.sales_deals[0].lost_reason, tables.sales_deals[0].next_step, tables.quote_leads[0].status], ["perdida", "Precio", null, "perdida"])
})

// ── Extensión: chats de prospecto ─────────────────────────────────
const wa = (extra = {}) => { const c = { id: "w", jid: "5214491234567@c.us", name: "Ana Ruiz", kind: "prospecto", prospect: {}, stage: null, nextStep: null, followUpAt: null, quoteLeadId: null, dealId: null, sale: null, ...extra }; tables.whatsapp_chats = [{ id: c.id, jid: c.jid, deal_id: c.dealId, kind: c.kind }]; return c }
const none = { nombre: null, negocio: null, empresa: null, giro: null, necesidad: null, presupuesto: null, telefono: null, correo: null, precio: null, motivo: null, etapa: null, siguientePaso: null, fechaSeguimiento: null }
const EXT = { actor: "persona", via: "extension", profile_id: "admin" }

test("un clic en Prospecto: abre la venta o se liga a la de ese teléfono", async () => {
  const a = await ensureSale(wa(), EXT, { facts: { company: "Tacos" }, talk: "in" })
  assert.equal(a.existed, false)
  assert.deepEqual([tables.sales_deals[0].stage, tables.sales_deals[0].company, tables.sales_deals[0].phone, tables.whatsapp_chats[0].deal_id], ["respondio", "Tacos", "+5214491234567", a.dealId])
  const b = await ensureSale(wa({ id: "w9", name: "Otro nombre" }), EXT)
  assert.deepEqual([b.existed, b.dealId, tables.sales_deals.length], [true, a.dealId, 1])
})

test("por nombre solo se liga con una coincidencia clara", () => {
  const sales = [{ id: 1, name: "Ana Ruiz", company: "Tacos Norte" }, { id: 2, name: "Ana López", company: null }]
  assert.equal(saleByName("Tacos Norte x Alpha Marino", sales)?.id, 1)
  assert.equal(saleByName("Ana Ruiz", sales)?.id, 1)
  assert.equal(saleByName("Ana", sales), null)
  assert.equal(saleByName("Ana Ruiz", [sales[0], { ...sales[0], id: 3 }]), null)
  assert.equal(chatPhone("123@lid", "+52 449 123 4567"), "+524491234567"); assert.equal(chatPhone("123@lid", "Ana 2"), null); assert.equal(chatPhone("1@g.us", "4491234567"), null)
})

test("la IA guarda datos y próximo paso, se deshacen, y etapa y precio esperan", async () => {
  tables.sales_deals = [deal("d", "respondio", { giro: "Joyería", field_sources: { giro: "persona" } })]
  const v = { ...none, empresa: "Tacos", giro: "Moda", siguientePaso: "Mandar ejemplos", etapa: "considerando", precio: 27000 }
  const saved = await saveSaleFacts("d", v, { actor: "ia", via: "extension" })
  assert.match(saved.label, /No cambié giro/)
  assert.deepEqual([tables.sales_deals[0].company, tables.sales_deals[0].giro, tables.sales_deals[0].stage, tables.sales_deals[0].value], ["Tacos", "Joyería", "respondio", null])
  const wait = await saleDecision("d", v); assert.deepEqual([wait.etapa, wait.precio, wait.empresa], ["considerando", 27000, null])
  assert.equal(await saleDecision("d", { ...none, empresa: "X" }), null)
  assert.equal(saved.undo.length, 2); for (const e of saved.undo) await undoEvent(db, e, EXT)
  assert.deepEqual([tables.sales_deals[0].company, tables.sales_deals[0].next_step], [null, null])
})

test("aprobar desde el chat: precio y cierre solo admin; perdida pide motivo", async () => {
  tables.profiles.push({ id: "sub", role: "subadmin" }); tables.sales_deals = [deal("d", "enviada")]
  const chat = wa({ dealId: "d" }), step = (ventas) => ({ tipo: "prospecto", ventas: { ...none, ...ventas } })
  await assert.rejects(approveSale(chat, step({ precio: 100 }), null, "sub", "extension"), /admin/)
  await assert.rejects(approveSale(chat, step({ etapa: "perdida" }), null, "admin", "extension"), /motivo/)
  await approveSale(chat, step({ etapa: "considerando" }), null, "sub", "extension"); assert.equal(tables.sales_deals[0].stage, "considerando")
  await approveSale(chat, step({ etapa: "ganada", precio: 5000 }), null, "admin", "extension")
  assert.deepEqual([tables.sales_deals[0].stage, tables.sales_deals[0].value], ["ganada", 5000])
})

test("separar un chat le hace su propia venta; el teléfono lo une a la que ya existía", async () => {
  tables.sales_deals = [deal("d", "respondio"), deal("z", "enviada", { phone: "4497654321", company: "Zeta" })]
  await editSale(wa({ dealId: "d", jid: "1@lid" }), "admin", { separate: true })
  const mine = tables.whatsapp_chats[0].deal_id; assert.ok(mine !== "d" && tables.sales_deals.length === 3)
  await editSale(wa({ dealId: mine, jid: "1@lid" }), "admin", { phone: "449 765 4321" })
  assert.equal(tables.whatsapp_chats[0].deal_id, "z"); assert.deepEqual(tables.sales_deals.map((d) => d.id), ["d", "z"])
})

// ── Una persona, una venta ────────────────────────────────────────
test("chat sin teléfono y luego cotización con teléfono = una sola venta", async () => {
  await ensureSale(wa({ jid: "1@lid", name: "Ana Ruiz" }), EXT, { talk: "in" })
  ghl.contacts = [{ id: "c1", phone: "+5214490000003" }]
  tables.quote_leads = [quote("q", "nuevo", { name: "Ana Ruiz", company: "Bodegas Norte", phone: "+524490000003", price: 27499 })]
  await sync(); await sync()
  assert.equal(tables.sales_deals.length, 1)
  const [d] = tables.sales_deals
  assert.deepEqual([d.company, d.phone, d.stage, d.value, d.ghl_contact_id, tables.quote_leads[0].deal_id], ["Bodegas Norte", "+524490000003", "por_cotizar", 27499, "c1", d.id])
  assert.deepEqual([ghl.opps.length, ghl.contacts.length], [1, 1])
})

test("chat sin teléfono: lo toma del contacto de GHL que se llama igual, y reconoce su venta", async () => {
  ghl.contacts = [{ id: "c1", phone: "+5214490000004", contactName: "Playeras Del Norte" }]
  tables.sales_deals = [deal("d", "respondio", { name: "+52 1 449 000 0004", phone: "+5214490000004" })]
  const r = await ensureSale(wa({ jid: "1@lid", name: "Playeras Del Norte" }), EXT)
  assert.deepEqual([r.existed, r.dealId, tables.sales_deals.length], [true, "d", 1])
  ghl.contacts = [{ id: "a", phone: "4490000001", contactName: "Ana Ruiz" }, { id: "b", phone: "4490000002", contactName: "Ana Ruiz" }]
  await ensureSale(wa({ jid: "2@lid", name: "Ana Ruiz" }), EXT)
  assert.equal(tables.sales_deals[1].phone ?? null, null)
})

test("por nombre no se liga si la venta ya tiene teléfono o hay dos iguales", async () => {
  tables.sales_deals = [deal("d", "respondio", { name: "Ana Ruiz", phone: "4490000001" })]
  tables.quote_leads = [quote("q", "nuevo", { name: "Ana Ruiz", phone: "4490000002" })]
  await sync(); assert.equal(tables.sales_deals.length, 2)
})

test("la oportunidad de GHL se liga a la ficha que solo tenía el nombre", async () => {
  tables.sales_deals = [deal("d", "respondio", { name: "Ana Ruiz" })]
  ghl.opps = [opp("a", "respondio", { contact: { name: "ana ruíz", phone: "+5214490000001", email: null } })]
  await sync()
  assert.equal(tables.sales_deals.length, 1); assert.deepEqual([tables.sales_deals[0].ghl_opportunity_id, tables.sales_deals[0].phone], ["a", "+5214490000001"])
})

test("sugiere repetidas, menos las separadas a propósito", () => {
  const s = (id, name, extra = {}) => ({ id, name, company: null, ...extra })
  assert.ok(mayBeSame(s(1, "Fer Ruiz"), s(2, "Fernanda Ruiz López"))); assert.ok(mayBeSame(s(1, "Ana Ruiz"), s(2, "Ana Ruiz", { phone: "4490000001" })))
  assert.ok(!mayBeSame(s(1, "Carlos Soto"), s(2, "Ana Ruiz"))); assert.ok(!mayBeSame(s(1, "Andrea"), s(2, "Mónica Andrea Soto")))
  assert.ok(!mayBeSame(s(1, "Ana Ruiz", { ghl_contact_id: "c" }), s(2, "Ana Ruiz", { ghl_contact_id: "c" })))
})

test("unir: queda la de la cotización, con todo lo de la otra y una sola oportunidad viva", async () => {
  ghl.opps = [opp("a", "enviada"), opp("b", "respondio")]
  tables.sales_deals = [
    deal("x", "considerando", { name: "Playeras Norte", phone: "4490000002", next_step: "Llamar", follow_up_at: "2027-01-05", ghl_opportunity_id: "b", ghl_contact_id: "c-b", giro: "Ropa", field_sources: { giro: "ia" } }),
    deal("z", "enviada", { name: "Luis Soto", phone: "4490000001", value: 27799, ghl_opportunity_id: "a", ghl_contact_id: "c-a" }),
  ]
  tables.quote_leads = [quote("q", "enviada", { deal_id: "z", price: 27799 })]; tables.whatsapp_chats = [{ id: "w", deal_id: "x" }]
  const r = await mergeDeals(db, "x", "z", ME)
  assert.deepEqual([r.deal.id, r.deal.stage, r.deal.value, r.deal.next_step, r.deal.giro, r.deal.field_sources.giro], ["z", "considerando", 27799, "Llamar", "Ropa", "ia"])
  assert.match(r.deal.notes, /4490000002/); assert.match(r.notice, /dos contactos/)
  assert.equal(tables.whatsapp_chats[0].deal_id, "z"); assert.deepEqual(ghl.opps.map((o) => o.status), ["open", "abandoned"])
  ghl.opps[1].lastStatusChangeAt = LATER; await sync(); assert.equal(tables.sales_deals.length, 1)
})

test("unir: la que no estaba en GHL recibe la oportunidad de la otra; las cerradas no se unen", async () => {
  ghl.opps = [opp("b", "respondio")]
  tables.sales_deals = [deal("x", "respondio", { ghl_opportunity_id: "b", ghl_contact_id: "c-b" }), deal("z", "por_cotizar"), deal("g", "ganada")]
  tables.quote_leads = [quote("q", "nuevo", { deal_id: "z" })]
  await mergeDeals(db, "x", "z", ME)
  assert.deepEqual(tables.sales_deals.map((d) => [d.id, d.ghl_opportunity_id]), [["z", "b"], ["g", null]]); assert.equal(ghl.opps[0].status, "open")
  await assert.rejects(mergeDeals(db, "z", "g", ME), /abiertas/)
})

// ── Arturo en el grupo interno ────────────────────────────────────
const tools = {}
registerAgentSalesTools({ registerTool: (name, _def, run) => { tools[name] = async (i) => (await run(i, { http: { authInfo: { extra: { profileId: "bot" } } } })).content[0].text } })
const bot = (role = "ventas", kind = "equipo") => { tables.agents = [{ id: "ag", name: "Arturo", role, enabled: true, profile_id: "bot" }]; tables.agent_chats = [{ agent_id: "ag", chat: { id: "g", jid: "g@g.us", name: "Ventas", project_id: null, kind } }] }
const save = (i) => tools.guardar_venta({ es_otra: false, ...i })

test("Arturo solo ve ventas con su rol y en grupos internos", async () => {
  tables.sales_deals = [deal("d", "nuevo", { value: 27000 })]
  for (const [role, kind] of [["pm", "equipo"], ["ventas", "cliente"], ["ventas", null]]) { bot(role, kind); await assert.rejects(tools.ventas_hoy({})); await assert.rejects(tools.buscar_venta({ buscar: "dd" })); await assert.rejects(save({ nombre: "Ana" })) }
  bot(); assert.match(await tools.ventas_hoy({}), /Primer contacto/); assert.doesNotMatch(await tools.ventas_hoy({}), /27/)
})

test("Arturo captura, pregunta si se parece a otra y no pisa a una persona", async () => {
  bot()
  assert.match(await save({ nombre: "Ana Ruiz", negocio: "Tacos", quien_recomendo: "Luis", proximo_paso: "Llamar", fecha: "2027-01-02" }), /Venta nueva/)
  const d = tables.sales_deals[0]
  assert.deepEqual([d.stage, d.company, d.origin, d.referred_by, d.next_step, d.follow_up_at], ["nuevo", "Tacos", "recomendacion", "Luis", "Llamar", "2027-01-02"])
  assert.ok(tables.sales_events.filter((e) => e.deal_id === d.id).every((e) => e.actor === "ia" && e.via === "arturo"))
  assert.match(await save({ nombre: "Ana Ruiz" }), /No guardé nada/); assert.equal(tables.sales_deals.length, 1)
  await changeDeal(db, d.id, { giro: "Comida" }, EXT)
  assert.match(await save({ venta_id: d.id, giro: "Moda" }), /giro dice «Comida»/); assert.equal(tables.sales_deals[0].giro, "Comida")
  assert.match(await tools.buscar_venta({ buscar: "tácos", cerradas: false }), /Ana Ruiz/)
})

test("el resumen de hoy corta listas largas y calla si no hay nada", () => {
  const data = (deals) => ({ deals, quotes: [], touches: {}, warning: null })
  assert.equal(todayText(data([]), "2026-12-28"), null)
  assert.match(todayText(data(["a", "b", "c"].map((id) => deal(id, "nuevo"))), "2026-12-28", 2), /\(3\)[\s\S]*y 1 más/)
})
