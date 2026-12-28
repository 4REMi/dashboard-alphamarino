// Watcher de WhatsApp (Arturo on-demand): lo que escucha el número de los
// agentes en los grupos de proyecto (agent_wa_messages, lo llena el gateway
// de agent-runtime en Railway) y, cuando alguien lo pide por el MCP, el mismo
// análisis del piloto de la extensión (processInbox) sobre lo nuevo, sin
// Chrome abierto. Lo que propone queda en whatsapp_items para aprobarlo.
//
// - Notas de voz: el gateway las deja en el bucket privado agent-wa-media; se
//   transcriben aquí al leer o revisar y la transcripción se guarda en
//   agent_wa_messages.transcript (una sola vez; costo → watcher.transcribir).
// - Imágenes: igual, pero se describen en texto (capturas, fotos,
//   comprobantes) y la descripción va a la misma columna transcript
//   (costo → watcher.ver_imagen). Lo que llegó antes de que el gateway las
//   descargara (dic 2026) queda como «[imagen: no se descargó]».
// - Qué ya se revisó: whatsapp_messages (la memoria del piloto), con
//   msg_id = wa_msg_id. Lo revisado entra a la siguiente revisión solo como
//   contexto.
//
// SIN "use server" a propósito: usa el cliente admin y APIs de pago. Solo lo
// llaman las herramientas del MCP (lib/mcp/watcher-tools.ts), que verifican
// el rol antes. Ver docs/agent-guides/agentes-autonomos.md.

import { createAdminClient } from "@/lib/supabase/admin"
import { transcribe } from "@/lib/inbox/transcribe"
import { describeImage } from "@/lib/inbox/describe-image"
import { processInbox, type InboxMessage, type InboxResult } from "@/lib/inbox/whatsapp"
import type { ChatKind } from "@/lib/inbox/chats"

const BUCKET = "agent-wa-media"
const MAX_TRANSCRIBE = 20        // notas de voz + imágenes por llamada (el MCP corta a los 300 s)
const MAX_NEW_PER_REVIEW = 300   // mensajes nuevos por revisión; el resto queda para la siguiente
const CONTEXT_MESSAGES = 15      // ya revisados que se mandan como contexto
const LOOKBACK_DAYS = 30         // la revisión solo mira este periodo

const db = () => createAdminClient()
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim()

export interface AgentGroup {
  id: string
  jid: string
  name: string
  kind: ChatKind
  projectId: string | null
  projectName: string | null
}

export interface GroupMessage {
  id: string
  waMsgId: string
  direction: "in" | "out"
  sender: string
  body: string
  mediaKind: string | null
  mediaPath: string | null
  mediaMime: string | null
  transcript: string | null
  sentAt: string
}

const fmtAt = (iso: string) =>
  new Date(iso).toLocaleString("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Mexico_City" })

// ── Grupos ────────────────────────────────────────────────────────

// Grupos donde está el número de los agentes: los que tienen al menos un
// mensaje guardado por el gateway. allowed = solo esos chats (acceso de un
// subadmin, ver requireWatcher); null = todos.
export async function listAgentGroups(allowed: Set<string> | null = null): Promise<AgentGroup[]> {
  const { data: ids } = await db().rpc("agent_wa_chat_ids")
  const chatIds = ((ids ?? []) as { chat_id: string }[]).map((r) => r.chat_id).filter((id) => !allowed || allowed.has(id))
  if (!chatIds.length) return []
  const { data } = await db().from("whatsapp_chats").select("id, jid, name, kind, project_id, projects(name)").in("id", chatIds).order("name")
  return (data ?? []).map((c) => ({
    id: c.id as string,
    jid: c.jid as string,
    name: c.name as string,
    kind: ((c.kind as ChatKind | null) ?? "cliente"),
    projectId: (c.project_id as string | null) ?? null,
    projectName: (c.projects as unknown as { name: string } | null)?.name ?? null,
  }))
}

// Un grupo por jid exacto o por nombre (exacto antes que parcial).
export async function resolveAgentGroup(query: string, allowed: Set<string> | null = null): Promise<AgentGroup> {
  const groups = await listAgentGroups(allowed)
  const q = norm(query)
  const hit = groups.filter((g) => g.jid === query.trim())
  const exact = hit.length ? hit : groups.filter((g) => norm(g.name) === q)
  const hits = exact.length ? exact : groups.filter((g) => norm(g.name).includes(q) || norm(g.projectName ?? "").includes(q))
  if (!hits.length) throw new Error(`No encontré el grupo «${query}» entre los grupos del número de los agentes${allowed ? " a los que tienes acceso" : ""}. Llama grupos_whatsapp sin grupo para ver la lista.`)
  if (hits.length > 1) throw new Error(`«${query}» coincide con varios grupos: ${hits.map((h) => `«${h.name}»`).join(", ")}. Sé más específico.`)
  return hits[0]
}

// ── Mensajes ──────────────────────────────────────────────────────

export async function groupMessages(chatId: string, sinceIso: string, limit = 1000): Promise<GroupMessage[]> {
  const { data } = await db()
    .from("agent_wa_messages")
    .select("id, wa_msg_id, direction, sender_jid, sender_name, body, media_kind, media_path, media_mime, transcript, sent_at, agent:agents(name)")
    .eq("chat_id", chatId)
    .gte("sent_at", sinceIso)
    .order("sent_at", { ascending: false })
    .limit(limit)
  // Quién pidió cada mensaje que Arturo mandó por encargo (mensaje_por_arturo).
  const outIds = (data ?? []).filter((m) => m.direction === "out").map((m) => m.wa_msg_id as string)
  const requestedBy = new Map<string, string>()
  if (outIds.length) {
    const { data: sent } = await db().from("agent_wa_outbox").select("wa_msg_id, requester:profiles!requested_by(full_name)")
      .eq("chat_id", chatId).not("requested_by", "is", null).in("wa_msg_id", outIds.slice(0, 300))
    for (const r of sent ?? []) {
      const name = (r.requester as unknown as { full_name: string | null } | null)?.full_name
      if (r.wa_msg_id && name) requestedBy.set(r.wa_msg_id as string, name)
    }
  }
  return (data ?? []).reverse().map((m) => {
    const agent = (m.agent as unknown as { name: string } | null)?.name
    const phone = typeof m.sender_jid === "string" ? m.sender_jid.split("@")[0].split(":")[0] : ""
    const asked = requestedBy.get(m.wa_msg_id as string)
    // Lo que sale del número sin agente es Arturo (el Watcher/puente).
    const sender = m.direction === "out"
      ? `${agent ?? "Arturo"} (agente${asked ? `, a pedido de ${asked}` : ""})`
      : (m.sender_name as string | null) || (phone ? `+${phone}` : "Contacto")
    return {
      id: m.id as string,
      waMsgId: m.wa_msg_id as string,
      direction: m.direction as "in" | "out",
      sender,
      body: (m.body as string) ?? "",
      mediaKind: (m.media_kind as string | null) ?? null,
      mediaPath: (m.media_path as string | null) ?? null,
      mediaMime: (m.media_mime as string | null) ?? null,
      transcript: (m.transcript as string | null) ?? null,
      sentAt: m.sent_at as string,
    }
  })
}

// Notas de voz e imágenes: las que tienen archivo y aún no tienen texto.
const READABLE = new Set(["nota_de_voz", "imagen"])
export const needsText = (m: GroupMessage) => READABLE.has(m.mediaKind ?? "") && !!m.mediaPath && !m.transcript

// Transcribe las notas de voz y describe las imágenes que aún no tienen texto
// (máximo MAX_TRANSCRIBE por llamada, las más recientes primero) y guarda el
// resultado.
export async function ensureTranscripts(messages: GroupMessage[], table: "agent_wa_messages" | "agent_wa_direct" = "agent_wa_messages"): Promise<{ done: number; left: number; errors: string[] }> {
  const pending = messages.filter(needsText)
  const batch = pending.slice(-MAX_TRANSCRIBE)
  const errors: string[] = []
  let done = 0
  await Promise.all(batch.map(async (m) => {
    const isImage = m.mediaKind === "imagen"
    try {
      const { data, error } = await db().storage.from(BUCKET).download(m.mediaPath!)
      if (error || !data) throw new Error(error?.message ?? "no se pudo descargar el archivo")
      const base64 = Buffer.from(await data.arrayBuffer()).toString("base64")
      const text = isImage
        ? await describeImage({ base64, mime: m.mediaMime ?? "image/jpeg" })
        : await transcribe({ base64, mime: m.mediaMime ?? "audio/ogg" }, "watcher.transcribir")
      m.transcript = text.slice(0, 8000)
      await db().from(table).update({ transcript: m.transcript }).eq("id", m.id)
      done++
    } catch (e) {
      errors.push(`${isImage ? "Imagen" : "Nota de voz"} de ${m.sender} (${fmtAt(m.sentAt)}): ${e instanceof Error ? e.message : String(e)}`)
    }
  }))
  return { done, left: pending.length - batch.length, errors }
}

// Cuerpo legible de un mensaje (texto, tipo de archivo, transcripción o
// descripción de la imagen).
export function messageBody(m: GroupMessage): string {
  const label = m.mediaKind === "nota_de_voz" ? "nota de voz" : m.mediaKind
  const media = m.mediaKind && READABLE.has(m.mediaKind)
    ? m.transcript
      ? m.mediaKind === "imagen" ? `[imagen: ${m.transcript}]` : `[nota de voz] ${m.transcript}`
      : m.mediaPath ? `[${label} sin ${m.mediaKind === "imagen" ? "describir" : "transcribir"}]` : `[${label}: no se descargó]`
    : m.mediaKind ? `[${m.mediaKind}]` : null
  return [media, m.body].filter(Boolean).join(" ") || "[mensaje sin texto]"
}

export function messageLine(m: GroupMessage): string {
  return `[${fmtAt(m.sentAt)}] ${m.sender}: ${messageBody(m)}`
}

// msg_id ya revisados (whatsapp_messages) de una lista de mensajes.
async function reviewedIds(chatId: string, messages: GroupMessage[]): Promise<Set<string>> {
  const ids = messages.map((m) => m.waMsgId)
  const out = new Set<string>()
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await db().from("whatsapp_messages").select("msg_id").eq("chat_id", chatId).in("msg_id", ids.slice(i, i + 150))
    for (const r of data ?? []) out.add(r.msg_id as string)
  }
  return out
}

export interface GroupStatus {
  group: AgentGroup
  total: number
  unreviewed: number
  voicePending: number
  last: GroupMessage | null
}

// Resumen por grupo: cuántos mensajes hay en el periodo y cuántos no se han revisado.
export async function groupStatus(group: AgentGroup, sinceIso: string): Promise<GroupStatus> {
  const messages = await groupMessages(group.id, sinceIso)
  const reviewed = await reviewedIds(group.id, messages)
  return {
    group,
    total: messages.length,
    unreviewed: messages.filter((m) => !reviewed.has(m.waMsgId)).length,
    voicePending: messages.filter(needsText).length,
    last: messages.at(-1) ?? null,
  }
}

// ── Revisión (el análisis del piloto) ─────────────────────────────

export interface ReviewOutcome {
  group: AgentGroup
  reviewed: number
  left: number
  skipped: string | null
  transcribeErrors: string[]
  result: InboxResult | null
}

// Corre processInbox sobre lo que no se ha revisado del grupo. Todo lo que
// proponga queda para aprobar (autoCreate: false), sin importar el
// Autopiloto del chat: el Watcher nunca crea nada solo.
export async function reviewAgentGroup(profileId: string, group: AgentGroup): Promise<ReviewOutcome> {
  const base = { group, reviewed: 0, left: 0, transcribeErrors: [] as string[], result: null }
  if (group.kind === "otro") return { ...base, skipped: "el grupo está marcado como «Otro» (el piloto no lo procesa)" }
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000).toISOString()
  const messages = await groupMessages(group.id, since)
  const reviewed = await reviewedIds(group.id, messages)
  const fresh = messages.filter((m) => !reviewed.has(m.waMsgId))
  if (!fresh.length) return { ...base, skipped: "no hay mensajes nuevos desde la última revisión" }
  const batch = fresh.slice(0, MAX_NEW_PER_REVIEW)
  const context = messages.filter((m) => reviewed.has(m.waMsgId) && m.sentAt <= batch[0].sentAt).slice(-CONTEXT_MESSAGES)
  const { errors: transcribeErrors } = await ensureTranscripts(batch)

  const toInbox = (m: GroupMessage, isContext: boolean): InboxMessage => ({
    id: m.waMsgId,
    mine: false, // "(yo)" en el piloto es quien procesa; aquí cada quien va con su nombre
    sender: m.sender,
    at: fmtAt(m.sentAt),
    text: messageBody(m),
    context: isContext,
  })
  const result = await processInbox(profileId, group.jid, [...context.map((m) => toInbox(m, true)), ...batch.map((m) => toInbox(m, false))], {
    isGroup: true,
    review: null,
    autoCreate: false,
    source: "watcher",
  })
  return { group, reviewed: batch.length, left: fresh.length - batch.length, skipped: null, transcribeErrors, result }
}
