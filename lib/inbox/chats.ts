// Piloto de WhatsApp: configuración de cada chat (su tipo: cliente,
// prospecto, equipo, proveedor u otro, y lo de cada tipo), su estado (pasos
// por aprobar, tareas terminadas sin avisar al cliente, ficha de ventas) y
// actividad en el dashboard, más el resumen diario por Telegram. Tablas
// whatsapp_chats / whatsapp_items (migraciones 135-137 y 139). Ver
// docs/agent-guides/piloto-whatsapp.md.
//
// SIN "use server": usa el cliente admin. Lo llaman las rutas
// app/api/extension/inbox/* (después de withExtensionAuth) y el cron diario.

import { createAdminClient } from "@/lib/supabase/admin"
import { notify } from "@/lib/notifications/notify"
import { ExtensionError } from "@/lib/ad-lab/extension"
import { anthropicClient } from "@/lib/api-costs/log"

export type InboxMode = "auto" | "bitacora" | "tareas"
const MODES: InboxMode[] = ["auto", "bitacora", "tareas"]

// Qué es el chat para el negocio. Decide qué propone el piloto.
export type ChatKind = "cliente" | "prospecto" | "equipo" | "proveedor" | "otro"
export const CHAT_KINDS: ChatKind[] = ["cliente", "prospecto", "equipo", "proveedor", "otro"]
export const KIND_NAME: Record<ChatKind, string> = { cliente: "Cliente", prospecto: "Prospecto", equipo: "Equipo", proveedor: "Proveedor", otro: "Otro" }

// Embudo de un prospecto. "propuesta" = hay que hacerle propuesta (vive en el
// hub de cotizaciones); lo que pasa después (enviada, ganada, perdida) se lee
// del lead ligado.
export type SalesStage = "nuevo" | "conversando" | "propuesta" | "negociacion" | "ganado" | "perdido"
export const STAGES: { key: SalesStage; label: string }[] = [
  { key: "nuevo", label: "Nuevo" },
  { key: "conversando", label: "Conversando" },
  { key: "propuesta", label: "Propuesta" },
  { key: "negociacion", label: "Negociación" },
  { key: "ganado", label: "Ganado" },
  { key: "perdido", label: "Perdido" },
]
const STAGE_KEYS = STAGES.map((s) => s.key)
export interface ProspectData { negocio?: string; necesidad?: string; presupuesto?: string; origen?: string }
const PROSPECT_FIELDS = ["negocio", "necesidad", "presupuesto", "origen"] as const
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
  kind: ChatKind
  stage: SalesStage | null
  prospect: ProspectData
  nextStep: string | null
  followUpAt: string | null
  quoteLeadId: string | null
  lastInAt: string | null
  lastOutAt: string | null
}

interface ChatRow {
  id: string; jid: string; name: string; is_group: boolean; project_id: string | null; mode: string
  default_assignee_id: string | null; auto_create: boolean; auto_process: boolean
  client_context?: string | null
  kind?: string | null; stage?: string | null; prospect?: unknown; next_step?: string | null
  follow_up_at?: string | null; quote_lead_id?: string | null; last_in_at?: string | null; last_out_at?: string | null
}

const toConfig = (r: ChatRow): ChatConfig => ({
  id: r.id, jid: r.jid, name: r.name, isGroup: r.is_group, projectId: r.project_id,
  mode: MODES.includes(r.mode as InboxMode) ? (r.mode as InboxMode) : "auto",
  defaultAssigneeId: r.default_assignee_id, autoCreate: r.auto_create, autoProcess: r.auto_process,
  clientContext: r.client_context?.trim() || null,
  kind: CHAT_KINDS.includes(r.kind as ChatKind) ? (r.kind as ChatKind) : "cliente",
  stage: STAGE_KEYS.includes(r.stage as SalesStage) ? (r.stage as SalesStage) : null,
  prospect: cleanProspect(r.prospect),
  nextStep: r.next_step?.trim() || null,
  followUpAt: r.follow_up_at ?? null,
  quoteLeadId: r.quote_lead_id ?? null,
  lastInAt: r.last_in_at ?? null,
  lastOutAt: r.last_out_at ?? null,
})

function cleanProspect(v: unknown): ProspectData {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>
  const out: ProspectData = {}
  for (const k of PROSPECT_FIELDS) if (typeof o[k] === "string" && (o[k] as string).trim()) out[k] = (o[k] as string).trim().slice(0, 500)
  return out
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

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
  const { data } = await createAdminClient().from("whatsapp_chats").select("jid, name, kind").order("name")
  return (data ?? []).map((c) => ({ jid: c.jid as string, name: c.name as string, kind: (c.kind as ChatKind | null) ?? "cliente" }))
}

export async function upsertChat(profileId: string, raw: Record<string, unknown>): Promise<ChatConfig> {
  const jid = parseJid(raw.jid)
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 200) : ""
  if (!name) throw new ExtensionError("Falta el nombre del chat")
  const uuid = (v: unknown) => (typeof v === "string" && UUID_RE.test(v) ? v : null)
  const kind = CHAT_KINDS.includes(raw.kind as ChatKind) ? (raw.kind as ChatKind) : "cliente"
  // Ficha de ventas: solo se toca lo que llega (y solo en prospectos).
  const sales: Record<string, unknown> = {}
  if (kind === "prospecto") {
    if ("stage" in raw) sales.stage = STAGE_KEYS.includes(raw.stage as SalesStage) ? raw.stage : "nuevo"
    if ("prospect" in raw) sales.prospect = cleanProspect(raw.prospect)
    if ("nextStep" in raw) sales.next_step = typeof raw.nextStep === "string" ? raw.nextStep.trim().slice(0, 500) || null : null
    if (typeof raw.quoteLeadId === "string" && UUID_RE.test(raw.quoteLeadId)) sales.quote_lead_id = raw.quoteLeadId
    if ("followUpAt" in raw) sales.follow_up_at = typeof raw.followUpAt === "string" && DATE_RE.test(raw.followUpAt) ? raw.followUpAt : null
  }
  const row: Record<string, unknown> = {
    kind,
    ...sales,
    jid,
    name,
    is_group: raw.isGroup === true || jid.endsWith("@g.us"),
    project_id: uuid(raw.projectId),
    mode: MODES.includes(raw.mode as InboxMode) ? raw.mode : "auto",
    default_assignee_id: uuid(raw.defaultAssigneeId),
    auto_create: raw.autoCreate === true, // autopiloto: apagado salvo que se encienda
    auto_process: false, // «procesar al abrir» se quitó en v0.10
    // Solo se toca si llega (la migración de la config vieja no lo manda).
    ...(typeof raw.clientContext === "string" ? { client_context: raw.clientContext.trim().slice(0, 4000) || null } : {}),
    updated_at: new Date().toISOString(),
  }
  const admin = createAdminClient()
  const existing = await getChat(jid)
  if (kind === "prospecto" && !existing?.stage && !("stage" in sales)) row.stage = "nuevo"
  const { data, error } = existing
    ? await admin.from("whatsapp_chats").update(row).eq("id", existing.id).select("*").single()
    : await admin.from("whatsapp_chats").insert({ ...row, created_by: profileId }).select("*").single()
  if (error) throw new Error(error.message)
  return toConfig(data as ChatRow)
}

// Al abrir un chat: su configuración, lo que espera aprobación y las tareas
// terminadas de las que el cliente todavía no se entera.
const KIND_LABEL: Record<string, string> = { tarea: "Tarea", nota_proyecto: "Nota en bitácora", actualizar_tarea: "Actualizar tarea", completar_tarea: "Completar tarea", prospecto: "Ficha del prospecto", propuesta: "Propuesta al hub" }
const STATUS_LABEL: Record<string, string> = { pending: "por aprobar", done: "hecho", discarded: "descartado", error: "con error" }

export async function getChatState(jid: string) {
  const chat = await getChat(jid)
  if (!chat) return { config: null, pending: [], notices: [], used: [], runs: {}, lead: null, stageLabel: null }
  const admin = createAdminClient()
  const { data: lead } = chat.quoteLeadId
    ? await admin.from("quote_leads").select("id, status").eq("id", chat.quoteLeadId).maybeSingle()
    : { data: null }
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
    lead: lead ? { id: lead.id as string, status: lead.status as string, label: LEAD_LABEL[lead.status as string] ?? (lead.status as string) } : null,
    stageLabel: chat.kind === "prospecto" ? stageLabel(chat, (lead?.status as string | undefined) ?? null) : null,
  }
}

// ── Ventas (prospectos) ───────────────────────────────────────────

// Estado del lead en el hub de cotizaciones, en palabras del piloto.
export const LEAD_LABEL: Record<string, string> = {
  nuevo: "Propuesta por hacer", lista: "Propuesta por hacer", generando: "Propuesta generándose", error: "Propuesta con error",
  generada: "Propuesta lista sin enviar", enviada: "Propuesta enviada", ganada: "Ganado", perdida: "Perdido",
}
export function effectiveStage(chat: Pick<ChatConfig, "stage">, leadStatus: string | null): SalesStage {
  if (leadStatus === "ganada") return "ganado"
  if (leadStatus === "perdida") return "perdido"
  return chat.stage ?? "nuevo"
}
// Etapa a mostrar (el estado de la propuesta en el hub se muestra aparte).
export function stageLabel(chat: Pick<ChatConfig, "stage">, leadStatus: string | null): string {
  const st = effectiveStage(chat, leadStatus)
  return STAGES.find((s) => s.key === st)?.label ?? "Nuevo"
}

export interface SalesPatch { etapa?: string | null; negocio?: string | null; necesidad?: string | null; presupuesto?: string | null; siguientePaso?: string | null; fechaSeguimiento?: string | null }

// Lo que la IA (o quien aprueba) cambió de la ficha del prospecto. Solo pisa lo que trae.
export async function applySales(chat: ChatConfig, patch: SalesPatch): Promise<string> {
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() }
  const changes: string[] = []
  if (patch.etapa && STAGE_KEYS.includes(patch.etapa as SalesStage) && patch.etapa !== chat.stage) {
    row.stage = patch.etapa
    changes.push(`etapa: ${STAGES.find((x) => x.key === patch.etapa)?.label}`)
  }
  const prospect = { ...chat.prospect }
  for (const k of ["negocio", "necesidad", "presupuesto"] as const) {
    const v = patch[k]?.trim()
    if (v && v !== prospect[k]) { prospect[k] = v.slice(0, 500); changes.push(k) }
  }
  row.prospect = prospect
  if (patch.siguientePaso?.trim()) { row.next_step = patch.siguientePaso.trim().slice(0, 500); changes.push("siguiente paso") }
  if (patch.fechaSeguimiento && DATE_RE.test(patch.fechaSeguimiento)) { row.follow_up_at = patch.fechaSeguimiento; changes.push(`seguimiento ${patch.fechaSeguimiento}`) }
  if (!chat.stage && !row.stage) row.stage = "conversando"
  const { error } = await createAdminClient().from("whatsapp_chats").update(row).eq("id", chat.id)
  if (error) throw new Error(error.message)
  return changes.length ? `Ficha del prospecto: ${changes.join(", ")}` : "Ficha del prospecto sin cambios"
}

// Manda el prospecto al hub de cotizaciones (quote_leads, source 'whatsapp')
// para que la propuesta no se olvide. Si ya tiene un lead abierto, le agrega
// lo nuevo a sus notas.
export async function sendToQuotes(chat: ChatConfig, input: { nombre?: string | null; empresa?: string | null; giro?: string | null; necesidad?: string | null; presupuesto?: string | null; notas?: string | null }): Promise<string> {
  const admin = createAdminClient()
  const day = new Date().toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" })
  const note = [input.notas?.trim(), `— Desde WhatsApp («${chat.name}», ${day})`].filter(Boolean).join("\n")
  if (chat.quoteLeadId) {
    const { data: lead } = await admin.from("quote_leads").select("id, status, notes").eq("id", chat.quoteLeadId).maybeSingle()
    if (lead && !["ganada", "perdida"].includes(lead.status as string)) {
      await admin.from("quote_leads").update({ notes: [lead.notes, note].filter(Boolean).join("\n\n"), updated_at: new Date().toISOString() }).eq("id", lead.id)
      await admin.from("whatsapp_chats").update({ stage: "propuesta" }).eq("id", chat.id)
      return "Ya estaba en cotizaciones: se agregó lo nuevo a sus notas"
    }
  }
  const { data, error } = await admin.from("quote_leads").insert({
    source: "whatsapp",
    name: input.nombre?.trim() || chat.name,
    company: input.empresa?.trim() || chat.prospect.negocio || null,
    giro: input.giro?.trim() || null,
    problem: input.necesidad?.trim() || chat.prospect.necesidad || null,
    investment: input.presupuesto?.trim() || chat.prospect.presupuesto || null,
    notes: note,
    status: "nuevo",
  }).select("id").single()
  if (error) throw new Error(error.message)
  await admin.from("whatsapp_chats").update({ quote_lead_id: data.id, stage: "propuesta", updated_at: new Date().toISOString() }).eq("id", chat.id)
  return "Enviado al hub de cotizaciones (propuesta por hacer)"
}

// Último mensaje del contacto / mío que vio la extensión al abrir el chat
// (para la bandeja: quién espera respuesta, qué prospecto se enfrió).
export async function recordActivity(jid: string, raw: unknown) {
  const chat = await getChat(jid)
  if (!chat) return { ok: false }
  const a = (raw ?? {}) as { lastIn?: unknown; lastOut?: unknown }
  const iso = (v: unknown) => {
    if (typeof v !== "string") return null
    const t = Date.parse(v)
    return Number.isFinite(t) && t <= Date.now() + 3600_000 ? new Date(t).toISOString() : null
  }
  const row: Record<string, string> = {}
  const lastIn = iso(a.lastIn), lastOut = iso(a.lastOut)
  if (lastIn && (!chat.lastInAt || lastIn > chat.lastInAt)) row.last_in_at = lastIn
  if (lastOut && (!chat.lastOutAt || lastOut > chat.lastOutAt)) row.last_out_at = lastOut
  if (Object.keys(row).length) await createAdminClient().from("whatsapp_chats").update(row).eq("id", chat.id)
  return { ok: true }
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
  const res = await anthropicClient({ feature: "whatsapp.aviso" }, { apiKey }).messages.create({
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
    admin.from("whatsapp_chats").select("id, name, kind, stage, follow_up_at, next_step, last_in_at, last_out_at, created_by, quote_lead_id"),
  ])
  // Prospectos: seguimientos que tocan hoy (o vencidos) y los que esperan respuesta hace más de un día.
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" })
  const leadIds = (chats ?? []).map((c) => c.quote_lead_id as string | null).filter(Boolean) as string[]
  const { data: leads } = leadIds.length ? await admin.from("quote_leads").select("id, status").in("id", leadIds) : { data: [] }
  const openProspects = (chats ?? []).filter((c) => c.kind === "prospecto" &&
    !["ganado", "perdido"].includes(effectiveStage({ stage: c.stage as SalesStage | null }, ((leads ?? []).find((l) => l.id === c.quote_lead_id)?.status as string | undefined) ?? null)))
  const dueProspects = openProspects.filter((c) => c.follow_up_at && (c.follow_up_at as string) <= today)
  const waitingProspects = openProspects.filter((c) => c.last_in_at && (!c.last_out_at || (c.last_in_at as string) > (c.last_out_at as string)) && (c.last_in_at as string) < since)
  const chatName = (id: string) => (chats ?? []).find((c) => c.id === id)?.name ?? "chat"
  const noticeTaskIds = [...new Set((noticeRows ?? []).map((n) => n.task_id as string))]
  const { data: doneTasks } = noticeTaskIds.length
    ? await admin.from("tasks").select("id").in("id", noticeTaskIds).eq("status", "Done")
    : { data: [] }
  const doneSet = new Set((doneTasks ?? []).map((t) => t.id as string))

  const people = new Set([...(done ?? []), ...(pending ?? []), ...(noticeRows ?? []), ...dueProspects, ...waitingProspects].map((r) => r.created_by as string | null).filter(Boolean) as string[])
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
      mine(dueProspects).length ? `📅 Seguimientos de prospectos para hoy: ${mine(dueProspects).map((c) => `${c.name}${c.next_step ? ` (${c.next_step})` : ""}`).join(", ")}` : "",
      mine(waitingProspects).length ? `💬 Prospectos esperando tu respuesta: ${mine(waitingProspects).map((c) => c.name).join(", ")}` : "",
    ]
    if (!parts.some(Boolean)) continue
    const text = [
      "🤖 *Piloto de WhatsApp* — últimas 24 h",
      parts[0] ? `✅ ${parts[0]}` : "",
      parts[1],
      parts[2],
      parts[3],
      parts[4],
      parts.slice(1).some(Boolean) ? "Ábrelos en WhatsApp Web → 📥 Bandeja del piloto." : "",
    ].filter(Boolean).join("\n")
    await notify(profileId, "whatsapp_digest", { text })
    sent++
  }
  return { sent }
}
