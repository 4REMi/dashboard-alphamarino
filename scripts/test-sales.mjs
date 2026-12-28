// Pruebas de las reglas de ventas (lib/sales/core.ts y el reenvío de GHL en
// lib/quotes/core.ts). Sin dependencias: `pnpm test:sales`. Requiere Node 22.18+.
import test from "node:test"
import assert from "node:assert/strict"
import { DEAL_STAGES, phoneKey, samePerson, mergeFacts, needsApproval, stageFromGhl, todayBucket } from "../lib/sales/core.ts"
import { ghlResendPatch } from "../lib/quotes/core.ts"

test("el mismo teléfono en sus formatos da la misma llave", () => {
  for (const p of ["+524491234567", "+5214491234567", "449 123 4567", "+52 449 123 4567"]) assert.equal(phoneKey(p), "4491234567")
  assert.equal(phoneKey("12345"), null)
  assert.equal(phoneKey(null), null)
})

test("reconoce a la persona por datos, no por nombre", () => {
  assert.ok(samePerson({ phone: "+5214491234567" }, { phone: "4491234567" }))
  assert.ok(samePerson({ email: "A@x.com " }, { email: "a@x.com" }))
  assert.ok(!samePerson({ phone: "4491234567", email: "a@x.com" }, { phone: "4497654321", email: "a@x.com" }))
  assert.ok(!samePerson({}, {}))
})

test("cada etapa va y regresa de GHL", () => {
  for (const s of DEAL_STAGES) assert.equal(stageFromGhl(s.ghlStageId), s.key)
  assert.equal(stageFromGhl("otra"), null)
})

test("la IA llena lo vacío y no pisa lo de una persona", () => {
  const r = mergeFacts({ giro: "Joyería" }, { giro: "persona" }, { giro: "Moda", need: "Sitio web", budget: " " }, "ia")
  assert.deepEqual(r.patch, { need: "Sitio web" })
  assert.equal(r.sources.need, "ia")
  assert.deepEqual(r.conflicts, [{ field: "giro", current: "Joyería", incoming: "Moda" }])
})

test("lo dicho por el prospecto corrige a la IA; una persona siempre entra", () => {
  assert.deepEqual(mergeFacts({ budget: "10k" }, { budget: "ia" }, { budget: "30k" }, "prospecto").patch, { budget: "30k" })
  assert.deepEqual(mergeFacts({ budget: "10k" }, { budget: "prospecto" }, { budget: "30k" }, "persona").patch, { budget: "30k" })
  assert.equal(mergeFacts({ budget: "10k" }, {}, { budget: "30k" }, "ia").conflicts.length, 1)
})

test("etapa, precio y cierre piden visto bueno", () => {
  for (const f of ["stage", "value", "closed_at", "lost_reason"]) assert.ok(needsApproval(f))
  for (const f of ["need", "next_step", "follow_up_at"]) assert.ok(!needsApproval(f))
})

test("un reenvío de GHL no borra ni pisa lo editado", () => {
  const current = { name: "Ana", giro: "Joyería fina", problem: null, proposal_type: "web_ecommerce", form_answers: "viejas" }
  const incoming = { name: "Ana L.", giro: null, problem: "Vender en línea", proposal_type: "web_informativo", form_answers: "nuevas", site_type: null }
  assert.deepEqual(ghlResendPatch(current, incoming), { problem: "Vender en línea", form_answers: "nuevas" })
})

test("Hoy: cada venta cae en el grupo que toca", () => {
  const now = Date.parse("2026-12-28T18:00:00Z"), today = "2026-12-28", at = (d) => new Date(now - d * 86400000).toISOString()
  const b = (d, touch = null) => todayBucket({ stage_changed_at: at(1), updated_at: at(5), ...d }, touch, today, now)
  assert.equal(b({ stage: "respondio" }, { from: "ellos", at: at(1) }), "contestar")
  assert.equal(b({ stage: "enviada", follow_up_at: "2026-12-30", updated_at: at(0) }, { from: "ellos", at: at(1) }), null, "ya se agendó")
  assert.equal(b({ stage: "enviada", follow_up_at: "2026-12-30", updated_at: at(3) }, { from: "ellos", at: at(1) }), "contestar", "escribió después")
  assert.equal(b({ stage: "enviada", follow_up_at: today }), "hoy")
  assert.equal(b({ stage: "nuevo" }), "contactar"); assert.equal(b({ stage: "por_cotizar" }), "cotizar"); assert.equal(b({ stage: "diferida" }), null)
  assert.equal(b({ stage: "enviada" }, { from: "nosotros", at: at(4) }), "seguimiento"); assert.equal(b({ stage: "enviada" }, { from: "nosotros", at: at(1) }), null)
  assert.equal(b({ stage: "ganada" }), "cobrar"); assert.equal(b({ stage: "ganada", project_id: "p" }), null); assert.equal(b({ stage: "perdida" }), null)
})
