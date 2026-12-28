// Arturo bajo comando: resolver a quién va, confirmar una sola vez y ejecutar
// contra un WhatsApp simulado. Sin red ni credenciales. `pnpm test:arturo`.
import { registerHooks } from "node:module"
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"

const root = new URL("../", import.meta.url)
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/lib/supabase/admin") return { url: "data:text/javascript,export const createAdminClient = () => globalThis.fakeDb", shortCircuit: true }
    if (spec === "@/lib/inbox/agent-groups") return { url: "data:text/javascript,export const listAgentGroups = async () => globalThis.groups", shortCircuit: true }
    return next(spec.startsWith("@/") ? new URL(`${spec.slice(2)}.ts`, root).href : spec, ctx)
  },
})
const { buildOrder, confirmOrder, resolveTarget, saveOrder } = await import("../lib/inbox/arturo.ts")
const { directLink, isPrivateIp, mediaContent, partReport, runAction } = await import("../agent-runtime/src/commands.ts")

let tables, n
globalThis.fakeDb = {
  from(name) {
    const rows = (tables[name] ??= []), f = []
    let op = "select", payload, one = false, max = Infinity
    const run = () => {
      let hit = rows.filter((r) => f.every((x) => x(r)))
      if (op === "insert") { hit = [{ id: `id-${++n}`, created_at: new Date().toISOString(), result: null, error: null, ...payload }]; rows.push(...hit) }
      if (op === "update") hit.forEach((r) => Object.assign(r, payload))
      hit = hit.slice(0, max).map((r) => ({ ...r }))
      return { data: one ? hit[0] ?? null : hit, error: null }
    }
    const q = {
      select: () => q, insert: (p) => (op = "insert", payload = p, q), update: (p) => (op = "update", payload = p, q),
      eq: (k, v) => (f.push((r) => r[k] === v), q), gte: () => q, order: () => q, limit: (m) => (max = m, q),
      single: () => (one = true, q), maybeSingle: () => (one = true, q), then: (a, b) => Promise.resolve().then(run).then(a, b),
    }
    return q
  },
}
beforeEach(() => {
  n = 0
  globalThis.groups = [{ id: "g1", jid: "1@g.us", name: "Tacos Demo" }, { id: "g2", jid: "2@g.us", name: "Equipo interno" }]
  tables = {
    profiles: [{ full_name: "Ana Pérez", phone: "449 000 0001" }],
    customers: [{ name: "Luis Demo", company: "Gym Demo", phone: "+52 449 000 0002" }, { name: "Luis Otro", company: null, phone: "+524490000003" }, { name: "Sin Número", company: null, phone: null }],
    sales_deals: [{ name: "Ana Perez", company: null, phone: "5214490000001" }],
  }
})

test("a quién: teléfono, nombre sin acento y grupo", async () => {
  assert.equal((await resolveTarget("449 000 0009")).phone, "524490000009")
  assert.equal((await resolveTarget("+1 555 010 0000")).phone, "15550100000")
  assert.equal((await resolveTarget("ana perez")).phone?.slice(-10), "4490000001")
  assert.equal((await resolveTarget("equipo interno")).jid, "2@g.us")
})

test("a quién: si hay duda no elige", async () => {
  await assert.rejects(resolveTarget("Luis"), /varias personas/)
  await assert.rejects(resolveTarget("Sin Número"), /no tiene teléfono/)
  await assert.rejects(resolveTarget("Nadie"), /No encontré/)
  globalThis.groups.push({ id: "g3", jid: "3@g.us", name: "Gym Demo" })
  await assert.rejects(resolveTarget("Gym Demo"), /también un grupo/)
  await assert.rejects(resolveTarget("Ana Pérez", "grupo"), /No encontré el grupo/)
})

test("la orden enseña el texto exacto y no repite personas", async () => {
  const a = await buildOrder({ accion: "enviar", para: "Gym Demo", texto: "hola *ya* quedó" })
  assert.match(a.preview, /\+524490000002/); assert.match(a.preview, /---\nhola \*ya\* quedó\n---/)
  const g = await buildOrder({ accion: "crear_grupo", nombre: "Lanzamiento", personas: ["Ana Pérez", "4490000001", "Gym Demo"] })
  assert.equal(g.payload.people.length, 2)
  await assert.rejects(buildOrder({ accion: "enviar", para: "Gym Demo" }), /texto/)
  await assert.rejects(buildOrder({ accion: "enviar", para: "Gym Demo", archivo_url: "http://x.com/a.pdf" }), /https/)
})

test("solo se edita lo que mandó Arturo", async () => {
  tables.agent_wa_messages = [{ chat_id: "g1", wa_msg_id: "m1", direction: "in", body: "hola", sender_jid: "9@lid" }]
  await assert.rejects(buildOrder({ accion: "editar_mensaje", para: "Tacos Demo", mensaje_id: "m1", texto: "x" }), /mandó Arturo/)
  await assert.rejects(buildOrder({ accion: "reaccionar", para: "Equipo interno", mensaje_id: "m1", emoji: "👍" }), /No encontré ese mensaje/)
  assert.equal((await buildOrder({ accion: "reaccionar", para: "Tacos Demo", mensaje_id: "m1", emoji: "👍" })).payload.message.participant, "9@lid")
})

test("nada sale sin confirmar, cada quien confirma lo suyo y no se repite", async () => {
  const c = await saveOrder("admin-1", { accion: "enviar", para: "Gym Demo", texto: "hola" }, false)
  const row = tables.agent_wa_commands[0]
  assert.equal(row.status, "propuesto")
  await assert.rejects(confirmOrder("admin-2", c.id), /entre las tuyas/)
  await confirmOrder("admin-1", c.id)
  assert.equal(row.status, "pendiente")
  row.status = "hecho"
  assert.equal((await confirmOrder("admin-1", c.id)).status, "hecho")
  assert.equal(row.status, "hecho")
  const old = await saveOrder("admin-1", { accion: "enviar", para: "Gym Demo", texto: "hola" }, false)
  tables.agent_wa_commands[1].created_at = new Date(Date.now() - 31 * 60_000).toISOString()
  await assert.rejects(confirmOrder("admin-1", old.id), /caducó/)
})

const fakeSock = (over = {}) => {
  const calls = []
  return { calls, sock: {
    onWhatsApp: async (d) => [{ jid: `${d}@s.whatsapp.net`, exists: !d.endsWith("9") }],
    sendMessage: async (...a) => (calls.push(["send", ...a]), { key: { id: "nuevo", remoteJid: a[0], fromMe: true }, message: {} }),
    groupCreate: async (...a) => (calls.push(["crear", ...a]), { id: "77@g.us" }),
    groupMetadata: async () => ({ participants: [{ id: "a@lid", phoneNumber: "5214490000001@s.whatsapp.net" }] }),
    groupInviteCode: async () => "CODIGO",
    groupParticipantsUpdate: async (...a) => (calls.push(["part", ...a]), a[1].map((jid) => ({ status: "200", jid }))),
    ...over,
  } }
}

test("ejecutar: mensaje individual y respuesta citada en grupo", async () => {
  const { sock, calls } = fakeSock()
  await runAction(sock, "enviar", { to: { phone: "4490000001" }, text: "hola" })
  assert.deepEqual(calls[0].slice(1, 3), ["524490000001@s.whatsapp.net", { text: "hola" }])
  await runAction(sock, "enviar", { to: { jid: "1@g.us" }, text: "va", message: { id: "m1", fromMe: false, participant: "9@lid", text: "¿listo?" } })
  assert.equal(calls[1][3].quoted.key.participant, "9@lid")
  await assert.rejects(runAction(sock, "enviar", { to: { phone: "4490000009" }, text: "x" }), /no tiene WhatsApp/)
})

test("crear grupo: un número malo no deja un grupo a medias; quien no entra se avisa", async () => {
  const a = fakeSock()
  await assert.rejects(runAction(a.sock, "crear_grupo", { name: "G", people: ["524490000001", "524490000009"] }), /no tiene WhatsApp/)
  assert.equal(a.calls.length, 0)
  const b = fakeSock()
  const out = await runAction(b.sock, "crear_grupo", { name: "G", people: ["524490000001", "524490000002"], text: "hola" })
  assert.equal(out.groupJid, "77@g.us")
  assert.deepEqual(out.result.no_entraron, ["+524490000002"])
  assert.equal(out.result.enlace, "https://chat.whatsapp.com/CODIGO")
  const c = fakeSock({ sendMessage: async () => { throw new Error("falló") } })
  assert.match((await runAction(c.sock, "crear_grupo", { name: "G", people: ["524490000001"], text: "hola" })).result.avisos[0], /falló/)
})

test("personas de un grupo: usa el id que el grupo conoce y no cruza resultados", async () => {
  const { sock, calls } = fakeSock()
  await runAction(sock, "quitar_personas", { to: { jid: "1@g.us" }, people: ["524490000001"] })
  assert.deepEqual(calls[0].slice(2), [["a@lid"], "remove"])
  await assert.rejects(runAction(sock, "hacer_admin", { to: { jid: "1@g.us" }, people: ["524490000002"] }), /no está en el grupo/)
  await assert.rejects(runAction(sock, "salir_grupo", { to: { phone: "524490000001" } }), /solo se puede en un grupo/)
  const rep = partReport(["1111111111", "2222222222"], ["1111111111@s.whatsapp.net", "2222222222@s.whatsapp.net"], [{ status: "403", jid: "2222222222@s.whatsapp.net" }, { status: "200", jid: "1111111111@s.whatsapp.net" }])
  assert.equal(rep[0].resultado, "listo"); assert.match(rep[1].resultado, /privacidad/)
})

test("archivos: solo https público, y cada tipo como corresponde", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "100.64.0.1", "::1", "fd12::1", "::ffff:10.0.0.1"]) assert.ok(isPrivateIp(ip), ip)
  for (const ip of ["8.8.8.8", "2607:f8b0::1"]) assert.ok(!isPrivateIp(ip), ip)
  await assert.rejects(runAction(fakeSock().sock, "enviar", { to: { jid: "1@g.us" }, file: { url: "https://127.0.0.1/a.pdf" } }), /no es público/)
  await assert.rejects(runAction(fakeSock().sock, "enviar", { to: { jid: "1@g.us" }, file: { url: "https://[::1]/a.pdf" } }), /no es público/)
  assert.equal(directLink("https://drive.google.com/file/d/abc_1-2/view?usp=sharing"), "https://drive.google.com/uc?export=download&id=abc_1-2")
  const f = (mime) => mediaContent({ data: Buffer.from(""), mime, name: "a" }, "pie")
  assert.ok("image" in f("image/png") && "video" in f("video/mp4") && f("audio/ogg").ptt && f("application/pdf").fileName === "a")
})
