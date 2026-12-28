import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
import { isJidGroup, type AnyMessageContent, type WAMessage, type WAMessageKey } from "baileys"
import type makeWASocket from "baileys"

// Lo que un admin le puede ordenar a Arturo (agent_wa_commands). Aquí solo se
// EJECUTA: quién puede pedirlo, a quién va y la confirmación se resuelven en el
// dashboard (lib/mcp/arturo-tools.ts).

type Socket = ReturnType<typeof makeWASocket>

export interface MsgRef { id: string; fromMe: boolean; participant?: string | null; text?: string }
export interface Payload {
  to?: { jid?: string; phone?: string }
  people?: string[]                       // teléfonos, solo dígitos
  text?: string
  name?: string
  file?: { url: string; name?: string }
  options?: string[]
  multiple?: boolean
  emoji?: string
  lat?: number
  lng?: number
  setting?: "announcement" | "not_announcement" | "locked" | "unlocked"
  link?: string
  message?: MsgRef
}
export interface Outcome { result: Record<string, unknown>; groupJid?: string; groupName?: string; sent?: WAMessage[] }

const digitsOf = (s: string) => s.replace(/\D/g, "")

// Teléfono → jid de WhatsApp. 10 dígitos = México (+52). onWhatsApp confirma
// que el número existe y da el jid exacto.
export async function phoneToJid(sock: Socket, phone: string | null | undefined): Promise<string> {
  let digits = digitsOf(phone ?? "")
  if (digits.length === 10) digits = `52${digits}`
  if (digits.length < 11) throw new Error("el teléfono no es válido")
  const [hit] = (await sock.onWhatsApp(digits)) ?? []
  if (!hit?.exists) throw new Error(`el número +${digits} no tiene WhatsApp`)
  return hit.jid
}

// ── Archivos por enlace ───────────────────────────────────────────
const MAX_FILE_BYTES = 30 * 1024 * 1024

export function isPrivateIp(ip: string): boolean {
  const v4 = ip.toLowerCase().replace(/^::ffff:/, "")
  if (isIP(v4) === 4) {
    const [a, b] = v4.split(".").map(Number)
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)
  }
  return !/^[23]/.test(v4) // IPv6: solo direcciones públicas (2000::/3)
}

export function directLink(url: string): string {
  const id = /^https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?.*\bid=)([\w-]+)/.exec(url)?.[1]
  return id ? `https://drive.google.com/uc?export=download&id=${id}` : url
}

// Solo https y solo direcciones públicas, también en cada redirección: el
// servicio vive en una red con cosas privadas.
async function download(rawUrl: string): Promise<{ data: Buffer; mime: string; name: string | null }> {
  let url = new URL(directLink(rawUrl))
  for (let hop = 0; hop < 6; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, "")
    if (url.protocol !== "https:") throw new Error("el enlace del archivo debe ser https")
    const ips = isIP(host) ? [{ address: host }] : await lookup(host, { all: true })
    if (!ips.length || ips.some((i) => isPrivateIp(i.address))) throw new Error("ese enlace no es público")
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(60_000) })
    const next = res.headers.get("location")
    if (res.status >= 300 && res.status < 400 && next) { url = new URL(next, url); continue }
    if (!res.ok || !res.body) throw new Error(`no se pudo descargar el archivo (${res.status})`)
    const mime = (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim()
    if (mime === "text/html") throw new Error("el enlace abre una página, no un archivo (revisa que sea público y directo)")
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += c.length
      if (size > MAX_FILE_BYTES) throw new Error("el archivo pesa más de 30 MB")
      chunks.push(c)
    }
    const fromHeader = /filename="?([^";]+)"?/i.exec(res.headers.get("content-disposition") ?? "")?.[1]
    return { data: Buffer.concat(chunks), mime, name: fromHeader ?? (decodeURIComponent(url.pathname.split("/").pop() ?? "") || null) }
  }
  throw new Error("el enlace redirige demasiadas veces")
}

export function mediaContent(f: { data: Buffer; mime: string; name: string | null }, caption: string | undefined): AnyMessageContent {
  if (f.mime === "image/jpeg" || f.mime === "image/png") return { image: f.data, mimetype: f.mime, caption }
  if (f.mime === "video/mp4") return { video: f.data, mimetype: f.mime, caption }
  if (f.mime.startsWith("audio/")) return { audio: f.data, mimetype: f.mime === "audio/ogg" ? "audio/ogg; codecs=opus" : f.mime, ptt: f.mime === "audio/ogg" }
  return { document: f.data, mimetype: f.mime, fileName: f.name ?? "archivo", caption }
}

// ── Personas de un grupo ──────────────────────────────────────────
const phoneTail = (s: string | null | undefined) => digitsOf((s ?? "").split("@")[0].split(":")[0]).slice(-10)

// Dentro del grupo WhatsApp puede conocer a la persona por un id que no es su
// teléfono (@lid): para quitar o hacer admin se usa el id que ya tiene ahí.
async function memberIds(sock: Socket, group: string, phones: string[]): Promise<string[]> {
  const meta = await sock.groupMetadata(group)
  return phones.map((p) => {
    const hit = meta.participants.find((m) => [m.phoneNumber, m.id.endsWith("@lid") ? null : m.id].some((x) => x && phoneTail(x) === phoneTail(p)))
    if (!hit) throw new Error(`+${p} no está en el grupo`)
    return hit.id
  })
}

const PART_STATUS: Record<string, string> = {
  "200": "listo",
  "403": "su privacidad no deja que la agreguen: mándale el enlace del grupo",
  "408": "salió hace poco del grupo: mándale el enlace",
  "409": "ya estaba en el grupo",
  "401": "bloqueó a Arturo",
  "404": "no está en el grupo",
}
interface PartRow { status: string; jid?: string; phoneNumber?: string }
// WhatsApp puede contestar en otro orden: se busca por id o teléfono.
export const partReport = (phones: string[], ids: string[], rows: PartRow[]) =>
  phones.map((p, i) => {
    const row = rows.find((x) => x.jid === ids[i] || [x.phoneNumber, x.jid?.endsWith("@lid") ? null : x.jid].some((y) => y && phoneTail(y) === phoneTail(p))) ?? (rows.length === 1 && phones.length === 1 ? rows[0] : undefined)
    return { persona: `+${p}`, resultado: row ? (PART_STATUS[row.status] ?? `error ${row.status}`) : "WhatsApp no confirmó" }
  })

const inviteCode = (link: string) => {
  const code = /^(?:https:\/\/chat\.whatsapp\.com\/(?:invite\/)?)?([\w-]{10,})(?:[?#].*)?$/.exec(link.trim())?.[1]
  if (!code) throw new Error("ese no es un enlace de grupo de WhatsApp")
  return code
}

const need = <T>(v: T | null | undefined | "", what: string): T => {
  if (v == null || v === "") throw new Error(`falta ${what}`)
  return v as T
}

export async function runAction(sock: Socket, action: string, p: Payload): Promise<Outcome> {
  const target = async () => {
    const to = need(p.to, "a quién o a qué grupo")
    return to.jid ?? (await phoneToJid(sock, to.phone))
  }
  const group = async () => {
    const jid = await target()
    if (!isJidGroup(jid)) throw new Error("eso solo se puede en un grupo")
    return jid
  }
  const keyOf = (jid: string): WAMessageKey => {
    const m = need(p.message, "el mensaje")
    return { remoteJid: jid, id: m.id, fromMe: m.fromMe, ...(isJidGroup(jid) && !m.fromMe && m.participant ? { participant: m.participant } : {}) }
  }
  const send = async (jid: string, content: AnyMessageContent, quote = false): Promise<Outcome> => {
    const quoted = quote && p.message ? { key: keyOf(jid), message: { conversation: p.message.text ?? "" } } as WAMessage : undefined
    const msg = await sock.sendMessage(jid, content, quoted ? { quoted } : {})
    if (!msg?.key.id) throw new Error("WhatsApp no confirmó el envío")
    return { result: { mensaje_id: msg.key.id }, sent: [msg] }
  }
  const done = (result: Record<string, unknown> = {}, extra: Partial<Outcome> = {}): Outcome => ({ result, ...extra })

  switch (action) {
    // ── Mensajes ──
    case "enviar": {
      const jid = await target()
      if (!p.file) return send(jid, { text: need(p.text, "el texto") }, true)
      const file = await download(p.file.url)
      if (p.file.name) file.name = p.file.name
      const media = await send(jid, mediaContent(file, p.text), true)
      // Los audios no llevan texto: va en un mensaje aparte.
      if (file.mime.startsWith("audio/") && p.text) {
        const extra = await send(jid, { text: p.text })
        return { ...media, sent: [...media.sent!, ...extra.sent!] }
      }
      return media
    }
    case "encuesta": return send(await target(), { poll: { name: need(p.text, "la pregunta"), values: need(p.options, "las opciones"), selectableCount: p.multiple ? 0 : 1 } })
    case "ubicacion": return send(await target(), { location: { degreesLatitude: need(p.lat, "la latitud"), degreesLongitude: need(p.lng, "la longitud"), name: p.name } })
    case "contacto": {
      const phone = need(p.people?.[0], "el teléfono del contacto")
      const name = need(p.name, "el nombre del contacto").replace(/[\r\n;,\\]/g, " ")
      const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nTEL;type=CELL;type=VOICE;waid=${phone}:+${phone}\nEND:VCARD`
      return send(await target(), { contacts: { displayName: name, contacts: [{ displayName: name, vcard }] } })
    }
    case "reaccionar": { const jid = await target(); await sock.sendMessage(jid, { react: { text: p.emoji ?? "", key: keyOf(jid) } }); return done() }
    case "editar_mensaje": { const jid = await target(); await sock.sendMessage(jid, { text: need(p.text, "el texto"), edit: keyOf(jid) }); return done() }
    case "borrar_mensaje": { const jid = await target(); await sock.sendMessage(jid, { delete: keyOf(jid) }); return done() }
    case "fijar_mensaje": { const jid = await target(); await sock.sendMessage(jid, { pin: keyOf(jid), type: 1, time: 604800 }); return done() }
    case "desfijar_mensaje": { const jid = await target(); await sock.sendMessage(jid, { pin: keyOf(jid), type: 2 }); return done() }
    case "marcar_leido": { const jid = await target(); await sock.readMessages([keyOf(jid)]); return done() }

    // ── Grupos ──
    case "crear_grupo": {
      const name = need(p.name, "el nombre del grupo")
      const phones = need(p.people, "las personas")
      // Primero se validan todos los números: si uno falla no queda un grupo a medias.
      const jids: string[] = []
      for (const ph of phones) jids.push(await phoneToJid(sock, ph))
      const meta = await sock.groupCreate(name, jids)
      const out: Outcome = done({ grupo: name }, { groupJid: meta.id, groupName: name })
      const problems: string[] = []
      const step = async (what: string, fn: () => Promise<void>) => { try { await fn() } catch (e) { problems.push(`${what}: ${e instanceof Error ? e.message : String(e)}`) } }
      // El grupo ya existe: lo que falle de aquí en adelante se informa, no se repite.
      await step("miembros", async () => {
        const inside = (await sock.groupMetadata(meta.id)).participants
        const missing = phones.filter((ph) => !inside.some((m) => [m.phoneNumber, m.id].some((x) => x && phoneTail(x) === phoneTail(ph))))
        if (missing.length) out.result.no_entraron = missing.map((m) => `+${m}`)
      })
      await step("enlace", async () => { const c = await sock.groupInviteCode(meta.id); if (c) out.result.enlace = `https://chat.whatsapp.com/${c}` })
      if (p.text) await step("primer mensaje", async () => { out.sent = (await send(meta.id, { text: p.text! })).sent })
      if (problems.length) out.result.avisos = problems
      return out
    }
    case "agregar_personas": {
      const jid = await group(), phones = need(p.people, "las personas"), jids: string[] = []
      for (const ph of phones) jids.push(await phoneToJid(sock, ph))
      return done({ personas: partReport(phones, jids, await sock.groupParticipantsUpdate(jid, jids, "add")) })
    }
    case "quitar_personas":
    case "hacer_admin":
    case "quitar_admin": {
      const jid = await group(), phones = need(p.people, "las personas")
      const ids = await memberIds(sock, jid, phones)
      return done({ personas: partReport(phones, ids, await sock.groupParticipantsUpdate(jid, ids, action === "quitar_personas" ? "remove" : action === "hacer_admin" ? "promote" : "demote")) })
    }
    case "renombrar_grupo": { const jid = await group(), name = need(p.name, "el nombre"); await sock.groupUpdateSubject(jid, name); return done({}, { groupJid: jid, groupName: name }) }
    case "descripcion_grupo": await sock.groupUpdateDescription(await group(), p.text || undefined); return done()
    case "foto_grupo": await sock.updateProfilePicture(await group(), (await download(need(p.file, "la imagen").url)).data); return done()
    case "ajustes_grupo": await sock.groupSettingUpdate(await group(), need(p.setting, "el ajuste")); return done()
    case "enlace_grupo": return done({ enlace: `https://chat.whatsapp.com/${need(await sock.groupInviteCode(await group()), "permiso de admin en el grupo")}` })
    case "nuevo_enlace_grupo": return done({ enlace: `https://chat.whatsapp.com/${need(await sock.groupRevokeInvite(await group()), "permiso de admin en el grupo")}` })
    case "entrar_grupo": {
      const jid = await sock.groupAcceptInvite(inviteCode(need(p.link, "el enlace")))
      if (!jid) return done({ aviso: "WhatsApp no confirmó la entrada; quizá un admin debe aprobarla" })
      return done({ entro: true }, { groupJid: jid })
    }
    case "salir_grupo": await sock.groupLeave(await group()); return done()
    case "info_grupo": {
      const m = await sock.groupMetadata(await group())
      return done({
        nombre: m.subject, descripcion: m.desc ?? null, solo_admins_escriben: !!m.announce, solo_admins_editan: !!m.restrict,
        personas: m.participants.map((x) => ({ telefono: x.phoneNumber ? `+${phoneDigits(x.phoneNumber)}` : x.id.endsWith("@lid") ? null : `+${phoneDigits(x.id)}`, nombre: x.name ?? x.notify ?? null, admin: !!x.admin })),
      })
    }
    case "lista_grupos": {
      const all = Object.values(await sock.groupFetchAllParticipating())
      return done({ grupos: all.map((g) => ({ nombre: g.subject, jid: g.id, personas: g.participants.length })) })
    }

    // ── Contactos y perfil ──
    case "verificar_numero": return done({ tiene_whatsapp: true, jid: await target() })
    case "bloquear": await sock.updateBlockStatus(await target(), "block"); return done()
    case "desbloquear": await sock.updateBlockStatus(await target(), "unblock"); return done()
    case "guardar_contacto": await sock.addOrEditContact(await target(), { fullName: need(p.name, "el nombre"), firstName: p.name, saveOnPrimaryAddressbook: true }); return done()
    case "nombre_perfil": await sock.updateProfileName(need(p.name, "el nombre")); return done()
    case "info_perfil": await sock.updateProfileStatus(p.text ?? ""); return done()
    case "foto_perfil": await sock.updateProfilePicture(need(sock.user?.id, "la sesión"), (await download(need(p.file, "la imagen").url)).data); return done()
  }
  throw new Error(`acción desconocida: ${action}`)
}

const phoneDigits = (jid: string) => digitsOf(jid.split("@")[0].split(":")[0])
