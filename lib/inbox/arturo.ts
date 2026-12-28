// Arturo bajo comando: lo que un admin le pide hacer con su WhatsApp (tools de
// lib/mcp/arturo-tools.ts). Aquí se resuelve a quién va, se arma lo que se le
// enseña a la persona y se guarda la orden; la ejecuta el gateway
// (agent-runtime/src/commands.ts) solo después de la confirmación.
//
// SIN "use server" a propósito: usa el cliente admin y no verifica quién llama.
// El rol lo revisa la tool. Ver docs/agent-guides/agentes-autonomos.md.

import { createAdminClient } from "@/lib/supabase/admin"
import { phoneKey } from "@/lib/sales/core"
import { listAgentGroups, type GroupMessage } from "@/lib/inbox/agent-groups"

const db = () => createAdminClient()
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim()

export const PROPOSAL_MINUTES = 30
export const MAX_PEOPLE = 50

export const ACTIONS = [
  "enviar", "encuesta", "ubicacion", "contacto", "reaccionar", "editar_mensaje", "borrar_mensaje", "fijar_mensaje", "desfijar_mensaje", "marcar_leido",
  "crear_grupo", "agregar_personas", "quitar_personas", "hacer_admin", "quitar_admin", "renombrar_grupo", "descripcion_grupo", "foto_grupo", "ajustes_grupo", "nuevo_enlace_grupo", "entrar_grupo", "salir_grupo",
  "bloquear", "desbloquear", "guardar_contacto", "nombre_perfil", "info_perfil", "foto_perfil",
] as const
export type Action = (typeof ACTIONS)[number]
export const QUERIES = ["info_grupo", "lista_grupos", "enlace_grupo", "verificar_numero"] as const
export type Query = (typeof QUERIES)[number]

const GROUP_ONLY = new Set<string>(["agregar_personas", "quitar_personas", "hacer_admin", "quitar_admin", "renombrar_grupo", "descripcion_grupo", "foto_grupo", "ajustes_grupo", "nuevo_enlace_grupo", "salir_grupo", "info_grupo", "enlace_grupo"])
const PERSON_ONLY = new Set<string>(["bloquear", "desbloquear", "guardar_contacto", "verificar_numero"])
const NO_TARGET = new Set<string>(["crear_grupo", "entrar_grupo", "nombre_perfil", "info_perfil", "foto_perfil", "lista_grupos"])
const ON_MESSAGE = new Set<string>(["reaccionar", "editar_mensaje", "borrar_mensaje", "fijar_mensaje", "desfijar_mensaje", "marcar_leido"])

const SETTINGS = {
  solo_admins_escriben: "announcement", todos_escriben: "not_announcement",
  solo_admins_editan: "locked", todos_editan: "unlocked",
} as const
export const SETTING_NAMES = Object.keys(SETTINGS) as (keyof typeof SETTINGS)[]

export interface Order {
  accion: Action | Query
  para?: string
  personas?: string[]
  texto?: string
  nombre?: string
  archivo_url?: string
  archivo_nombre?: string
  opciones?: string[]
  varias_respuestas?: boolean
  emoji?: string
  latitud?: number
  longitud?: number
  ajuste?: keyof typeof SETTINGS
  enlace?: string
  mensaje_id?: string
}

export interface Target { kind: "grupo" | "persona"; label: string; jid?: string; phone?: string; chatId?: string }

// ── A quién ───────────────────────────────────────────────────────

// Un teléfono escrito tal cual → solo dígitos con país (10 = México).
export function asPhone(q: string): string | null {
  if (!/^[+\d\s().-]+$/.test(q.trim())) return null
  const d = q.replace(/\D/g, "")
  if (d.length === 10) return `52${d}`
  return d.length > 10 && d.length <= 15 ? d : null
}

interface Known { name: string; phone: string | null; from: string }

async function knownPeople(): Promise<Known[]> {
  const [team, customers, deals, direct] = await Promise.all([
    db().from("profiles").select("full_name, phone").limit(1000),
    db().from("customers").select("name, company, phone").limit(1000),
    db().from("sales_deals").select("name, company, phone").order("created_at", { ascending: false }).limit(1000),
    db().from("agent_wa_direct").select("sender_name, phone").eq("direction", "in").order("sent_at", { ascending: false }).limit(1000),
  ])
  for (const r of [team, customers, deals, direct]) if (r.error) throw new Error(r.error.message)
  const rows: [string | null, string | null, string][] = [
    ...(team.data ?? []).map((p) => [p.full_name, p.phone, "equipo"] as [string, string | null, string]),
    ...(customers.data ?? []).flatMap((c) => [[c.name, c.phone, "cliente"], [c.company, c.phone, "cliente"]] as [string | null, string | null, string][]),
    ...(deals.data ?? []).flatMap((d) => [[d.name, d.phone, "venta"], [d.company, d.phone, "venta"]] as [string | null, string | null, string][]),
    ...(direct.data ?? []).map((m) => [m.sender_name, m.phone, "chat con Arturo"] as [string | null, string | null, string]),
  ]
  return rows.filter(([n]) => n?.trim()).map(([name, phone, from]) => ({ name: name!.trim(), phone, from }))
}

// Exacto antes que parcial. Si hay duda nunca elige: pide precisar.
export function pickPerson(q: string, known: Known[]): Known | null {
  const t = norm(q)
  if (t.length < 2) throw new Error("Escribe el nombre completo o el teléfono.")
  const exact = known.filter((k) => norm(k.name) === t)
  const hits = exact.length ? exact : known.filter((k) => norm(k.name).includes(t))
  if (!hits.length) return null
  const byPhone = new Map<string, Known>()
  for (const h of hits) { const key = phoneKey(h.phone); if (key && !byPhone.has(key)) byPhone.set(key, h) }
  if (!byPhone.size) throw new Error(`«${hits[0].name}» no tiene teléfono guardado. Indica el número.`)
  if (byPhone.size > 1) throw new Error(`«${q}» coincide con varias personas: ${[...byPhone.values()].slice(0, 8).map((h) => `${h.name} (${h.phone}, ${h.from})`).join("; ")}. Usa el teléfono.`)
  return [...byPhone.values()][0]
}

const personTarget = (name: string | null, raw: string): Target => {
  const phone = asPhone(raw)
  if (!phone) throw new Error(`El teléfono de «${name ?? raw}» no es válido: ${raw}`)
  return { kind: "persona", phone, label: name ? `${name} (+${phone})` : `+${phone}` }
}

export async function resolvePerson(q: string, known?: Known[]): Promise<Target> {
  const people = known ?? (await knownPeople())
  if (asPhone(q)) {
    const key = phoneKey(asPhone(q))
    return personTarget(people.find((k) => phoneKey(k.phone) === key)?.name ?? null, q)
  }
  const hit = pickPerson(q, people)
  if (!hit) throw new Error(`No encontré a «${q}» en equipo, clientes, ventas ni chats de Arturo. Indica el teléfono.`)
  return personTarget(hit.name, hit.phone!)
}

export async function resolveTarget(q: string, only: "grupo" | "persona" | null = null): Promise<Target> {
  const query = q.trim()
  if (/^\d+@lid$/.test(query) && only !== "grupo") return { kind: "persona", jid: query, label: "persona sin teléfono visible" }
  if (asPhone(query) && only !== "grupo") return resolvePerson(query)
  const groups = only === "persona" ? [] : await listAgentGroups()
  const byJid = groups.find((g) => g.jid === query)
  const exact = byJid ? [byJid] : groups.filter((g) => norm(g.name) === norm(query))
  const hits = exact.length ? exact : groups.filter((g) => norm(g.name).includes(norm(query)))
  const asGroup = (g: (typeof groups)[number]): Target => ({ kind: "grupo", jid: g.jid, chatId: g.id, label: `grupo «${g.name}»` })
  if (byJid) return asGroup(byJid)
  // Un grupo que Arturo todavía no tiene guardado se puede indicar por su jid.
  if (/^[\d-]+@g\.us$/.test(query) && only !== "persona") return { kind: "grupo", jid: query, label: `grupo ${query}` }
  if (hits.length > 1) throw new Error(`«${query}» coincide con varios grupos: ${hits.map((h) => `«${h.name}» (${h.jid})`).join(", ")}. Usa el nombre completo o el jid.`)
  if (only === "grupo") {
    if (!hits.length) throw new Error(`No encontré el grupo «${query}» entre los de Arturo. Con arturo_consultar (lista_grupos) ves todos y su jid.`)
    return asGroup(hits[0])
  }
  const person = pickPerson(query, await knownPeople())
  if (person && hits.length) throw new Error(`«${query}» es una persona (${person.name}, ${person.phone}) y también un grupo («${hits[0].name}», ${hits[0].jid}). Usa el teléfono o el jid.`)
  if (hits.length) return asGroup(hits[0])
  if (!person) throw new Error(`No encontré a «${query}» en grupos, equipo, clientes, ventas ni chats de Arturo. Indica el teléfono.`)
  return personTarget(person.name, person.phone!)
}

// ── Mensajes individuales ─────────────────────────────────────────

export interface DirectChat { jid: string; phone: string | null; name: string | null; total: number; last: GroupMessage }

const DIRECT_COLS = "id, jid, phone, sender_name, wa_msg_id, direction, body, media_kind, media_path, media_mime, transcript, sent_at"
const toMessage = (m: Record<string, unknown>): GroupMessage => ({
  id: m.id as string, waMsgId: m.wa_msg_id as string, direction: m.direction as "in" | "out",
  sender: m.direction === "out" ? "Arturo" : (m.sender_name as string | null) || (m.phone ? `+${m.phone}` : "Contacto"),
  body: (m.body as string) ?? "", mediaKind: (m.media_kind as string | null) ?? null, mediaPath: (m.media_path as string | null) ?? null,
  mediaMime: (m.media_mime as string | null) ?? null, transcript: (m.transcript as string | null) ?? null, sentAt: m.sent_at as string,
})

export async function directChats(sinceIso: string): Promise<DirectChat[]> {
  const { data, error } = await db().from("agent_wa_direct").select(DIRECT_COLS).gte("sent_at", sinceIso).order("sent_at", { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  const chats = new Map<string, DirectChat>()
  for (const m of data ?? []) {
    const chat = chats.get(m.jid as string)
    if (chat) { chat.total++; chat.name ??= (m.sender_name as string | null) ?? null; continue }
    chats.set(m.jid as string, { jid: m.jid as string, phone: m.phone as string | null, name: (m.sender_name as string | null) ?? null, total: 1, last: toMessage(m) })
  }
  return [...chats.values()]
}

export async function directMessages(t: Target, sinceIso: string): Promise<GroupMessage[]> {
  const q = db().from("agent_wa_direct").select(DIRECT_COLS).gte("sent_at", sinceIso)
  // 52… y 521… son el mismo celular: se compara por los últimos 10 dígitos.
  const { data, error } = await (t.jid ? q.eq("jid", t.jid) : q.like("phone", `%${phoneKey(t.phone)}`)).order("sent_at", { ascending: false }).limit(500)
  if (error) throw new Error(error.message)
  return (data ?? []).reverse().map(toMessage)
}

async function findMessage(t: Target, waMsgId: string) {
  const q = t.kind === "grupo"
    ? db().from("agent_wa_messages").select("wa_msg_id, direction, body, sender_jid").eq("chat_id", t.chatId ?? "00000000-0000-0000-0000-000000000000")
    : db().from("agent_wa_direct").select("wa_msg_id, direction, body, jid")
  const { data } = await q.eq("wa_msg_id", waMsgId).limit(1)
  const m = data?.[0] as { direction: string; body: string; sender_jid?: string | null } | undefined
  if (!m) throw new Error("No encontré ese mensaje en ese chat. El id sale en arturo_leer.")
  return { id: waMsgId, fromMe: m.direction === "out", participant: m.sender_jid ?? null, text: m.body ?? "" }
}

// ── La orden ──────────────────────────────────────────────────────

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
const need = <T,>(v: T | undefined | null | "", field: string): T => {
  if (v == null || v === "") throw new Error(`Falta «${field}».`)
  return v as T
}
const httpsUrl = (u: string) => {
  if (!/^https:\/\//i.test(u)) throw new Error("archivo_url debe ser un enlace https público y directo al archivo (o un archivo público de Google Drive).")
  return u
}

export async function buildOrder(o: Order): Promise<{ payload: Record<string, unknown>; preview: string; target: Target | null }> {
  const payload: Record<string, unknown> = {}
  const lines: string[] = []
  const quote = (s: string) => `---\n${s}\n---`

  let target: Target | null = null
  if (!NO_TARGET.has(o.accion)) {
    target = await resolveTarget(need(o.para?.trim(), "para"), GROUP_ONLY.has(o.accion) ? "grupo" : PERSON_ONLY.has(o.accion) ? "persona" : null)
    payload.to = target.jid ? { jid: target.jid } : { phone: target.phone }
  }
  const to = target?.label ?? ""

  if (ON_MESSAGE.has(o.accion) || (o.accion === "enviar" && o.mensaje_id)) {
    payload.message = await findMessage(target!, need(o.mensaje_id?.trim(), "mensaje_id"))
  }
  const msg = payload.message as { fromMe: boolean; text: string } | undefined
  const about = msg ? `«${clip(msg.text || "[archivo]", 200)}»` : ""

  const people = async () => {
    const list = (o.personas ?? []).map((p) => p.trim()).filter(Boolean)
    if (!list.length) throw new Error("Falta «personas».")
    if (list.length > MAX_PEOPLE) throw new Error(`Máximo ${MAX_PEOPLE} personas por orden.`)
    const known = await knownPeople()
    const found: Target[] = []
    for (const p of list) {
      const t = await resolvePerson(p, known)
      if (!found.some((f) => phoneKey(f.phone) === phoneKey(t.phone))) found.push(t)
    }
    payload.people = found.map((t) => t.phone)
    return found.map((t) => `• ${t.label}`)
  }

  switch (o.accion) {
    case "enviar":
      if (o.texto?.trim()) payload.text = o.texto.trim()
      if (o.archivo_url) payload.file = { url: httpsUrl(o.archivo_url.trim()), ...(o.archivo_nombre ? { name: o.archivo_nombre } : {}) }
      if (!payload.text && !payload.file) throw new Error("Falta «texto» o «archivo_url».")
      lines.push(`Enviar a: ${to}`)
      if (msg) lines.push(`En respuesta a: ${about}`)
      if (payload.file) lines.push(`Archivo: ${o.archivo_nombre ? `${o.archivo_nombre} — ` : ""}${o.archivo_url}`)
      if (payload.text) lines.push("Texto exacto:", quote(payload.text as string))
      break
    case "encuesta": {
      const options = (o.opciones ?? []).map((x) => x.trim()).filter(Boolean)
      if (options.length < 2 || options.length > 12) throw new Error("La encuesta lleva de 2 a 12 «opciones».")
      Object.assign(payload, { text: need(o.texto?.trim(), "texto"), options, multiple: !!o.varias_respuestas })
      lines.push(`Encuesta para: ${to}`, `Pregunta: ${payload.text}`, ...options.map((x) => `• ${x}`), o.varias_respuestas ? "Se pueden elegir varias." : "Se elige una.")
      break
    }
    case "ubicacion":
      Object.assign(payload, { lat: need(o.latitud, "latitud"), lng: need(o.longitud, "longitud"), name: o.nombre })
      lines.push(`Mandar ubicación a: ${to}`, `${o.nombre ? `${o.nombre} — ` : ""}${o.latitud}, ${o.longitud}`)
      break
    case "contacto": {
      if (o.personas?.length !== 1) throw new Error("Indica en «personas» a una sola persona: el contacto que se comparte.")
      const [who] = await people()
      payload.name = o.nombre?.trim() || who.replace(/^• /, "").replace(/ \(\+\d+\)$/, "")
      lines.push(`Compartir un contacto con: ${to}`, `${who} · se verá como «${payload.name}»`)
      break
    }
    case "reaccionar": payload.emoji = o.emoji ?? ""; lines.push(o.emoji ? `Reaccionar con ${o.emoji} en ${to}` : `Quitar la reacción en ${to}`, `Mensaje: ${about}`); break
    case "editar_mensaje":
      if (!msg!.fromMe) throw new Error("Solo se pueden editar mensajes que mandó Arturo.")
      payload.text = need(o.texto?.trim(), "texto")
      lines.push(`Editar un mensaje en ${to}`, `Antes: ${about}`, "Texto nuevo:", quote(payload.text as string))
      break
    case "borrar_mensaje":
      if (!msg!.fromMe && target!.kind === "persona") throw new Error("En un chat individual solo se pueden borrar mensajes que mandó Arturo.")
      lines.push(`Borrar para todos un mensaje en ${to}`, `Mensaje: ${about}`)
      break
    case "fijar_mensaje": lines.push(`Fijar 7 días un mensaje en ${to}`, `Mensaje: ${about}`); break
    case "desfijar_mensaje": lines.push(`Quitar de fijados un mensaje en ${to}`, `Mensaje: ${about}`); break
    case "marcar_leido":
      if (msg!.fromMe) throw new Error("Ese mensaje lo mandó Arturo.")
      lines.push(`Marcar como leído en ${to} (la persona verá las palomitas azules)`, `Mensaje: ${about}`)
      break
    case "crear_grupo": {
      payload.name = need(o.nombre?.trim(), "nombre")
      if ((payload.name as string).length > 100) throw new Error("El nombre del grupo lleva máximo 100 caracteres.")
      const who = await people()
      if (o.texto?.trim()) payload.text = o.texto.trim()
      lines.push(`Crear el grupo «${payload.name}» con ${who.length} persona${who.length === 1 ? "" : "s"} (y Arturo como admin):`, ...who)
      if (payload.text) lines.push("Primer mensaje:", quote(payload.text as string))
      break
    }
    case "agregar_personas": lines.push(`Agregar al ${to}:`, ...(await people())); break
    case "quitar_personas": lines.push(`Quitar del ${to}:`, ...(await people())); break
    case "hacer_admin": lines.push(`Hacer admin en el ${to}:`, ...(await people())); break
    case "quitar_admin": lines.push(`Quitar como admin en el ${to}:`, ...(await people())); break
    case "renombrar_grupo": payload.name = need(o.nombre?.trim(), "nombre"); lines.push(`Renombrar el ${to} a «${payload.name}»`); break
    case "descripcion_grupo": payload.text = o.texto?.trim() ?? ""; lines.push(payload.text ? `Cambiar la descripción del ${to}:` : `Quitar la descripción del ${to}`, ...(payload.text ? [quote(payload.text as string)] : [])); break
    case "foto_grupo": payload.file = { url: httpsUrl(need(o.archivo_url?.trim(), "archivo_url")) }; lines.push(`Cambiar la foto del ${to}`, `Imagen: ${o.archivo_url}`); break
    case "ajustes_grupo": payload.setting = SETTINGS[need(o.ajuste, "ajuste")]; lines.push(`Cambiar un ajuste del ${to}: ${o.ajuste!.replaceAll("_", " ")}`); break
    case "nuevo_enlace_grupo": lines.push(`Cambiar el enlace de invitación del ${to}. El enlace anterior deja de servir.`); break
    case "entrar_grupo": payload.link = need(o.enlace?.trim(), "enlace"); lines.push(`Arturo entra al grupo de este enlace: ${payload.link}`); break
    case "salir_grupo": lines.push(`Arturo se sale del ${to}. Para volver, alguien tendría que agregarlo.`); break
    case "bloquear": lines.push(`Bloquear a ${to}`); break
    case "desbloquear": lines.push(`Desbloquear a ${to}`); break
    case "guardar_contacto": payload.name = need(o.nombre?.trim(), "nombre"); lines.push(`Guardar en los contactos de Arturo a ${to} como «${payload.name}»`); break
    case "nombre_perfil": payload.name = need(o.nombre?.trim(), "nombre"); lines.push(`Cambiar el nombre que se ve en el WhatsApp de Arturo a «${payload.name}»`); break
    case "info_perfil": payload.text = o.texto?.trim() ?? ""; lines.push(`Cambiar la info del perfil de Arturo a: «${payload.text}»`); break
    case "foto_perfil": payload.file = { url: httpsUrl(need(o.archivo_url?.trim(), "archivo_url")) }; lines.push("Cambiar la foto de perfil de Arturo", `Imagen: ${o.archivo_url}`); break
  }
  return { payload, preview: lines.join("\n"), target }
}

export interface Command { id: string; action: string; status: string; preview: string; result: Record<string, unknown> | null; error: string | null }

export async function saveOrder(profileId: string, o: Order, now: boolean): Promise<Command> {
  const { payload, preview } = await buildOrder(o)
  const { data, error } = await db().from("agent_wa_commands").insert({
    action: o.accion, payload, preview, requested_by: profileId,
    ...(now ? { status: "pendiente", confirmed_at: new Date().toISOString() } : { status: "propuesto" }),
  }).select("id, action, status, preview, result, error").single()
  if (error) throw new Error(error.message)
  return data as Command
}

// Confirma exactamente lo que se enseñó. Llamarla otra vez con la misma orden
// no la repite: solo dice cómo va.
export async function confirmOrder(profileId: string, id: string): Promise<Command> {
  const cols = "id, action, status, preview, result, error, requested_by, created_at"
  const { data: row } = await db().from("agent_wa_commands").select(cols).eq("id", id).maybeSingle()
  if (!row || row.requested_by !== profileId) throw new Error("No encontré esa orden entre las tuyas.")
  if (row.status !== "propuesto") return row as unknown as Command
  if (Date.now() - Date.parse(row.created_at as string) > PROPOSAL_MINUTES * 60_000) throw new Error(`Esa orden caducó (${PROPOSAL_MINUTES} minutos). Vuelve a pedirla con arturo_hacer.`)
  const { error } = await db().from("agent_wa_commands").update({ status: "pendiente", confirmed_at: new Date().toISOString() }).eq("id", id).eq("status", "propuesto")
  if (error) throw new Error(error.message)
  return { ...(row as unknown as Command), status: "pendiente" }
}

export async function waitOrder(id: string, ms = 45_000): Promise<Command> {
  const until = Date.now() + ms
  for (;;) {
    const { data, error } = await db().from("agent_wa_commands").select("id, action, status, preview, result, error").eq("id", id).single()
    if (error) throw new Error(error.message)
    if (data.status === "hecho" || data.status === "error" || Date.now() >= until) return data as Command
    await new Promise((r) => setTimeout(r, 1_000))
  }
}
