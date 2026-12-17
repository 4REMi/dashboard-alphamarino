import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  getContentType,
  isJidGroup,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
} from "baileys"
import { config } from "./config.js"
import { db, must, one, type ChatRow } from "./db.js"
import { log } from "./log.js"

// Gateway de WhatsApp: UNA sesión de Baileys para el número de los agentes.
// Debe correr en UNA sola réplica (un número admite una sola sesión).
//
// Entrada: guarda cada mensaje de grupo en agent_wa_messages y, si el grupo
// tiene agentes encendidos, les encola trabajo (con debounce: varios mensajes
// seguidos → una sola corrida).
// Salida: vacía agent_wa_outbox (la llena la tool enviar_mensaje_grupo).
//
// Solo grupos: los chats individuales se ignoran a propósito.

type Socket = ReturnType<typeof makeWASocket>

export type WaStatus = "iniciando" | "esperando_qr" | "conectado" | "reconectando" | "desvinculado"

export const wa = {
  status: "iniciando" as WaStatus,
  qr: null as string | null,
  me: null as string | null,
}

let sock: Socket | null = null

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
    if (!jid || !isJidGroup(jid) || !msg.key.id) continue
    const content = extract(msg)
    if (!content) continue
    try {
      const chat = await chatFor(jid)
      const fromMe = !!msg.key.fromMe
      await must(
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
        ),
      )
      // Solo los mensajes nuevos de otros despiertan a los agentes (no el
      // historial que llega al reconectar, ni lo que envía el propio bot).
      if (type === "notify" && !fromMe) await enqueueForChat(chat.id)
    } catch (err) {
      log.error({ err, jid }, "no se pudo guardar un mensaje entrante")
    }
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
        .select("id, body, agent_id, chat:whatsapp_chats(id, jid)")
        .eq("status", "pendiente")
        .order("created_at")
        .limit(10),
    )
    for (const item of pending ?? []) {
      const chat = item.chat as unknown as { id: string; jid: string } | null
      if (!chat) continue
      try {
        const sent = await sock.sendMessage(chat.jid, { text: item.body })
        const waId = sent?.key.id ?? null
        await must(db.from("agent_wa_outbox").update({ status: "enviado", sent_at: new Date().toISOString(), wa_msg_id: waId }).eq("id", item.id))
        if (waId) {
          await must(
            db.from("agent_wa_messages").upsert(
              { chat_id: chat.id, wa_msg_id: waId, direction: "out", sender_jid: wa.me, body: item.body, agent_id: item.agent_id, sent_at: new Date().toISOString() },
              { onConflict: "chat_id,wa_msg_id" },
            ),
          )
        }
      } catch (err) {
        log.error({ err, outboxId: item.id }, "no se pudo enviar un mensaje")
        await db.from("agent_wa_outbox").update({ status: "error", error: String(err).slice(0, 500) }).eq("id", item.id)
      }
    }
  } catch (err) {
    log.error({ err }, "error leyendo la bandeja de salida")
  } finally {
    draining = false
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
      wa.status = "reconectando"
      log.warn({ code }, "WhatsApp se desconectó, reconectando en 5 s")
      setTimeout(() => { connect().catch((err) => log.error({ err }, "falló la reconexión")) }, 5_000)
    }
  })

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    onMessages(messages, type).catch((err) => log.error({ err }, "error procesando mensajes"))
  })
}

export async function startGateway(): Promise<void> {
  await connect()
  setInterval(() => { drainOutbox().catch(() => {}) }, 3_000)
}
