// Piloto de WhatsApp: configuración de cada chat y su estado (pasos por
// aprobar, tareas terminadas sin avisar al cliente) en el dashboard, más el
// resumen diario por Telegram. Tablas whatsapp_chats / whatsapp_items
// (migración 135). Ver docs/agent-guides/piloto-whatsapp.md.
//
// SIN "use server": usa el cliente admin. Lo llaman las rutas
// app/api/extension/inbox/* (después de withExtensionAuth) y el cron diario.

import Anthropic from "@anthropic-ai/sdk"
import { createAdminClient } from "@/lib/supabase/admin"
import { notify } from "@/lib/notifications/notify"
import { ExtensionError } from "@/lib/ad-lab/extension"

export type InboxMode = "auto" | "bitacora" | "tareas"
const MODES: InboxMode[] = ["auto", "bitacora", "tareas"]
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Identidad del chat: el jid de WhatsApp (5215512345678@c.us, 120363…@g.us,
// 1234…@lid) cuando la página lo expone, o "name:<nombre del chat>" en las
// versiones de WhatsApp Web que ya no lo ponen en el DOM (dic 2026).
const JID_RE = /^(?:[\w.-]{3,60}@(c\.us|g\.us|lid|s\.whatsapp\.net)|name:[^\n\r]{1,200})$/

export interface ChatConfig {
  id: string
  jid: string
  name: string
  isGroup: boolean
  projectId: string | null
  mode: InboxMode
  defaultAssigneeId: string | null
  autoCreate: boolean
  autoProcess: boolean
  clientContext: string | null
}

interface ChatRow {
  id: string; jid: string; name: string; is_group: boolean; project_id: string | null; mode: string
  default_assignee_id: string | null; auto_create: boolean; auto_process: boolean
  client_context?: string | null
}

const toConfig = (r: ChatRow): ChatConfig => ({
  id: r.id, jid: r.jid, name: r.name, isGroup: r.is_group, projectId: r.project_id,
  mode: MODES.includes(r.mode as InboxMode) ? (r.mode as InboxMode) : "auto",
  defaultAssigneeId: r.default_assignee_id, autoCreate: r.auto_create, autoProcess: r.auto_process,
  clientContext: r.client_context?.trim() || null,
})

export function parseJid(v: unknown): string {
  const jid = typeof v === "string" ? v.trim() : ""
  if (!JID_RE.test(jid)) throw new ExtensionError("Chat inválido (falta el id de WhatsApp)")
  return jid
}

export async function getChat(jid: string): Promise<ChatConfig | null> {
  const { data } = await createAdminClient().from("whatsapp_chats").select("*").eq("jid", jid).maybeSingle()
  return data ? toConfig(data as ChatRow) : null
}

export async function requireChat(jid: string): Promise<ChatConfig> {
  const chat = await getChat(jid)
  if (!chat) throw new ExtensionError("Este chat no está configurado en el piloto", 404)
  return chat
}

export async function listChats() {
  const { data } = await createAdminClient().from("whatsapp_chats").select("jid, name, auto_process").order("name")
  return (data ?? []).map((c) => ({ jid: c.jid as string, name: c.name as string, autoProcess: !!c.auto_process }))
}

export async function upsertChat(profileId: string, raw: Record<string, unknown>): Promise<ChatConfig> {
  const jid = parseJid(raw.jid)
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 200) : ""
  if (!name) throw new ExtensionError("Falta el nombre del chat")
  const uuid = (v: unknown) => (typeof v === "string" && UUID_RE.test(v) ? v : null)
  const row = {
    jid,
    name,
    is_group: raw.isGroup === true || jid.endsWith("@g.us"),
    project_id: uuid(raw.projectId),
    mode: MODES.includes(raw.mode as InboxMode) ? raw.mode : "auto",
    default_assignee_id: uuid(raw.defaultAssigneeId),
    auto_create: raw.autoCreate === true, // autopiloto: apagado salvo que se encienda
    auto_process: raw.autoProcess === true,
    // Solo se toca si llega (la migración de la config vieja no lo manda).
    ...(typeof raw.clientContext === "string" ? { client_context: raw.clientContext.trim().slice(0, 4000) || null } : {}),
    updated_at: new Date().toISOString(),
  }
  const admin = createAdminClient()
  const existing = await getChat(jid)
  const { data, error } = existing
    ? await admin.from("whatsapp_chats").update(row).eq("id", existing.id).select("*").single()
    : await admin.from("whatsapp_chats").insert({ ...row, created_by: profileId }).select("*").single()
  if (error) throw new Error(error.message)
  return toConfig(data as ChatRow)
}

// Al abrir un chat: su configuración, lo que espera aprobación y las tareas
// terminadas de las que el cliente todavía no se entera.
const KIND_LABEL: Record<string, string> = { tarea: "Tarea", nota_proyecto: "Nota en bitácora", actualizar_tarea: "Actualizar tarea", completar_tarea: "Completar tarea" }
const STATUS_LABEL: Record<string, string> = { pending: "por aprobar", done: "hecho", discarded: "descartado", error: "con error" }

export async function getChatState(jid: string) {
  const chat = await getChat(jid)
  if (!chat) return { config: null, pending: [], notices: [], used: [], runs: {} }
  const admin = createAdminClient()
  // Mensajes ya usados (los más recientes) y qué generó cada corrida.
  const { data: used } = await admin.from("whatsapp_messages").select("msg_id, transcript, run_id, processed_at")
    .eq("chat_id", chat.id).order("processed_at", { ascending: false }).limit(1500)
  const runIds = [...new Set((used ?? []).map((u) => u.run_id as string | null).filter(Boolean) as string[])].slice(0, 300)
  const { data: runItems } = runIds.length
    ? await admin.from("whatsapp_items").select("run_id, kind, status, payload").in("run_id", runIds)
    : { data: [] }
  const runs: Record<string, string[]> = {}
  for (const it of runItems ?? []) {
    const p = (it.payload ?? {}) as { titulo?: string | null; descripcion?: string | null; taskTitle?: string | null }
    const what = p.titulo || p.taskTitle || (p.descripcion ? p.descripcion.slice(0, 70) : "")
    ;(runs[it.run_id as string] ??= []).push(`${KIND_LABEL[it.kind as string] ?? it.kind}${what ? `: ${what}` : ""} (${STATUS_LABEL[it.status as string] ?? it.status})`)
  }
  const [{ data: pending }, { data: linked }] = await Promise.all([
    admin.from("whatsapp_items").select("id, kind, payload, duda, created_at")
      .eq("chat_id", chat.id).eq("status", "pending").order("created_at").limit(40),
    admin.from("whatsapp_items").select("task_id")
      .eq("chat_id", chat.id).eq("client_notice", "pending").not("task_id", "is", null),
  ])
  const taskIds = [...new Set((linked ?? []).map((l) => l.task_id as string))]
  let notices: { taskId: string; title: string; assignee: string | null; completedAt: string | null }[] = []
  if (taskIds.length) {
    const { data: tasks } = await admin.from("tasks").select("id, title, status, completed_at, assignee_id").in("id", taskIds).eq("status", "Done")
    const ids = (tasks ?? []).map((t) => t.assignee_id).filter(Boolean) as string[]
    const { data: people } = ids.length ? await admin.from("profiles").select("id, full_name").in("id", ids) : { data: [] }
    notices = (tasks ?? []).map((t) => ({
      taskId: t.id as string,
      title: t.title as string,
      assignee: (people ?? []).find((p) => p.id === t.assignee_id)?.full_name as string | null ?? null,
      completedAt: (t.completed_at as string | null) ?? null,
    }))
  }
  return {
    config: chat,
    pending: (pending ?? []).map((p) => ({ ...(p.payload as object), id: p.id as string, tipo: p.kind as string, duda: (p.duda as string | null) ?? null })),
    notices,
    used: (used ?? []).map((u) => ({ id: u.msg_id as string, transcript: (u.transcript as string | null) ?? null, run: (u.run_id as string | null) ?? null, at: u.processed_at as string })),
    runs,
  }
}

// ── Avisar al cliente que su tarea quedó ──────────────────────────

export async function draftClientNotice(jid: string, taskId: string): Promise<string> {
  const chat = await requireChat(jid)
  const admin = createAdminClient()
  const { data: task } = await admin.from("tasks").select("id, title, description, assignee_id").eq("id", taskId).maybeSingle()
  if (!task) throw new ExtensionError("No encontré la tarea", 404)
  const { data: who } = task.assignee_id
    ? await admin.from("profiles").select("full_name").eq("id", task.assignee_id).maybeSingle()
    : { data: null }
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")
  const res = await new Anthropic({ apiKey }).messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 400,
    messages: [{
      role: "user",
      content: [
        `Escribe un mensaje corto de WhatsApp (1-3 líneas, tono cercano y profesional, en español, sin firmar) para avisarle al cliente que ya quedó lo que pidió. Lo manda el dueño de la agencia Alpha Marino ${chat.isGroup ? "en el grupo" : "en el chat"} «${chat.name}».`,
        "No inventes links, fechas ni detalles que no estén abajo. No menciones dinero. Responde solo con el mensaje.",
        chat.clientContext ? `Contexto del cliente (cómo hablarle y qué sabe de lo técnico):\n${chat.clientContext}` : "",
        `Tarea terminada: ${task.title}`,
        who?.full_name ? `La hizo: ${who.full_name}` : "",
        task.description ? `Detalle interno (no lo copies, úsalo para entender qué se hizo):\n${String(task.description).slice(0, 1500)}` : "",
      ].filter(Boolean).join("\n"),
    }],
  })
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim()
  if (!text) throw new Error("No se pudo redactar el aviso")
  return text
}

export async function resolveClientNotice(jid: string, taskId: string, status: "sent" | "skipped") {
  const chat = await requireChat(jid)
  const { error } = await createAdminClient().from("whatsapp_items")
    .update({ client_notice: status }).eq("chat_id", chat.id).eq("task_id", taskId).eq("client_notice", "pending")
  if (error) throw new Error(error.message)
  return { ok: true }
}

// ── Resumen diario por Telegram (lo llama el cron de check-cycles) ─

export async function runWhatsappDigest() {
  const admin = createAdminClient()
  const since = new Date(Date.now() - 24 * 3600_000).toISOString()
  const [{ data: done }, { data: pending }, { data: noticeRows }, { data: chats }] = await Promise.all([
    admin.from("whatsapp_items").select("kind, created_by").eq("status", "done").gte("resolved_at", since),
    admin.from("whatsapp_items").select("chat_id, created_by").eq("status", "pending"),
    admin.from("whatsapp_items").select("chat_id, task_id, created_by").eq("client_notice", "pending").not("task_id", "is", null),
    admin.from("whatsapp_chats").select("id, name"),
  ])
  const chatName = (id: string) => (chats ?? []).find((c) => c.id === id)?.name ?? "chat"
  const noticeTaskIds = [...new Set((noticeRows ?? []).map((n) => n.task_id as string))]
  const { data: doneTasks } = noticeTaskIds.length
    ? await admin.from("tasks").select("id").in("id", noticeTaskIds).eq("status", "Done")
    : { data: [] }
  const doneSet = new Set((doneTasks ?? []).map((t) => t.id as string))

  const people = new Set([...(done ?? []), ...(pending ?? []), ...(noticeRows ?? [])].map((r) => r.created_by as string | null).filter(Boolean) as string[])
  let sent = 0
  for (const profileId of people) {
    const mine = <T extends { created_by: unknown }>(rows: T[] | null) => (rows ?? []).filter((r) => r.created_by === profileId)
    const count = (kind: string) => mine(done).filter((d) => d.kind === kind).length
    const byChat = (rows: { chat_id: unknown }[]) => {
      const m = new Map<string, number>()
      for (const r of rows) m.set(chatName(r.chat_id as string), (m.get(chatName(r.chat_id as string)) ?? 0) + 1)
      return [...m].map(([n, c]) => `${n} (${c})`).join(", ")
    }
    const myPending = mine(pending)
    const seen = new Set<string>()
    const myNotices = mine(noticeRows).filter((n) => doneSet.has(n.task_id as string) && !seen.has(n.task_id as string) && seen.add(n.task_id as string))
    const parts = [
      [count("tarea") && `${count("tarea")} tarea${count("tarea") === 1 ? "" : "s"} creada${count("tarea") === 1 ? "" : "s"}`,
        count("nota_proyecto") && `${count("nota_proyecto")} nota${count("nota_proyecto") === 1 ? "" : "s"} de bitácora`,
        count("actualizar_tarea") && `${count("actualizar_tarea")} tarea${count("actualizar_tarea") === 1 ? "" : "s"} actualizada${count("actualizar_tarea") === 1 ? "" : "s"}`,
        count("completar_tarea") && `${count("completar_tarea")} completada${count("completar_tarea") === 1 ? "" : "s"}`,
      ].filter(Boolean).join(", "),
      myPending.length ? `⏳ Esperan tu aprobación: ${myPending.length} — ${byChat(myPending)}` : "",
      myNotices.length ? `📣 Terminadas sin avisar al cliente: ${myNotices.length} — ${byChat(myNotices)}` : "",
    ]
    if (!parts.some(Boolean)) continue
    const text = [
      "🤖 *Piloto de WhatsApp* — últimas 24 h",
      parts[0] ? `✅ ${parts[0]}` : "",
      parts[1],
      parts[2],
      myPending.length || myNotices.length ? "Ábrelos en WhatsApp Web → 🤖 Piloto." : "",
    ].filter(Boolean).join("\n")
    await notify(profileId, "whatsapp_digest", { text })
    sent++
  }
  return { sent }
}
