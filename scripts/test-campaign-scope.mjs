// Pruebas de campañas automáticas y cuadre (lib/meta/campaign-scope.ts) y de
// la lectura paginada. `pnpm test:campaigns`. Requiere Node 22.18+.
import test from "node:test"
import assert from "node:assert/strict"
import { splitByExclusion, spendGap, sumSpend } from "../lib/meta/campaign-scope.ts"
import { fetchAllRows } from "../lib/supabase/fetch-all.ts"

const row = (id, spend) => ({ campaign_id: id, campaign_name: `C${id}`, spend })

test("sin exclusiones entra todo, también una campaña nueva", () => {
  const r = splitByExclusion([row("1", "10"), row("nueva", "5.50")], [])
  assert.equal(sumSpend(r.included), 15.5)
  assert.deepEqual(r.excluded, [])
})

test("lo excluido sale del gasto pero conserva su monto", () => {
  const r = splitByExclusion([row("1", "10"), row("2", "0.1"), row("2", "0.2")], ["2", "sin-actividad"])
  assert.equal(sumSpend(r.included), 10)
  assert.deepEqual(r.excluded, [{ id: "2", name: "C2", spend: 0.3 }])
})

test("el cuadre avisa solo cuando falta gasto de verdad", () => {
  const ex = [{ id: "2", name: "C2", spend: 100 }]
  assert.equal(spendGap({ accountSpend: 1100, recordedSpend: 1000, excluded: ex }), null)
  assert.equal(spendGap({ accountSpend: 1104, recordedSpend: 1000, excluded: ex }), null)
  assert.equal(spendGap({ accountSpend: 1500, recordedSpend: 1000, excluded: ex }), 400)
  assert.equal(spendGap({ accountSpend: null, recordedSpend: 1000, excluded: [] }), null)
})

test("lee más de 1,000 filas y no esconde errores", async () => {
  const all = Array.from({ length: 2500 }, (_, i) => i)
  const r = await fetchAllRows(async (from, to) => ({ data: all.slice(from, to + 1), error: null }))
  assert.equal(r.data.length, 2500)
  const bad = await fetchAllRows(async (from) => from ? { data: null, error: { message: "x" } } : { data: all.slice(0, 1000), error: null })
  assert.equal(bad.data, null)
  assert.equal(bad.error.message, "x")
})
