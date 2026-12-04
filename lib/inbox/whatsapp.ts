// Piloto de WhatsApp: backend de la parte de WhatsApp Web de la extensión
// (extension/content/whatsapp*.js). Recibe mensajes de un chat (texto y
// notas de voz), transcribe los audios, decide los siguientes pasos según el
// modo elegido para ese chat y crea lo que es seguro; lo dudoso regresa a la
// extensión para que se apruebe a mano. Ver docs/agent-guides/piloto-whatsapp.md.
//
// SIN "use server" a propósito: usa el cliente admin y APIs de pago. Solo lo
// llaman las rutas app/api/extension/inbox/*, después de withExtensionAuth.

import Anthropic from "@anthropic-ai/sdk"
import { createAdminClient } from "@/lib/supabase/admin"
import { createTask } from "@/lib/actions/tasks"
import { addLogEntry } from "@/lib/actions/projects"
import { getProjectContext, contextBlock } from "@/lib/project-context"
import { findByName } from "@/lib/telegram-bot/match"
import { ExtensionError } from "@/lib/ad-lab/extension"

// ── Tipos que viajan entre la extensión y el servidor ─────────────

export type InboxMode = "auto" | "bitacora" | "tareas"

export interface InboxConfig {
  projectId: string | null        // proyecto al que pertenece el chat
  mode: InboxMode
  defaultAssigneeId: string | null // a quién van las tareas sin responsable explícito
  autoCreate: boolean              // crear solo lo seguro sin preguntar
}

export interface InboxMessage {
  id: string
  mine: boolean
  sender: string
  at: string | null
  text?: string
  audio?: { base64: string; mime: string }
}

export interface InboxItem {
  tipo: "tarea" | "nota_proyecto"
  titulo: string | null
  descripcion: string | null
  projectId: string | null
  assigneeId: string | null
  fecha: string | null
  duda: string | null
}

export interface InboxResult {
  transcripts: { id: string; text: string }[]
  resumen: string
  respuestaSugerida: string | null
  created: (InboxItem & { label: string })[]
  pending: InboxItem[]
  errors: string[]
}

const MAX_MESSAGES = 40
const MAX_AUDIO_B64 = 4_000_000 // ~3 MB de audio por envío (WhatsApp: ~1 min ≈ 100 KB)
const MODES: InboxMode[] = ["auto", "bitacora", "tareas"]
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// ── Validación de lo que manda la extensión ───────────────────────

const str = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : "")
const uuidOrNull = (v: unknown) => (typeof v === "string" && UUID_RE.test(v) ? v : null)

export function parseConfig(raw: unknown): InboxConfig {
  const c = (raw ?? {}) as Record<string, unknown>
  return {
    projectId: uuidOrNull(c.projectId),
    mode: MODES.includes(c.mode as InboxMode) ? (c.mode as InboxMode) : "auto",
    defaultAssigneeId: uuidOrNull(c.defaultAssigneeId),
    autoCreate: c.autoCreate !== false,
  }
}

export function parseMessages(raw: unknown): InboxMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ExtensionError("No llegaron mensajes")
  if (raw.length > MAX_MESSAGES) throw new ExtensionError(`Máximo ${MAX_MESSAGES} mensajes por envío`)
  let audioSize = 0
  const out = raw.map((r, i) => {
    const m = (r ?? {}) as Record<string, unknown>
    const a = m.audio as { base64?: unknown; mime?: unknown } | undefined
    const audio = a && typeof a.base64 === "string" && a.base64
      ? { base64: a.base64, mime: /^audio\/[\w.+-]+$/.test(str(a.mime, 60).split(";")[0]) ? str(a.mime, 60).split(";")[0] : "audio/ogg" }
      : undefined
    audioSize += audio?.base64.length ?? 0
    return { id: str(m.id, 200) || `m${i}`, mine: m.mine === true, sender: str(m.sender, 120), at: str(m.at, 60) || null, text: str(m.text) || undefined, audio }
  })
  if (audioSize > MAX_AUDIO_B64) throw new ExtensionError("Demasiado audio en un solo envío: procesa menos notas de voz a la vez")
  if (!out.some((m) => m.text || m.audio)) throw new ExtensionError("Los mensajes llegaron vacíos")
  return out
}

export function parseItems(raw: unknown): InboxItem[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ExtensionError("No hay nada que crear")
  if (raw.length > 20) throw new ExtensionError("Máximo 20 elementos por envío")
  return raw.map((r) => {
    const it = (r ?? {}) as Record<string, unknown>
    const tipo = it.tipo === "nota_proyecto" ? "nota_proyecto" as const : "tarea" as const
    const item: InboxItem = {
      tipo,
      titulo: str(it.titulo, 300).trim() || null,
      descripcion: str(it.descripcion, 6000).trim() || null,
      projectId: uuidOrNull(it.projectId),
      assigneeId: uuidOrNull(it.assigneeId),
      fecha: DATE_RE.test(str(it.fecha, 10)) ? str(it.fecha, 10) : null,
      duda: null,
    }
    if (tipo === "tarea" && !item.titulo) throw new ExtensionError("Una tarea no tiene título")
    if (tipo === "nota_proyecto" && (!item.descripcion || !item.projectId)) throw new ExtensionError("Una nota de bitácora necesita texto y proyecto")
    return item
  })
}

// ── Datos para los selectores de la extensión ─────────────────────

export async function getInboxOptions(profileId: string) {
  const admin = createAdminClient()
  const [{ data: projects }, { data: people }, { data: me }] = await Promise.all([
    admin.from("projects").select("id, name").eq("status", "Active").order("name"),
    admin.from("profiles").select("id, full_name").order("full_name"),
    admin.from("profiles").select("id, full_name, email").eq("id", profileId).maybeSingle(),
  ])
  return {
    me: { id: profileId, name: (me?.full_name as string | null) ?? (me?.email as string | null) ?? "" },
    projects: (projects ?? []).map((p) => ({ id: p.id as string, name: p.name as string })),
    people: (people ?? []).filter((p) => p.full_name).map((p) => ({ id: p.id as string, name: p.full_name as string })),
  }
}

// ── Transcripción (Gemini, audio en línea) ────────────────────────

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models"
const GEMINI_MODELS = [process.env.GEMINI_MODEL, "gemini-3.8-flash", "gemini-flash-latest", "gemini-3-flash-preview"]
  .filter((m, i, a): m is string => !!m && a.indexOf(m) === i)

async function transcribe(audio: { base64: string; mime: string }): Promise<string> {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new Error("Falta GEMINI_API_KEY en el servidor")
  let lastError = "sin respuesta"
  for (const model of GEMINI_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`${GEMINI}/${model}:generateContent?key=${key}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(90_000),
        body: JSON.stringify({
          contents: [{
            parts: [
              { inline_data: { mime_type: audio.mime, data: audio.base64 } },
              { text: "Transcribe esta nota de voz palabra por palabra, en el idioma en que se habla. Responde solo con la transcripción, sin comentarios. Si no se entiende nada, responde exactamente: (inaudible)" },
            ],
          }],
        }),
      }).catch((e) => { lastError = e instanceof Error ? e.message : String(e); return null })
      if (!res) break
      const j = await res.json().catch(() => null)
      if (res.ok) {
        const text = (j?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("").trim()
        if (text) return text
        lastError = `Gemini (${model}) respondió vacío`
        break
      }
      lastError = `Gemini (${model}) ${res.status}: ${j?.error?.message ?? "error"}`
      if (![429, 500, 503].includes(res.status)) break // modelo no disponible → siguiente
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)))
    }
  }
  throw new Error(`No se pudo transcribir una nota de voz: ${lastError}`)
}

// ── Interpretación (Claude) ───────────────────────────────────────

interface RawStep {
  tipo: "tarea" | "nota_proyecto"
  titulo?: string
  descripcion?: string
  proyecto?: string
  asignado?: string
  fecha?: string
  confianza?: "alta" | "baja"
  duda?: string
}

const STEPS_TOOL: Anthropic.Tool = {
  name: "decidir_pasos",
  description: "Decide qué hacer con los mensajes nuevos de un chat de WhatsApp de la agencia: tareas para el equipo y/o notas de bitácora, más un resumen y una respuesta sugerida.",
  input_schema: {
    type: "object",
    properties: {
      resumen: { type: "string", description: "1-2 líneas: qué pide o informa el contacto en estos mensajes." },
      respuesta_sugerida: { type: "string", description: "Respuesta corta para mandarle al contacto, en la voz de quien usa la extensión, solo si el contacto espera respuesta. Sin prometer fechas, precios ni entregables que no estén en la conversación. Vacío si no hace falta responder." },
      pasos: {
        type: "array",
        description: "Un elemento por cada cosa concreta que hay que hacer o dejar registrada. Vacío si los mensajes no piden nada (saludos, confirmaciones, algo ya resuelto en la misma conversación).",
        items: {
          type: "object",
          properties: {
            tipo: { type: "string", enum: ["tarea", "nota_proyecto"], description: "'tarea' = algo que alguien del equipo tiene que hacer. 'nota_proyecto' = información que el equipo debe conocer del proyecto (decisión, acuerdo, cambio, dato del cliente), no un pendiente." },
            titulo: { type: "string", description: "Solo tarea: verbo + objeto, máx. ~70 caracteres." },
            descripcion: { type: "string", description: "Tarea: contexto para quien la haga (qué pidió el contacto, para qué, datos concretos del chat: links, nombres, cantidades) y pasos numerados si tiene varias partes. Nota: el cuerpo de la nota. Solo hechos del chat; no inventes." },
            proyecto: { type: "string", description: "Solo si los mensajes hablan explícitamente de OTRO proyecto distinto al del chat: su nombre tal cual. Si no, vacío." },
            asignado: { type: "string", description: "Solo tarea: persona del equipo si se menciona explícitamente o si por su rol es obvio quién la hace. Vacío si no." },
            fecha: { type: "string", description: "Solo tarea: fecha límite YYYY-MM-DD si el chat la dice o se deduce sin dudas ('para el viernes')." },
            confianza: { type: "string", enum: ["alta", "baja"], description: "'alta' solo si está claro QUÉ hay que hacer y, para tareas, que realmente es un pendiente para el equipo. 'baja' si es ambiguo, si depende de algo que no se sabe, si podría ya estar resuelto, o si toca dinero, precios o el alcance del servicio." },
            duda: { type: "string", description: "Si confianza es 'baja': la pregunta concreta que hay que resolver antes de crearlo. Vacío si es 'alta'." },
          },
          required: ["tipo", "confianza"],
        },
      },
    },
    required: ["resumen", "pasos"],
  },
}

const MODE_RULES: Record<InboxMode, string> = {
  auto: "Modo del chat: DECIDIR. Puedes proponer tareas y notas de bitácora, lo que corresponda.",
  bitacora: "Modo del chat: BITÁCORA. Todo lo relevante va como 'nota_proyecto'; no propongas tareas.",
  tareas: "Modo del chat: TAREAS. Todo lo relevante va como 'tarea'; no propongas notas de bitácora.",
}

async function decideSteps(input: {
  chatName: string
  meName: string
  config: InboxConfig
  projectName: string | null
  projectContext: string
  defaultAssigneeName: string | null
  people: string[]
  transcriptLines: string[]
}): Promise<{ resumen: string; respuesta: string | null; pasos: RawStep[] }> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")
  const client = new Anthropic({ apiKey })
  const today = new Date().toISOString().slice(0, 10)

  const prompt = [
    `Fecha de hoy: ${today}.`,
    `Eres el piloto automático de ${input.meName || "el dueño"} en Alpha Marino (agencia de marketing). Leíste los mensajes nuevos de un chat de WhatsApp para que no tenga que atenderlos personalmente; tu trabajo es convertirlos en pasos para el equipo.`,
    `Chat: «${input.chatName}».`,
    input.projectName ? `Proyecto de este chat: ${input.projectName}.` : "Este chat no tiene proyecto ligado: las tareas quedan sin proyecto y no propongas notas de bitácora.",
    MODE_RULES[input.config.mode],
    input.defaultAssigneeName ? `Las tareas sin responsable explícito se le asignan a ${input.defaultAssigneeName}.` : "",
    `Equipo: ${input.people.join(", ") || "(sin datos)"}.`,
    "Reglas de las notas de bitácora: JAMÁS menciones lo que se le cobra al cliente (fee, precios, pauta pactada, pagos). Nada de líneas de relleno que no cambian una decisión. Sé específico: plataformas, herramientas, quién decide o aprueba, URLs reales. Si algo de dinero importa, que sea una tarea con confianza 'baja', no una nota.",
    "No repitas pendientes que la misma conversación ya muestra resueltos. Los mensajes marcados (yo) los escribió el usuario: úsalos como contexto (puede que ya haya respondido o delegado algo).",
    input.projectContext,
    "",
    "Mensajes nuevos (las notas de voz vienen transcritas):",
    '"""',
    ...input.transcriptLines,
    '"""',
  ].filter((l) => l !== "").join("\n")

  const response = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 4096,
    tools: [STEPS_TOOL],
    tool_choice: { type: "tool", name: "decidir_pasos" },
    messages: [{ role: "user", content: prompt }],
  })
  const toolUse = response.content.find((b) => b.type === "tool_use")
  if (!toolUse || toolUse.type !== "tool_use") throw new Error("No se pudieron interpretar los mensajes")
  const out = toolUse.input as { resumen?: string; respuesta_sugerida?: string; pasos?: RawStep[] }
  return { resumen: out.resumen ?? "", respuesta: out.respuesta_sugerida?.trim() || null, pasos: out.pasos ?? [] }
}

// ── Crear (tarea o nota) con las actions reales del dashboard ─────

async function createItem(item: InboxItem, profileId: string, chatName: string): Promise<string> {
  if (item.tipo === "nota_proyecto") {
    if (!item.projectId || !item.descripcion) throw new Error("La nota necesita proyecto y texto")
    await addLogEntry(item.projectId, item.descripcion, profileId, undefined, { category: "Cliente" })
    return "Nota en la bitácora"
  }
  const fd = new FormData()
  fd.set("title", item.titulo ?? "Pendiente de WhatsApp")
  fd.set("description", [item.descripcion, `— Desde WhatsApp («${chatName}»)`].filter(Boolean).join("\n\n"))
  if (item.projectId) fd.set("project_id", item.projectId)
  if (item.assigneeId) fd.set("assignee_id", item.assigneeId)
  if (item.fecha) fd.set("due_date", item.fecha)
  await createTask(fd, profileId)
  return "Tarea creada"
}

async function logRun(rawText: string, movements: Array<{ tipo: string; error?: string }>, errorMessage?: string) {
  const hasError = movements.some((m) => m.error) || !!errorMessage
  const status = errorMessage || (movements.length && movements.every((m) => m.error)) ? "error" : hasError ? "partial" : "ok"
  // Requiere la migración 134 (source 'whatsapp'); sin ella falla y solo se avisa en consola.
  const { error } = await createAdminClient().from("automation_logs").insert({
    source: "whatsapp", raw_text: rawText.slice(0, 20_000), movements, status, error_message: errorMessage ?? null,
  })
  if (error) console.error("[automation_logs] whatsapp:", error.message)
}

// ── Flujo principal ───────────────────────────────────────────────

export async function processInbox(profileId: string, chatName: string, config: InboxConfig, messages: InboxMessage[]): Promise<InboxResult> {
  const errors: string[] = []
  const { me, projects, people } = await getInboxOptions(profileId)
  const project = projects.find((p) => p.id === config.projectId) ?? null
  const defaultAssignee = people.find((p) => p.id === config.defaultAssigneeId) ?? null

  // 1. Transcribir las notas de voz (en paralelo; una que falle no tumba las demás).
  const transcripts: { id: string; text: string }[] = []
  await Promise.all(messages.map(async (m) => {
    if (!m.audio) return
    try {
      transcripts.push({ id: m.id, text: await transcribe(m.audio) })
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }))
  const lines = messages.map((m) => {
    const who = m.mine ? `${me.name || "Yo"} (yo)` : m.sender || "Contacto"
    const voice = transcripts.find((t) => t.id === m.id)?.text
    const body = [m.text, voice ? `[nota de voz] ${voice}` : m.audio ? "[nota de voz que no se pudo transcribir]" : null].filter(Boolean).join(" ")
    return `${m.at ? `[${m.at}] ` : ""}${who}: ${body}`
  })

  // 2. Decidir los pasos con el contexto del proyecto.
  const ctx = project ? contextBlock(await getProjectContext(project.id, { maxRecent: 8 })) : ""
  let decided: Awaited<ReturnType<typeof decideSteps>>
  try {
    decided = await decideSteps({
      chatName, meName: me.name, config, projectName: project?.name ?? null, projectContext: ctx,
      defaultAssigneeName: defaultAssignee?.name ?? null, people: people.map((p) => p.name), transcriptLines: lines,
    })
  } catch (e) {
    await logRun(lines.join("\n"), [], e instanceof Error ? e.message : "Error al interpretar")
    throw e
  }

  // 3. Resolver proyecto/persona y separar lo seguro de lo dudoso.
  const items = decided.pasos
    .filter((p) => (config.mode === "bitacora" ? p.tipo === "nota_proyecto" : config.mode === "tareas" ? p.tipo === "tarea" : true))
    .map((p) => {
      const otherProject = p.proyecto ? findByName(projects, p.proyecto) : null
      const projectId = otherProject?.id ?? project?.id ?? null
      const explicit = p.tipo === "tarea" && p.asignado ? findByName(people, p.asignado) : null
      const assigneeId = p.tipo === "tarea" ? explicit?.id ?? defaultAssignee?.id ?? null : null
      const dudas = [
        p.confianza !== "alta" ? p.duda?.trim() || "La IA no está segura de este paso." : null,
        p.proyecto && !otherProject ? `No encontré el proyecto «${p.proyecto}».` : null,
        p.asignado && !explicit ? `No encontré a «${p.asignado}» en el equipo.` : null,
        p.tipo === "nota_proyecto" && !projectId ? "La nota necesita un proyecto." : null,
        p.tipo === "tarea" && !assigneeId ? "Falta a quién asignarla." : null,
      ].filter(Boolean)
      const item: InboxItem = {
        tipo: p.tipo,
        titulo: p.titulo?.trim() || null,
        descripcion: p.descripcion?.trim() || null,
        projectId,
        assigneeId,
        fecha: p.fecha && DATE_RE.test(p.fecha) ? p.fecha : null,
        duda: dudas.length ? dudas.join(" ") : null,
      }
      return item
    })

  // 4. Crear lo seguro si el chat tiene "crear solo" activado.
  const created: InboxResult["created"] = []
  const pending: InboxItem[] = []
  const logged: Array<{ tipo: string; error?: string }> = []
  for (const item of items) {
    if (!config.autoCreate || item.duda) {
      pending.push(item)
      continue
    }
    try {
      created.push({ ...item, label: await createItem(item, profileId, chatName) })
      logged.push({ tipo: item.tipo })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      pending.push({ ...item, duda: `No se pudo crear: ${msg}` })
      logged.push({ tipo: item.tipo, error: msg })
    }
  }
  await logRun(`WhatsApp «${chatName}»\n${lines.join("\n")}`, logged)

  return { transcripts, resumen: decided.resumen, respuestaSugerida: decided.respuesta, created, pending, errors }
}

// Aprobar a mano lo que quedó pendiente (ya editado en la extensión).
export async function commitInboxItems(profileId: string, chatName: string, items: InboxItem[]) {
  const results: { ok: boolean; label: string }[] = []
  const logged: Array<{ tipo: string; error?: string }> = []
  for (const item of items) {
    try {
      results.push({ ok: true, label: await createItem(item, profileId, chatName) })
      logged.push({ tipo: item.tipo })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      results.push({ ok: false, label: msg })
      logged.push({ tipo: item.tipo, error: msg })
    }
  }
  await logRun(`WhatsApp «${chatName}» (aprobado a mano)`, logged)
  return { results }
}
