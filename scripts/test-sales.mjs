// Pruebas de las reglas de ventas (lib/sales/core.ts y el reenvío de GHL en
// lib/quotes/core.ts). Sin dependencias: `pnpm test:sales`. Requiere Node 22.18+.
import test from "node:test"
import assert from "node:assert/strict"
import { DEAL_STAGES, phoneKey, samePerson, mergeFacts, needsApproval, stageFromGhl } from "../lib/sales/core.ts"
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
