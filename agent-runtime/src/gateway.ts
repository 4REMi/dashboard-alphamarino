import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getContentType,
  isJidGroup,
  isLidUser,
  isPnUser,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
} from "baileys"
import { phoneToJid, runAction, type Payload } from "./commands.js"
import { config } from "./config.js"
import { db, must, one, type ChatRow } from "./db.js"
import { log } from "./log.js"

// Gateway de WhatsApp: UNA sesión de Baileys para el número de los agentes.
// Debe correr en UNA sola réplica (un número admite una sola sesión).
//
// Entrada: guarda cada mensaje de grupo en agent_wa_messages y, si el grupo
// tiene agentes encendidos, les encola trabajo (con debounce: varios mensajes
// seguidos → una sola corrida).
// Salida: vacía agent_wa_outbox: a grupos (enviar_mensaje_grupo,
// mensaje_por_arturo) o directo a un admin que lo activó en su ficha
// (to_profile_id; p. ej. el resumen de la mañana).
// Notas de voz e imágenes: se descargan al bucket privado agent-wa-media
// (media_path); el dashboard las transcribe o describe cuando alguien lee o
// revisa el grupo (Watcher).
//
// Órdenes de un admin (agent_wa_commands, tool arturo_hacer): mensajes a
// personas, grupos, archivos… Las ejecuta commands.ts, cada una UNA sola vez.
// Chats individuales: se guardan aparte (agent_wa_direct) para que el admin lea
// lo que contestan. NUNCA despiertan a un agente: nadie le da órdenes a Arturo
// escribiéndole.

type Socket = ReturnType<typeof makeWASocket>

export type WaStatus = "iniciando" | "esperando_qr" | "conectado" | "reconectando" | "desvinculado"

export const wa = {
  status: "iniciando" as WaStatus,
  qr: null as string | null,
  me: null as string | null,
}

let sock: Socket | null = null
const DIRECT_MAX_AGE_MS = 12 * 3_600_000
let stopping = false // al apagar (SIGTERM) no se reconecta

const MEDIA_KIND: Record<string, string> = {
  imageMessage: "imagen",
  videoMessage: "video",
  audioMessage: "nota_de_voz",
  documentMessage: "documento",
  documentWithCaptionMessage: "documento",
  stickerMessage: "sticker",
  locationMessage: "ubicación",
  contactMessage: "contacto",
}

// Tipos que no son mensajes de conversación (reacciones, borrados, llaves…).
const IGNORED = new Set(["protocolMessage", "reactionMessage", "senderKeyDistributionMessage", "pollUpdateMessage", "messageContextInfo"])

function extract(msg: WAMessage): { body: string; mediaKind: string | null } | null {
  const content = normalizeMessageContent(msg.message)
  if (!content) return null
  const type = getContentType(content)
  if (!type || IGNORED.has(type)) return null
  const body =
    content.conversation ??
    content.extendedTextMessage?.text ??
    content.imageMessage?.caption ??
    content.videoMessage?.caption ??
    content.documentMessage?.caption ??
    content.documentWithCaptionMessage?.message?.documentMessage?.caption ??
    ""
  const mediaKind = MEDIA_KIND[type] ?? null
  if (!body && !mediaKind) return null
  return { body: body ?? "", mediaKind }
}

// ── Chats ─────────────────────────────────────────────────────────
// Caché corta: jid → fila de whatsapp_chats (la misma tabla que usa la
// extensión; el grupo es el mismo, así que comparten la fila y su proyecto).
const chatCache = new Map<string, { row: ChatRow; at: number }>()
const CHAT_TTL_MS = 60_000

async function chatFor(jid: string): Promise<ChatRow> {
  const hit = chatCache.get(jid)
  if (hit && Date.now() - hit.at < CHAT_TTL_MS) return hit.row
  const cols = "id, jid, name, project_id, client_context"
  let row = await must(db.from("whatsapp_chats").select(cols).eq("jid", jid).maybeSingle<ChatRow>())
  if (!row) {
    // Grupo nuevo para el dashboard: se da de alta sin proyecto. Un admin lo
    // liga al proyecto y le asigna agente (ver la guía).
    let name = jid
    try { name = (await sock?.groupMetadata(jid))?.subject || jid } catch { /* sin nombre */ }
    await must(db.from("whatsapp_chats").upsert({ jid, name, is_group: true, kind: "cliente" }, { onConflict: "jid", ignoreDuplicates: true }))
    row = await one(db.from("whatsapp_chats").select(cols).eq("jid", jid).single<ChatRow>(), `el chat ${jid}`)
    log.info({ jid, name }, "grupo nuevo registrado en whatsapp_chats")
  }
  chatCache.set(jid, { row, at: Date.now() })
  return row
}

async function enqueueForChat(chatId: string): Promise<void> {
  const rows = await must(
    db.from("agent_chats").select("agent:agents(id, enabled, limits)").eq("chat_id", chatId),
  )
  for (const r of rows ?? []) {
    const agent = r.agent as unknown as { id: string; enabled: boolean; limits: { debounce_seconds?: number } | null } | null
    if (!agent?.enabled) continue
    const delay = Math.max(0, Number(agent.limits?.debounce_seconds ?? 20))
    await must(db.rpc("enqueue_agent_job", { p_agent_id: agent.id, p_chat_id: chatId, p_kind: "mensaje", p_delay_seconds: delay }))
  }
}

async function onMessages(messages: WAMessage[], type: string): Promise<void> {
  for (const msg of messages) {
    const jid = msg.key.remoteJid
    if (!jid || !msg.key.id) continue
    if (isPnUser(jid) || isLidUser(jid)) { await onDirect(msg); continue }
    if (!isJidGroup(jid)) continue // estados, canales…
    const content = extract(msg)
    if (!content) continue
    try {
      const chat = await chatFor(jid)
      const fromMe = !!msg.key.fromMe
      const inserted = await must(
        db.from("agent_wa_messages").upsert(
          {
            chat_id: chat.id,
            wa_msg_id: msg.key.id,
            direction: fromMe ? "out" : "in",
            sender_jid: fromMe ? wa.me : (msg.key.participant ?? null),
            sender_name: fromMe ? null : (msg.pushName ?? null),
            body: content.body,
            media_kind: content.mediaKind,
            sent_at: new Date(Number(msg.messageTimestamp ?? Date.now() / 1000) * 1000).toISOString(),
          },
          { onConflict: "chat_id,wa_msg_id", ignoreDuplicates: true },
        ).select("id"),
      )
      // Con ignoreDuplicates solo regresa la fila si es nueva: así un archivo
      // se descarga una sola vez aunque el mensaje llegue repetido.
      const newId = inserted?.[0]?.id as string | undefined
      if (newId && (content.mediaKind === "nota_de_voz" || content.mediaKind === "imagen")) await saveMedia(msg, "agent_wa_messages", chat.id, newId)
      // Solo los mensajes nuevos de otros despiertan a los agentes (no el
      // historial que llega al reconectar, ni lo que envía el propio bot).
      if (type === "notify" && !fromMe) await enqueueForChat(chat.id)
    } catch (err) {
      log.error({ err, jid }, "no se pudo guardar un mensaje entrante")
    }
  }
}

// ── Chats individuales ────────────────────────────────────────────
const phoneOf = (jid: string) => jid.split("@")[0].split(":")[0]

// WhatsApp puede identificar a la persona por un id sin teléfono (@lid). Se
// prefiere siempre el teléfono, para no partir una conversación en dos.
async function phoneJid(msg: WAMessage): Promise<string> {
  const jid = msg.key.remoteJid!
  if (isPnUser(jid)) return `${phoneOf(jid)}@s.whatsapp.net`
  const pn = msg.key.remoteJidAlt && isPnUser(msg.key.remoteJidAlt)
    ? msg.key.remoteJidAlt
    : await sock?.signalRepository.lidMapping.getPNForLID(jid).catch(() => null)
  return pn ? `${phoneOf(pn)}@s.whatsapp.net` : jid
}

async function onDirect(msg: WAMessage): Promise<void> {
  const content = extract(msg)
  if (!content) return
  try {
    const jid = await phoneJid(msg)
    const fromMe = !!msg.key.fromMe
    const inserted = await must(
      db.from("agent_wa_direct").upsert(
        {
          jid,
          phone: isPnUser(jid) ? phoneOf(jid) : null,
          sender_name: fromMe ? null : (msg.pushName ?? null),
          wa_msg_id: msg.key.id,
          direction: fromMe ? "out" : "in",
          body: content.body,
          media_kind: content.mediaKind,
          sent_at: new Date(Number(msg.messageTimestamp ?? Date.now() / 1000) * 1000).toISOString(),
        },
        { onConflict: "jid,wa_msg_id", ignoreDuplicates: true },
      ).select("id"),
    )
    const newId = inserted?.[0]?.id as string | undefined
    if (newId && !fromMe && content.mediaKind) await saveMedia(msg, "agent_wa_direct", "directo", newId)
  } catch (err) {
    log.error({ err }, "no se pudo guardar un mensaje individual")
  }
}

// ── Notas de voz e imágenes ───────────────────────────────────────
const MAX_AUDIO_BYTES = 8 * 1024 * 1024 // ~8 MB: más de una hora de nota de voz
const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // el límite por imagen de la API que las describe
const MAX_FILE_BYTES = 16 * 1024 * 1024 // documentos y videos (solo chats individuales)
const BUCKET = "agent-wa-media"
const AUDIO_EXT: Record<string, string> = { "audio/mp4": "m4a", "audio/mpeg": "mp3" }
const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/webp": "webp", "image/gif": "gif" }

async function saveMedia(msg: WAMessage, table: "agent_wa_messages" | "agent_wa_direct", chatId: string, rowId: string): Promise<void> {
  try {
    const content = normalizeMessageContent(msg.message)
    const audio = content?.audioMessage
    const image = content?.imageMessage
    const file = table === "agent_wa_direct" ? (content?.documentMessage ?? content?.videoMessage) : null
    const media = audio ?? image ?? file
    if (!media || !sock) return
    if (Number(media.fileLength ?? 0) > (audio ? MAX_AUDIO_BYTES : image ? MAX_IMAGE_BYTES : MAX_FILE_BYTES)) {
      log.warn({ chatId, rowId }, "archivo demasiado grande, no se descarga")
      return
    }
    const s = sock
    const buf = await downloadMediaMessage(msg, "buffer", {}, {
      logger: log.child({ mod: "media" }) as never,
      reuploadRequest: (m) => s.updateMediaMessage(m),
    })
    if (image && buf.length > MAX_IMAGE_BYTES) {
      log.warn({ chatId, rowId }, "imagen demasiado grande, no se guarda")
      return
    }
    const mime = (media.mimetype ?? (audio ? "audio/ogg" : image ? "image/jpeg" : "application/octet-stream")).split(";")[0]
    const fileExt = /\.([a-z0-9]{1,5})$/i.exec(content?.documentMessage?.fileName ?? "")?.[1]?.toLowerCase()
    const ext = audio ? (AUDIO_EXT[mime] ?? "ogg") : image ? (IMAGE_EXT[mime] ?? "jpg") : (fileExt ?? (content?.videoMessage ? "mp4" : "bin"))
    const path = `${chatId}/${rowId}.${ext}`
    const { error } = await db.storage.from(BUCKET).upload(path, buf, { contentType: mime, upsert: true })
    if (error) throw error
    await must(db.from(table).update({ media_path: path, media_mime: mime }).eq("id", rowId))
  } catch (err) {
    log.error({ err, chatId, rowId }, "no se pudo descargar un archivo (nota de voz o imagen)")
  }
}

// ── Bandeja de salida ─────────────────────────────────────────────
let draining = false

async function drainOutbox(): Promise<void> {
  if (draining || !sock || wa.status !== "conectado") return
  draining = true
  try {
    const pending = await must(
      db.from("agent_wa_outbox")
        .select("id, body, agent_id, created_at, chat:whatsapp_chats(id, jid), person:profiles!to_profile_id(phone, role, arturo_whatsapp)")
        .eq("status", "pendiente")
        .order("created_at")
        .limit(10),
    )
    for (const item of pending ?? []) {
      const chat = item.chat as unknown as { id: string; jid: string } | null
      const person = item.person as unknown as { phone: string | null; role: string; arturo_whatsapp: boolean } | null
      try {
        if (!chat && !person) throw new Error("el mensaje no tiene grupo ni persona destino")
        // Directo: solo a admin que lo activó en su ficha (se revisa aquí
        // también, no solo al encolar).
        if (person && (person.role !== "admin" || !person.arturo_whatsapp)) {
          throw new Error("la persona no tiene activado «Arturo por WhatsApp» en su ficha")
        }
        // Un resumen viejo ya no sirve: si el servicio estuvo caído, no se
        // manda la fila acumulada de golpe.
        if (person && Date.now() - Date.parse(item.created_at as string) > DIRECT_MAX_AGE_MS) {
          throw new Error("caducó: pasaron más de 12 horas sin poder enviarse")
        }
        const jid = chat ? chat.jid : await phoneToJid(sock, person!.phone)
        const sent = await sock.sendMessage(jid, { text: item.body })
        const waId = sent?.key.id ?? null
        await must(db.from("agent_wa_outbox").update({ status: "enviado", sent_at: new Date().toISOString(), wa_msg_id: waId }).eq("id", item.id))
        if (waId && chat) {
          await must(
            db.from("agent_wa_messages").upsert(
              { chat_id: chat.id, wa_msg_id: waId, direction: "out", sender_jid: wa.me, body: item.body, agent_id: item.agent_id, sent_at: new Date().toISOString() },
              { onConflict: "chat_id,wa_msg_id" },
            ),
          )
        }
      } catch (err) {
        log.error({ err, outboxId: item.id }, "no se pudo enviar un mensaje")
        await db.from("agent_wa_outbox").update({ status: "error", error: (err instanceof Error ? err.message : String(err)).slice(0, 500) }).eq("id", item.id)
      }
    }
  } catch (err) {
    log.error({ err }, "error leyendo la bandeja de salida")
  } finally {
    draining = false
  }
}

// ── Órdenes de un admin ───────────────────────────────────────────
const COMMAND_MAX_AGE_MS = 10 * 60_000 // lo que no salió a tiempo caduca: no sale por sorpresa horas después
let commanding = false

async function finishCommand(id: string, patch: Record<string, unknown>): Promise<void> {
  await must(db.from("agent_wa_commands").update({ ...patch, finished_at: new Date().toISOString() }).eq("id", id))
}

// Órdenes a medias cuando el servicio se apagó: no se repiten (pudieron haber
// salido); se avisa para que la persona lo revise.
async function closeInterrupted(): Promise<void> {
  await must(db.from("agent_wa_commands")
    .update({ status: "error", error: "el servicio se reinició a la mitad: revisa si alcanzó a hacerse antes de repetirlo", finished_at: new Date().toISOString() })
    .eq("status", "corriendo"))
}

async function drainCommands(): Promise<void> {
  if (commanding || stopping || !sock || wa.status !== "conectado") return
  commanding = true
  try {
    const rows = await must(db.from("agent_wa_commands").select("id, action, payload, confirmed_at").eq("status", "pendiente").order("confirmed_at").limit(5))
    for (const row of rows ?? []) {
      if (stopping) return
      // Se reclama antes de ejecutar: cada orden corre a lo más una vez.
      const mine = await must(db.from("agent_wa_commands").update({ status: "corriendo" }).eq("id", row.id).eq("status", "pendiente").select("id"))
      if (!mine?.length) continue
      if (Date.now() - Date.parse(row.confirmed_at as string) > COMMAND_MAX_AGE_MS) {
        await finishCommand(row.id, { status: "error", error: "caducó: pasaron más de 10 minutos sin poder hacerse" })
        continue
      }
      let out
      try {
        out = await runAction(sock, row.action as string, row.payload as Payload)
      } catch (err) {
        log.error({ err, commandId: row.id, action: row.action }, "no se pudo cumplir una orden")
        await finishCommand(row.id, { status: "error", error: (err instanceof Error ? err.message : String(err)).slice(0, 500) })
        continue
      }
      // Ya se hizo: un problema al guardar no la convierte en error.
      let chatId: string | null = null
      try {
        if (out.groupJid) {
          const chat = await chatFor(out.groupJid)
          chatId = chat.id
          if (out.groupName && chat.name !== out.groupName) {
            await must(db.from("whatsapp_chats").update({ name: out.groupName }).eq("id", chat.id))
            chatCache.delete(out.groupJid)
          }
        }
        if (out.sent?.length) await onMessages(out.sent, "append")
      } catch (err) {
        log.error({ err, commandId: row.id }, "la orden se cumplió pero no se guardó todo")
      }
      await finishCommand(row.id, { status: "hecho", result: out.result, ...(chatId ? { chat_id: chatId } : {}) })
    }
  } catch (err) {
    log.error({ err }, "error leyendo las órdenes")
  } finally {
    commanding = false
  }
}

// ── Conexión ──────────────────────────────────────────────────────
async function connect(): Promise<void> {
  const { state, saveCreds } = await useMultiFileAuthState(config.authDir)
  const { version } = await fetchLatestBaileysVersion()
  sock = makeWASocket({
    auth: state,
    version,
    browser: Browsers.ubuntu("Alpha Marino Agentes"),
    logger: log.child({ mod: "baileys" }, { level: "warn" }) as never,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  })

  sock.ev.on("creds.update", saveCreds)

  sock.ev.on("connection.update", (u) => {
    if (u.qr) {
      wa.qr = u.qr
      wa.status = "esperando_qr"
      log.warn("WhatsApp necesita vincularse: abre /qr?token=… y escanéalo desde el teléfono del número de los agentes")
    }
    if (u.connection === "open") {
      wa.status = "conectado"
      wa.qr = null
      wa.me = sock?.user?.id ?? null
      log.info({ me: wa.me }, "WhatsApp conectado")
    }
    if (u.connection === "close") {
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode
      if (code === DisconnectReason.loggedOut || code === DisconnectReason.connectionReplaced) {
        wa.status = "desvinculado"
        log.error({ code }, "WhatsApp desvinculado: borra la carpeta de sesión (AUTH_DIR) y vuelve a vincular con /qr. Ver README: «Cambiar de número».")
        return
      }
      if (stopping) return
      wa.status = "reconectando"
      log.warn({ code }, "WhatsApp se desconectó, reconectando en 5 s")
      setTimeout(() => { connect().catch((err) => log.error({ err }, "falló la reconexión")) }, 5_000)
    }
  })

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    onMessages(messages, type).catch((err) => log.error({ err }, "error procesando mensajes"))
  })
}

// Cierra la conexión sin cerrar la sesión (NO es logout: la sesión del
// volumen sigue vinculada y la versión nueva entra sin QR).
export function stopGateway(): void {
  stopping = true
  try { sock?.end(undefined) } catch { /* ya estaba cerrada */ }
}

export async function startGateway(): Promise<void> {
  await closeInterrupted().catch((err) => log.error({ err }, "no se pudieron cerrar las órdenes interrumpidas"))
  await connect()
  setInterval(() => { drainOutbox().catch(() => {}) }, 3_000)
  setInterval(() => { drainCommands().catch(() => {}) }, 2_000)
}
