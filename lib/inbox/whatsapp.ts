// Piloto de WhatsApp: backend de la parte de WhatsApp Web de la extensión
// (extension/content/whatsapp*.js). Recibe mensajes de un chat (texto y
// notas de voz), decide los siguientes pasos según la configuración del chat
// (whatsapp_chats) y crea lo seguro; lo dudoso queda en whatsapp_items para
// aprobarlo. Conoce las tareas del proyecto para no duplicarlas: puede
// agregarles lo nuevo o marcarlas como hechas. Lo que propone depende del
// TIPO del chat: cliente (proyecto), prospecto (ficha de ventas y propuesta al
// hub de cotizaciones), equipo, proveedor; los de tipo «otro» se ignoran. Ver
// docs/agent-guides/piloto-whatsapp.md.
//
// SIN "use server" a propósito: usa el cliente admin y APIs de pago. Solo lo
// llaman las rutas app/api/extension/inbox/*, después de withExtensionAuth.

import Anthropic from "@anthropic-ai/sdk"
import { revalidatePath } from "next/cache"
import { createAdminClient } from "@/lib/supabase/admin"
import { createTask, updateTaskStatus } from "@/lib/actions/tasks"
import { addLogEntry } from "@/lib/actions/projects"
import { getProjectContext, contextBlock } from "@/lib/project-context"
import { findByName } from "@/lib/telegram-bot/match"
import { ExtensionError } from "@/lib/ad-lab/extension"
import { transcribe, MAX_AUDIO_B64 } from "@/lib/inbox/transcribe"
import manifest from "@/extension/manifest.json"
import { requireChat, listChats, KIND_NAME, stageLabel, type ChatConfig, type InboxMode, type ChatKind } from "@/lib/inbox/chats"
import { approveSale, ensureSale, saleDecision, saveSaleFacts } from "@/lib/inbox/prospect"
import { DEAL_STAGES } from "@/lib/sales/core"
import { undoEvent } from "@/lib/sales/deals"
import { anthropicClient } from "@/lib/api-costs/log"

// ── Tipos que viajan entre la extensión y el servidor ─────────────

export type StepKind = "tarea" | "nota_proyecto" | "actualizar_tarea" | "completar_tarea" | "prospecto" | "propuesta"
const KINDS: StepKind[] = ["tarea", "nota_proyecto", "actualizar_tarea", "completar_tarea", "prospecto", "propuesta"]

// Ventas: 'prospecto' cambia la venta (los datos y el próximo paso se guardan
// solos; etapa, precio y cierre esperan aprobación); 'propuesta' le abre una
// cotización.
export interface VentasData {
  etapa: string | null
  nombre: string | null
  empresa: string | null
  giro: string | null
  negocio: string | null
  necesidad: string | null
  presupuesto: string | null
  siguientePaso: string | null
  fechaSeguimiento: string | null
  telefono: string | null
  correo: string | null
  precio: string | null // número en pesos
  motivo: string | null // por qué se perdió
}
const VENTAS_FIELDS = ["etapa", "nombre", "empresa", "giro", "negocio", "necesidad", "presupuesto", "siguientePaso", "fechaSeguimiento", "telefono", "correo", "precio", "motivo"] as const
const STAGES = DEAL_STAGES.map((s) => ({ key: s.key as string, label: s.label }))
// Etapas de antes de Ventas, en pasos que quedaron por aprobar.
const OLD_STAGE: Record<string, string> = { conversando: "respondio", propuesta: "por_cotizar", negociacion: "considerando", ganado: "ganada", perdido: "perdida" }

export interface InboxMessage {
  id: string
  mine: boolean
  sender: string
  at: string | null
  text?: string
  audio?: { base64: string; mime: string }
  transcript?: string // nota de voz ya transcrita (revisión de historial o ya procesada antes)
  context?: boolean   // ya se usó en otro procesamiento: la IA lo lee, pero no saca pasos de ahí
}

// Revisar lo que ya pasó en un chat (últimos N días) en vez de solo lo nuevo.
export interface InboxReview {
  days: number
  output: "bitacora" | "tareas" | "ambos"
}

export interface InboxRunOptions {
  isGroup: boolean
  review: InboxReview | null
  autoCreate: boolean | null // null = lo que diga el chat
  // Quién corre el análisis: la extensión (por defecto) o el Watcher del
  // número de agentes (MCP). Solo cambia a qué función se cargan los costos.
  source?: "extension" | "watcher"
}

export interface InboxItem {
  id?: string                // whatsapp_items.id
  tipo: StepKind
  titulo: string | null      // tarea
  descripcion: string | null // tarea: detalle · nota: cuerpo · actualizar: lo nuevo
  cita: string | null        // lo que dijo el contacto, textual (contexto para quien hace la tarea)
  projectId: string | null
  assigneeId: string | null
  fecha: string | null       // tarea: fecha límite · nota: cuándo pasó (event_date)
  taskId: string | null      // actualizar / completar: tarea existente
  taskTitle: string | null
  ventas?: VentasData | null // solo prospecto / propuesta
  duda: string | null
}

export interface InboxResult {
  runId: string
  transcripts: { id: string; text: string }[]
  resumen: string
  respuestaSugerida: string | null
  created: (InboxItem & { label: string; undo?: string[] })[]
  pending: InboxItem[]
  errors: string[]
}

const MAX_MESSAGES = 800        // con historial: casi todo es texto (los audios llegan transcritos)
const MAX_AUDIO_MESSAGES = 40   // notas de voz sin transcribir por envío
const MAX_TEXT_CHARS = 200_000
const MAX_REVIEW_DAYS = 90
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// ── Validación de lo que manda la extensión ───────────────────────

const str = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : "")
const uuidOrNull = (v: unknown) => (typeof v === "string" && UUID_RE.test(v) ? v : null)

export function parseOptions(body: Record<string, unknown>): InboxRunOptions {
  const r = body.review as { days?: unknown; output?: unknown } | null | undefined
  const days = Math.round(Number(r?.days))
  return {
    isGroup: body.isGroup === true,
    review: r && days >= 1
      ? { days: Math.min(days, MAX_REVIEW_DAYS), output: r.output === "bitacora" || r.output === "tareas" ? r.output : "ambos" }
      : null,
    autoCreate: typeof body.autoCreate === "boolean" ? body.autoCreate : null,
  }
}

export function parseMessages(raw: unknown): InboxMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ExtensionError("No llegaron mensajes")
  if (raw.length > MAX_MESSAGES) throw new ExtensionError(`Máximo ${MAX_MESSAGES} mensajes por envío`)
  let audioSize = 0
  let audioCount = 0
  let chars = 0
  const out = raw.map((r, i) => {
    const m = (r ?? {}) as Record<string, unknown>
    const a = m.audio as { base64?: unknown; mime?: unknown } | undefined
    const mime = str(a?.mime, 60).split(";")[0]
    const audio = a && typeof a.base64 === "string" && a.base64
      ? { base64: a.base64, mime: /^audio\/[\w.+-]+$/.test(mime) ? mime : "audio/ogg" }
      : undefined
    audioSize += audio?.base64.length ?? 0
    if (audio) audioCount++
    const text = str(m.text) || undefined
    const transcript = str(m.transcript, 8000) || undefined
    chars += (text?.length ?? 0) + (transcript?.length ?? 0)
    const context = m.context === true
    return { id: str(m.id, 200) || `m${i}`, mine: m.mine === true, sender: str(m.sender, 120), at: str(m.at, 60) || null, text, audio: context ? undefined : audio, transcript, context }
  })
  if (audioCount > MAX_AUDIO_MESSAGES || audioSize > MAX_AUDIO_B64) throw new ExtensionError("Demasiado audio en un solo envío: procesa menos notas de voz a la vez")
  if (chars > MAX_TEXT_CHARS) throw new ExtensionError("Demasiado texto: revisa menos días")
  if (!out.some((m) => !m.context && (m.text || m.audio || m.transcript))) throw new ExtensionError("Elige al menos un mensaje que no se haya procesado")
  return out
}

// Un paso editado en la extensión antes de aprobarlo.
export function parseItem(raw: unknown): InboxItem {
  const it = (raw ?? {}) as Record<string, unknown>
  const tipo = KINDS.includes(it.tipo as StepKind) ? (it.tipo as StepKind) : "tarea"
  const item: InboxItem = {
    tipo,
    titulo: str(it.titulo, 300).trim() || null,
    descripcion: str(it.descripcion, 6000).trim() || null,
    cita: str(it.cita, 3000).trim() || null,
    projectId: uuidOrNull(it.projectId),
    assigneeId: uuidOrNull(it.assigneeId),
    fecha: DATE_RE.test(str(it.fecha, 10)) ? str(it.fecha, 10) : null,
    taskId: uuidOrNull(it.taskId),
    taskTitle: str(it.taskTitle, 300) || null,
    ventas: tipo === "prospecto" || tipo === "propuesta" ? parseVentas(it.ventas) : null,
    duda: null,
  }
  if (tipo === "tarea" && !item.titulo) throw new ExtensionError("Una tarea no tiene título")
  if (tipo === "nota_proyecto" && (!item.descripcion || !item.projectId)) throw new ExtensionError("Una nota de bitácora necesita texto y proyecto")
  if ((tipo === "actualizar_tarea" || tipo === "completar_tarea") && !item.taskId) throw new ExtensionError("Falta la tarea a actualizar")
  if (tipo === "actualizar_tarea" && !item.descripcion) throw new ExtensionError("Falta qué agregarle a la tarea")
  return item
}

function parseVentas(raw: unknown): VentasData {
  const v = (raw ?? {}) as Record<string, unknown>
  const out = Object.fromEntries(VENTAS_FIELDS.map((k) => [k, str(v[k], 500).trim() || null])) as unknown as VentasData
  if (out.etapa) out.etapa = OLD_STAGE[out.etapa] ?? out.etapa
  const price = Number((out.precio ?? "").replace(/[$,\s]|mxn/gi, ""))
  out.precio = price > 0 ? String(price) : null
  if (out.etapa && !STAGES.some((s) => s.key === out.etapa)) out.etapa = null
  if (out.fechaSeguimiento && !DATE_RE.test(out.fechaSeguimiento)) out.fechaSeguimiento = null
  return out
}

// ── Datos para los selectores de la extensión ─────────────────────

export async function getInboxOptions(profileId: string) {
  const admin = createAdminClient()
  const [{ data: projects }, { data: people }, { data: me }, chats] = await Promise.all([
    admin.from("projects").select("id, name").eq("status", "Active").order("name"),
    admin.from("profiles").select("id, full_name").order("full_name"),
    admin.from("profiles").select("id, full_name, email").eq("id", profileId).maybeSingle(),
    listChats(),
  ])
  return {
    me: { id: profileId, name: (me?.full_name as string | null) ?? (me?.email as string | null) ?? "" },
    projects: (projects ?? []).map((p) => ({ id: p.id as string, name: p.name as string })),
    people: (people ?? []).filter((p) => p.full_name).map((p) => ({ id: p.id as string, name: p.full_name as string })),
    chats,
    stages: STAGES,
    // Versión publicada de la extensión (la del repo): la extensión avisa si la suya es más vieja.
    extVersion: manifest.version,
  }
}

// ── Tareas del proyecto (para no duplicar y responder con el estado real) ─

interface KnownTask { ref: string; id: string; title: string; status: string; assignee: string | null; due: string | null; desc: string; projectId: string }

async function knownTasks(projectId: string, people: { id: string; name: string }[]): Promise<KnownTask[]> {
  const admin = createAdminClient()
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString()
  const [{ data: open }, { data: done }] = await Promise.all([
    admin.from("tasks").select("id, title, status, due_date, description, assignee_id")
      .eq("project_id", projectId).neq("status", "Done").order("created_at", { ascending: false }).limit(40),
    admin.from("tasks").select("id, title, status, due_date, description, assignee_id")
      .eq("project_id", projectId).eq("status", "Done").gte("completed_at", since).order("completed_at", { ascending: false }).limit(15),
  ])
  return [...(open ?? []), ...(done ?? [])].map((t, i) => ({
    ref: `T${i + 1}`,
    id: t.id as string,
    title: t.title as string,
    status: t.status === "Done" ? "Terminada" : t.status === "In Progress" ? "En progreso" : "Por hacer",
    assignee: people.find((p) => p.id === t.assignee_id)?.name ?? null,
    due: (t.due_date as string | null) ?? null,
    desc: String(t.description ?? "").replace(/\s+/g, " ").slice(0, 160),
    projectId,
  }))
}

// ── Interpretación (Claude) ───────────────────────────────────────

interface RawStep {
  tipo: StepKind
  titulo?: string
  descripcion?: string
  cita?: string
  tarea_ref?: string
  etapa?: string
  nombre?: string
  empresa?: string
  giro?: string
  negocio?: string
  necesidad?: string
  presupuesto?: string
  telefono?: string
  correo?: string
  precio?: string
  motivo?: string
  siguiente_paso?: string
  fecha_seguimiento?: string
  proyecto?: string
  asignado?: string
  fecha?: string
  confianza?: "alta" | "baja"
  duda?: string
}

const STEPS_TOOL: Anthropic.Tool = {
  name: "decidir_pasos",
  description: "Decide qué hacer con los mensajes de un chat de WhatsApp de la agencia: tareas nuevas, actualizar o completar tareas que ya existen, notas de bitácora, más un resumen y una respuesta sugerida.",
  input_schema: {
    type: "object",
    properties: {
      resumen: { type: "string", description: "1-2 líneas: qué pide o informa el contacto en estos mensajes." },
      respuesta_sugerida: { type: "string", description: "Respuesta corta para mandarle al contacto, en la voz de quien usa la extensión, solo si el contacto espera respuesta. Si pregunta por un avance, contesta con el estado REAL de la lista de tareas. Sin prometer fechas, precios ni entregables que no estén en la conversación o en la lista. Vacío si no hace falta responder." },
      pasos: {
        type: "array",
        description: "Un elemento por cada cosa concreta que hay que hacer o dejar registrada. Vacío si los mensajes no piden nada (saludos, confirmaciones, algo ya resuelto).",
        items: {
          type: "object",
          properties: {
            tipo: {
              type: "string",
              enum: ["tarea", "actualizar_tarea", "completar_tarea", "nota_proyecto", "prospecto", "propuesta"],
              description: "Solo los tipos que permiten las instrucciones de este chat. 'prospecto' / 'propuesta' = solo en chats de PROSPECTO (ver sus reglas). 'tarea' = algo NUEVO que alguien del equipo tiene que hacer y que no está en la lista de tareas. 'actualizar_tarea' = el chat trae información nueva sobre una tarea que YA existe en la lista (cambios, detalles, el cliente insiste o pregunta): úsalo en vez de duplicarla. 'completar_tarea' = el chat dice claramente que una tarea abierta de la lista ya quedó. 'nota_proyecto' = información que el equipo debe conocer (decisión, acuerdo, cambio, dato del cliente), no un pendiente.",
            },
            tarea_ref: { type: "string", description: "Solo actualizar_tarea / completar_tarea: la referencia de la lista (ej. 'T3')." },
            titulo: { type: "string", description: "Solo tarea: verbo + objeto, máx. ~70 caracteres." },
            descripcion: { type: "string", description: "Tarea: contexto para quien la haga (qué pidió, para qué, datos concretos: links, nombres, cantidades) y pasos numerados si tiene varias partes. actualizar_tarea: SOLO lo nuevo que hay que agregarle. Nota: el cuerpo de la nota. Solo hechos del chat; no inventes." },
            cita: { type: "string", description: "Tarea / actualizar_tarea: lo que dijo el contacto, TEXTUAL (copiado del mensaje o de la transcripción), con quién y cuándo, ej. 'Calixto (10:31): quiero que el banner diga…'. Varias citas en líneas separadas. Sirve para que quien haga la tarea no tenga que preguntar qué se dijo exactamente." },
            etapa: { type: "string", enum: STAGES.map((x) => x.key), description: "Solo prospecto: la etapa de la venta si cambió con estos mensajes." },
            negocio: { type: "string", description: "Prospecto: nombre de su negocio o marca si lo dijo (el giro va en 'giro')." },
            telefono: { type: "string", description: "Prospecto: su teléfono, solo si aparece escrito en el chat." },
            correo: { type: "string", description: "Prospecto: su correo, solo si aparece escrito en el chat." },
            precio: { type: "string", description: "Prospecto: precio YA ACORDADO entre las dos partes, solo el número en pesos. Vacío si solo se preguntó o se mencionó." },
            motivo: { type: "string", description: "Prospecto con etapa 'perdida': por qué, en pocas palabras." },
            necesidad: { type: "string", description: "Prospecto / propuesta: qué necesita o qué problema quiere resolver, en sus términos concretos." },
            presupuesto: { type: "string", description: "Prospecto / propuesta: presupuesto o inversión que mencionó, tal cual. Vacío si no lo dijo." },
            siguiente_paso: { type: "string", description: "Prospecto: la siguiente acción concreta para avanzar la venta (quién hace qué), ej. 'Mandarle 2 ejemplos de tiendas' o 'Esperar su respuesta a la propuesta'." },
            fecha_seguimiento: { type: "string", description: "Prospecto: YYYY-MM-DD en que hay que volver a escribirle o revisar si contestó. Si la conversación sigue abierta, SIEMPRE pon una (lo que dijo, o 2-3 días hábiles)." },
            nombre: { type: "string", description: "Prospecto / propuesta: nombre de la persona." },
            empresa: { type: "string", description: "Propuesta: nombre del negocio o empresa." },
            giro: { type: "string", description: "Prospecto / propuesta: industria o giro." },
            proyecto: { type: "string", description: "Solo si los mensajes hablan explícitamente de OTRO proyecto distinto al del chat: su nombre tal cual. Si no, vacío." },
            asignado: { type: "string", description: "Solo tarea: persona del equipo si se menciona explícitamente o si alguien del equipo se comprometió a hacerla en el chat. Vacío si no." },
            fecha: { type: "string", description: "Tarea: fecha límite YYYY-MM-DD si el chat la dice o se deduce sin dudas ('para el viernes'). Nota: el día en que pasó lo que registra (YYYY-MM-DD)." },
            confianza: { type: "string", enum: ["alta", "baja"], description: "'alta' solo si está claro QUÉ hay que hacer (y, en actualizar/completar, que es ESA tarea de la lista). 'baja' si es ambiguo, si depende de algo que no se sabe, si podría ya estar resuelto, o si toca dinero, precios o el alcance del servicio." },
            duda: { type: "string", description: "Si confianza es 'baja': la pregunta concreta que hay que resolver antes de hacerlo. Vacío si es 'alta'." },
          },
          required: ["tipo", "confianza"],
        },
      },
    },
    required: ["resumen", "pasos"],
  },
}

const MODE_RULES: Record<InboxMode, string> = {
  auto: "Modo: DECIDIR. Puedes proponer tareas (nuevas, actualizar o completar) y notas de bitácora, lo que corresponda.",
  bitacora: "Modo: BITÁCORA. Todo lo relevante va como 'nota_proyecto'; no propongas tareas.",
  tareas: "Modo: TAREAS. Solo 'tarea', 'actualizar_tarea' o 'completar_tarea'; no propongas notas de bitácora.",
}
const ALLOWED: Record<InboxMode, StepKind[]> = {
  auto: ["tarea", "nota_proyecto", "actualizar_tarea", "completar_tarea"],
  bitacora: ["nota_proyecto"],
  tareas: ["tarea", "actualizar_tarea", "completar_tarea"],
}
const PROSPECT_KINDS: StepKind[] = ["prospecto", "propuesta", "tarea"]
const allowedFor = (kind: ChatKind, mode: InboxMode) => (kind === "prospecto" ? PROSPECT_KINDS : ALLOWED[mode])

// Reglas según el tipo de chat (qué es para el negocio).
function kindRules(chat: ChatConfig, mode: InboxMode, leadLabel: string | null): string {
  if (chat.kind === "equipo") return `Es un chat INTERNO del equipo (no es un cliente). ${MODE_RULES[mode]} No hay cliente al que avisar: la respuesta_sugerida es para el compañero.`
  if (chat.kind === "proveedor") return `Es un PROVEEDOR o freelance externo, no un cliente. Lo que se le encarga o promete entregar son tareas con fecha (encargos) para quien de nuestro lado le da seguimiento. ${MODE_RULES[mode]} La respuesta_sugerida es para el proveedor.`
  if (chat.kind !== "prospecto") return MODE_RULES[mode]
  const p = chat.prospect
  return [
    "Es un PROSPECTO (cliente potencial), NO un cliente: todavía no hay proyecto. Tu trabajo es que la venta avance y que ningún seguimiento se olvide.",
    "FICHA ACTUAL DEL PROSPECTO:",
    `- Etapa: ${stageLabel(chat, null)}${leadLabel ? ` (cotización: ${leadLabel})` : ""}`,
    `- Negocio: ${p.negocio || "(sin dato)"} · Necesidad: ${p.necesidad || "(sin dato)"} · Presupuesto: ${p.presupuesto || "(sin dato)"}${p.origen ? ` · Origen: ${p.origen}` : ""}`,
    `- Siguiente paso: ${chat.nextStep || "(ninguno)"}${chat.followUpAt ? ` · seguimiento ${chat.followUpAt}` : ""}`,
    `Etapas: ${STAGES.map((x) => `${x.key} = ${x.label}`).join(", ")}.`,
    "Pasos permitidos: 'prospecto' = lo que se supo o cambió (etapa, negocio, giro, necesidad, presupuesto, correo) más siguiente_paso y fecha_seguimiento; propón uno casi siempre que la conversación siga viva, para que quede quién hace qué y cuándo. 'propuesta' = el prospecto pidió precio, cotización o propuesta, o ya se acordó mandarle una, y todavía no tiene cotización (si ya tiene, usa 'prospecto' y pon el siguiente paso). 'tarea' = solo algo interno concreto que alguien del equipo tiene que preparar (revisar su sitio, preparar una demo). No propongas notas de bitácora.",
    "Si el prospecto dice que ya no le interesa o se fue con otro, etapa 'perdida' con su motivo; si confirma que contrata, etapa 'ganada'. Solo pon datos que digan los mensajes: no los deduzcas.",
    "respuesta_sugerida: orientada a avanzar la venta con un siguiente paso claro (agendar llamada, pedir un dato, confirmar), cálida y breve. NUNCA inventes precios, descuentos ni plazos que no estén en la conversación.",
  ].join("\n")
}

async function decideSteps(input: {
  chat: ChatConfig
  isGroup: boolean
  review: InboxReview | null
  mode: InboxMode
  rules: string
  meName: string
  projectName: string | null
  projectContext: string
  tasks: KnownTask[]
  defaultAssigneeName: string | null
  people: string[]
  contextLines: string[]
  transcriptLines: string[]
  watcher: boolean
}): Promise<{ resumen: string; respuesta: string | null; pasos: RawStep[] }> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")
  const client = anthropicClient({ feature: input.watcher ? "watcher.interpretar" : "whatsapp.interpretar" }, { apiKey })
  const today = new Date().toISOString().slice(0, 10)

  const prompt = [
    `Fecha de hoy: ${today}.`,
    `Eres el piloto automático de ${input.meName || "el dueño"} en Alpha Marino (agencia de marketing). Leíste mensajes de un chat de WhatsApp para que no tenga que atenderlos personalmente; tu trabajo es convertirlos en pasos para el equipo.`,
    `Chat: «${input.chat.name}».`,
    input.isGroup
      ? "Es un GRUPO de WhatsApp: escriben varias personas. Distingue quién es del equipo (ver Equipo) y quién es del cliente o de fuera. Lo que alguien del equipo ya respondió, aceptó o resolvió en el grupo no es un pendiente nuevo; si alguien del equipo se comprometió a algo, la tarea es para esa persona. Si alguien del equipo dice que algo de la lista ya quedó, eso es 'completar_tarea'."
      : "",
    `Tipo de chat: ${KIND_NAME[input.chat.kind]}.`,
    input.chat.kind === "prospecto" ? "" : input.projectName ? `Proyecto de este chat: ${input.projectName}.` : "Este chat no tiene proyecto ligado: las tareas quedan sin proyecto y no propongas notas de bitácora.",
    input.rules,
    input.defaultAssigneeName ? `Las tareas sin responsable explícito se le asignan a ${input.defaultAssigneeName}.` : "",
    `Equipo: ${input.people.join(", ") || "(sin datos)"}.`,
    input.chat.clientContext
      ? [
          `CONTEXTO DE ESTE CHAT (lo escribió ${input.meName || "el dueño"}; pesa más que cómo el contacto describe las cosas):`,
          input.chat.clientContext,
          "Úsalo para interpretar los mensajes. Lo que el contacto dice sobre temas técnicos o sobre cómo se opera algo es su lectura de la situación, no necesariamente lo que pasa: redacta tareas y notas según lo que de verdad hay que hacer o revisar a la luz de este contexto y del proyecto, en lenguaje neutral, sin adoptar su encuadre ni sus calificativos. Cuando algo sea su percepción y no un hecho, dilo así (p. ej. «Lessly reporta que…», y en la tarea qué hay que revisar para confirmarlo). Sus palabras exactas van en 'cita'. La respuesta_sugerida también se ajusta a cómo hay que hablarle a esta persona.",
        ].join("\n")
      : "",
    "Reglas de las notas de bitácora: JAMÁS menciones lo que se le cobra al cliente (fee, precios, pauta pactada, pagos). Nada de líneas de relleno que no cambian una decisión. Sé específico: plataformas, herramientas, quién decide o aprueba, URLs reales. Si algo de dinero importa, que sea una tarea con confianza 'baja', no una nota.",
    "No repitas pendientes que la misma conversación ya muestra resueltos. Los mensajes marcados (yo) los escribió el usuario: úsalos como contexto (puede que ya haya respondido o delegado algo).",
    input.tasks.length
      ? [
          "TAREAS DEL PROYECTO (abiertas y terminadas en los últimos 14 días). Antes de proponer una tarea nueva revisa esta lista: si ya existe una igual o muy parecida, usa 'actualizar_tarea' con lo nuevo (o ningún paso si no hay nada nuevo). Si el contacto pregunta por un avance, la respuesta_sugerida usa este estado real:",
          ...input.tasks.map((t) => `${t.ref} · [${t.status}] ${t.title}${t.assignee ? ` · ${t.assignee}` : ""}${t.due ? ` · vence ${t.due}` : ""}${t.desc ? ` — ${t.desc}` : ""}`),
        ].join("\n")
      : "",
    input.review
      ? `REVISIÓN DE HISTORIAL: no son mensajes nuevos, es lo que pasó en los últimos ${input.review.days} días de este chat. Bitácora: consolida en POCAS notas, una por tema, decisión o acuerdo importante (no una por mensaje), cada una con la fecha en que pasó; omite lo que ya está en la bitácora del proyecto (abajo). Tareas: solo pendientes que al FINAL de la conversación siguen abiertos; lo que se resolvió después no va. respuesta_sugerida: vacío salvo que el último mensaje del contacto siga sin respuesta.`
      : "",
    input.projectContext,
    "",
    input.contextLines.length
      ? ["CONVERSACIÓN PREVIA (ya se procesó antes; solo para entender de qué hablan; NO saques pasos de estos mensajes):", ', ...input.contextLines, ', ""].join("\n")
      : "",
    `${input.review ? `Historial de los últimos ${input.review.days} días` : "Mensajes nuevos"} (las notas de voz vienen transcritas${input.watcher ? "; las imágenes vienen descritas entre corchetes, «[imagen: …]»" : ""}):`,
    '"""',
    ...input.transcriptLines,
    '"""',
  ].filter((l) => l !== "").join("\n")

  const response = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: input.review ? 16_000 : 8192,
    tools: [STEPS_TOOL],
    tool_choice: { type: "tool", name: "decidir_pasos" },
    messages: [{ role: "user", content: prompt }],
  })
  if (response.stop_reason === "max_tokens") {
    throw new Error("La respuesta de la IA quedó cortada (demasiados mensajes de una vez). Procesa menos días o menos mensajes.")
  }
  const toolUse = response.content.find((b) => b.type === "tool_use")
  if (!toolUse || toolUse.type !== "tool_use") throw new Error("No se pudieron interpretar los mensajes")
  const out = toolUse.input as { resumen?: unknown; respuesta_sugerida?: unknown; pasos?: unknown }
  return {
    resumen: typeof out.resumen === "string" ? out.resumen : "",
    respuesta: typeof out.respuesta_sugerida === "string" ? out.respuesta_sugerida.trim() || null : null,
    pasos: coerceSteps(out.pasos),
  }
}

// El modelo a veces manda la lista de pasos como texto JSON ("[{...}]") o un
// solo paso como objeto, en vez de un arreglo. Se normaliza aquí.
function coerceSteps(v: unknown): RawStep[] {
  let x = v
  if (typeof x === "string") {
    try { x = JSON.parse(x) } catch { return [] }
  }
  if (x && typeof x === "object" && !Array.isArray(x)) {
    const inner = (x as Record<string, unknown>).pasos
    x = Array.isArray(inner) ? inner : [x]
  }
  if (!Array.isArray(x)) return []
  return x
    .map((p) => (typeof p === "string" ? (() => { try { return JSON.parse(p) } catch { return null } })() : p))
    .filter((p): p is RawStep => !!p && typeof p === "object" && !Array.isArray(p))
}

// ── Ejecutar un paso con las actions reales del dashboard ─────────

async function executeItem(item: InboxItem, profileId: string, chat: ChatConfig, original: Partial<VentasData> | null = null): Promise<{ label: string; taskId: string | null }> {
  const admin = createAdminClient()
  if (item.tipo === "prospecto" || item.tipo === "propuesta") return { label: await approveSale(chat, item, original, profileId, "extension"), taskId: null }
  if (item.tipo === "nota_proyecto") {
    if (!item.projectId || !item.descripcion) throw new Error("La nota necesita proyecto y texto")
    await addLogEntry(item.projectId, item.descripcion, profileId, undefined, { category: "Cliente", eventDate: item.fecha })
    return { label: "Nota en la bitácora", taskId: null }
  }
  if (item.tipo === "tarea") {
    const fd = new FormData()
    fd.set("title", item.titulo ?? "Pendiente de WhatsApp")
    fd.set("description", [
      item.descripcion,
      item.cita ? `Lo que se dijo en WhatsApp:\n${item.cita}` : null,
      `— Desde WhatsApp («${chat.name}»)`,
    ].filter(Boolean).join("\n\n"))
    if (item.projectId) fd.set("project_id", item.projectId)
    if (item.assigneeId) fd.set("assignee_id", item.assigneeId)
    if (item.fecha) fd.set("due_date", item.fecha)
    const { id } = await createTask(fd, profileId)
    return { label: "Tarea creada", taskId: id }
  }
  const { data: task } = await admin.from("tasks").select("id, project_id, description, status, title").eq("id", item.taskId ?? "").maybeSingle()
  if (!task) throw new Error("La tarea ya no existe")
  if (item.tipo === "completar_tarea") {
    if (task.status === "Done") return { label: `Ya estaba terminada: ${task.title}`, taskId: task.id as string }
    await updateTaskStatus(task.id as string, "Done", (task.project_id as string | null) ?? null, profileId)
    return { label: `Tarea marcada como hecha: ${task.title}`, taskId: task.id as string }
  }
  // actualizar_tarea: se agrega al final de la descripción (las tareas no tienen comentarios).
  const day = new Date().toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Mexico_City" })
  const block = [`— Actualización desde WhatsApp («${chat.name}», ${day}):`, item.descripcion, item.cita ? `Lo que se dijo:\n${item.cita}` : null].filter(Boolean).join("\n")
  const { error } = await admin.from("tasks").update({ description: [task.description, block].filter(Boolean).join("\n\n") }).eq("id", task.id)
  if (error) throw new Error(error.message)
  revalidatePath("/tasks")
  if (task.project_id) revalidatePath(`/projects/${task.project_id}`)
  return { label: `Tarea actualizada: ${task.title}`, taskId: task.id as string }
}

// Guarda el paso en whatsapp_items. Tareas creadas o actualizadas quedan
// ligadas al chat para avisar al cliente cuando se terminen.
async function saveItem(chat: ChatConfig, profileId: string, item: InboxItem, status: "pending" | "done" | "error", taskId: string | null, runId: string, error?: string) {
  const { id: _id, duda, ...payload } = item
  void _id
  const notice = status === "done" && taskId && chat.kind === "cliente" && (item.tipo === "tarea" || item.tipo === "actualizar_tarea") ? "pending" : null
  const { data, error: err } = await createAdminClient().from("whatsapp_items").insert({
    chat_id: chat.id, kind: item.tipo, payload, status, duda: error ? `No se pudo crear: ${error}` : duda,
    task_id: taskId ?? item.taskId, client_notice: notice, created_by: profileId, run_id: runId,
    resolved_at: status === "pending" ? null : new Date().toISOString(),
  }).select("id").single()
  if (err) console.error("[whatsapp_items]", err.message)
  return (data?.id as string | undefined) ?? undefined
}

// Los mensajes que entraron a una corrida quedan marcados como usados (y las
// notas de voz con su transcripción). Solo se llama si la IA ya decidió: un
// procesamiento que falla no deja marcas a medias.
async function markUsed(chat: ChatConfig, profileId: string, runId: string, messages: InboxMessage[], transcripts: { id: string; text: string }[]) {
  if (!messages.length) return
  const now = new Date().toISOString()
  const rows = messages.map((m) => ({
    chat_id: chat.id,
    msg_id: m.id,
    transcript: (m.transcript ?? transcripts.find((t) => t.id === m.id)?.text ?? null)?.slice(0, 8000) ?? null,
    run_id: runId,
    processed_at: now,
    created_by: profileId,
  }))
  const { error } = await createAdminClient().from("whatsapp_messages").upsert(rows, { onConflict: "chat_id,msg_id" })
  if (error) console.error("[whatsapp_messages]", error.message)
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

export async function processInbox(profileId: string, jid: string, messages: InboxMessage[], opts: InboxRunOptions): Promise<InboxResult> {
  let chat = await requireChat(jid)
  if (chat.kind === "otro") throw new ExtensionError("Este chat está marcado como «Otro»: el piloto no lo procesa. Cámbialo en ⚙️.")
  const ai = { actor: "ia" as const, via: opts.source === "watcher" ? "arturo" : "extension", profile_id: profileId }
  if (chat.kind === "prospecto" && !chat.dealId) {
    await ensureSale(chat, { ...ai, actor: "persona" })
    chat = await requireChat(jid)
  }
  const errors: string[] = []
  const { me, projects, people } = await getInboxOptions(profileId)
  const project = projects.find((p) => p.id === chat.projectId) ?? null
  const defaultAssignee = people.find((p) => p.id === chat.defaultAssigneeId) ?? null
  // En una revisión de historial, qué generar lo elige quien revisa (no el modo del chat).
  const mode: InboxMode = opts.review ? (opts.review.output === "bitacora" ? "bitacora" : opts.review.output === "tareas" ? "tareas" : "auto") : chat.mode
  const autoCreate = opts.autoCreate ?? chat.autoCreate // autopiloto del chat
  const runId = crypto.randomUUID()
  const lead = chat.dealId
    ? (await createAdminClient().from("quote_leads").select("status").eq("deal_id", chat.dealId).neq("status", "perdida").order("created_at", { ascending: false }).limit(1).maybeSingle()).data
    : null
  const leadLabel = lead ? ({ nuevo: "propuesta por hacer", lista: "propuesta por hacer", generada: "propuesta lista sin enviar", enviada: "propuesta enviada", ganada: "ganado", perdida: "perdido" } as Record<string, string>)[lead.status as string] ?? (lead.status as string) : null

  // 1. Transcribir las notas de voz (en paralelo; una que falle no tumba las demás).
  const transcripts: { id: string; text: string }[] = []
  await Promise.all(messages.map(async (m) => {
    if (!m.audio) return
    try {
      transcripts.push({ id: m.id, text: await transcribe(m.audio, opts.source === "watcher" ? "watcher.transcribir" : "whatsapp.transcribir") })
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }))
  const line = (m: InboxMessage) => {
    const who = m.mine ? `${me.name || "Yo"} (yo)` : m.sender || "Contacto"
    const voice = m.transcript ?? transcripts.find((t) => t.id === m.id)?.text
    const body = [m.text, voice ? `[nota de voz] ${voice}` : m.audio ? "[nota de voz que no se pudo transcribir]" : null].filter(Boolean).join(" ") || "[mensaje sin texto]"
    return `${m.at ? `[${m.at}] ` : ""}${who}: ${body}`
  }
  const fresh = messages.filter((m) => !m.context)
  const lines = fresh.map(line)
  const contextLines = messages.filter((m) => m.context).map(line)

  // 2. Decidir los pasos con el contexto del proyecto y sus tareas.
  const [ctx, tasks] = project
    ? await Promise.all([
        getProjectContext(project.id, opts.review ? { recentDays: opts.review.days + 7, maxRecent: 30 } : { maxRecent: 8 }).then(contextBlock),
        knownTasks(project.id, people),
      ])
    : ["", [] as KnownTask[]]
  let decided: Awaited<ReturnType<typeof decideSteps>>
  try {
    decided = await decideSteps({
      chat, isGroup: opts.isGroup || chat.isGroup, review: opts.review, mode, rules: kindRules(chat, mode, leadLabel), meName: me.name,
      projectName: project?.name ?? null, projectContext: ctx, tasks,
      defaultAssigneeName: defaultAssignee?.name ?? null, people: people.map((p) => p.name), contextLines, transcriptLines: lines, watcher: opts.source === "watcher",
    })
  } catch (e) {
    await logRun(lines.join("\n"), [], e instanceof Error ? e.message : "Error al interpretar")
    throw e
  }

  // 3. Resolver tarea/proyecto/persona y separar lo seguro de lo dudoso.
  const items = decided.pasos
    .filter((p) => allowedFor(chat.kind, mode).includes(p.tipo))
    .map((p) => {
      const ref = p.tarea_ref ? tasks.find((t) => t.ref.toLowerCase() === p.tarea_ref!.trim().toLowerCase()) : null
      const otherProject = p.proyecto ? findByName(projects, p.proyecto) : null
      const projectId = ref?.projectId ?? otherProject?.id ?? project?.id ?? null
      const explicit = p.tipo === "tarea" && p.asignado ? findByName(people, p.asignado) : null
      // En un prospecto, lo interno sin responsable es de quien lleva la venta (quien procesa).
      const assigneeId = p.tipo === "tarea" ? explicit?.id ?? defaultAssignee?.id ?? (chat.kind === "prospecto" ? profileId : null) : null
      const sales = p.tipo === "prospecto" || p.tipo === "propuesta"
      const ventas: VentasData | null = sales ? parseVentas({
        etapa: p.etapa, nombre: p.nombre, empresa: p.empresa, giro: p.giro, negocio: p.negocio, necesidad: p.necesidad,
        presupuesto: p.presupuesto, siguientePaso: p.siguiente_paso, fechaSeguimiento: p.fecha_seguimiento, telefono: p.telefono, correo: p.correo, precio: p.precio == null ? null : String(p.precio), motivo: p.motivo,
      }) : null
      const onTask = p.tipo === "actualizar_tarea" || p.tipo === "completar_tarea"
      const dudas = [
        p.confianza !== "alta" ? p.duda?.trim() || "La IA no está segura de este paso." : null,
        onTask && !ref ? "No encontré la tarea a la que se refiere." : null,
        onTask && ref?.status === "Terminada" && p.tipo === "actualizar_tarea" ? "Esa tarea ya está terminada: ¿reabrirla o crear una nueva?" : null,
        p.proyecto && !otherProject ? `No encontré el proyecto «${p.proyecto}».` : null,
        p.asignado && p.tipo === "tarea" && !explicit ? `No encontré a «${p.asignado}» en el equipo.` : null,
        p.tipo === "nota_proyecto" && !projectId ? "La nota necesita un proyecto." : null,
        p.tipo === "tarea" && !assigneeId ? "Falta a quién asignarla." : null,
      ].filter(Boolean)
      const item: InboxItem = {
        tipo: p.tipo,
        titulo: p.titulo?.trim() || null,
        descripcion: p.descripcion?.trim() || null,
        cita: p.cita?.trim() || null,
        ventas,
        projectId: sales || chat.kind === "prospecto" ? null : projectId,
        assigneeId,
        fecha: p.fecha && DATE_RE.test(p.fecha) ? p.fecha : null,
        taskId: ref?.id ?? null,
        taskTitle: ref?.title ?? null,
        duda: dudas.length ? dudas.join(" ") : null,
      }
      return item
    })

  // 4. Ejecutar lo seguro (si el chat lo permite) y guardar todo en whatsapp_items.
  const created: InboxResult["created"] = []
  const pending: InboxItem[] = []
  const logged: Array<{ tipo: string; error?: string }> = []
  for (const item of items) {
    // Ventas: los datos y el próximo paso entran solos; lo demás, por aprobar.
    if (item.tipo === "prospecto" && item.ventas && !item.duda) {
      try {
        const { label, undo } = await saveSaleFacts(chat.dealId!, item.ventas, ai)
        const decision = await saleDecision(chat.dealId!, item.ventas)
        if (label) { created.push({ ...item, id: await saveItem(chat, profileId, item, "done", null, runId), label, undo }); logged.push({ tipo: item.tipo }) }
        if (decision) { const ask = { ...item, ventas: decision }; pending.push({ ...ask, id: await saveItem(chat, profileId, ask, "pending", null, runId) }) }
      } catch (e) { errors.push(`No pude guardar en Ventas: ${e instanceof Error ? e.message : String(e)}`) }
      continue
    }
    if (item.tipo === "propuesta" || !autoCreate || item.duda) {
      pending.push({ ...item, id: await saveItem(chat, profileId, item, "pending", null, runId) })
      continue
    }
    try {
      const { label, taskId } = await executeItem(item, profileId, chat)
      created.push({ ...item, id: await saveItem(chat, profileId, item, "done", taskId, runId), label })
      logged.push({ tipo: item.tipo })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const failed = { ...item, duda: `No se pudo crear: ${msg}` }
      pending.push({ ...failed, id: await saveItem(chat, profileId, failed, "pending", null, runId) })
      logged.push({ tipo: item.tipo, error: msg })
    }
  }
  await logRun(`WhatsApp «${chat.name}»${opts.review ? ` (revisión de ${opts.review.days} días)` : ""}\n${lines.join("\n")}`, logged)
  await markUsed(chat, profileId, runId, fresh, transcripts)

  return { runId, transcripts, resumen: decided.resumen, respuestaSugerida: decided.respuesta, created, pending, errors }
}

// Aprobar (ya editado) o descartar un paso pendiente.
export async function resolveItem(profileId: string, itemId: string, action: "approve" | "discard", raw: unknown) {
  if (!UUID_RE.test(itemId)) throw new ExtensionError("Paso inválido")
  const admin = createAdminClient()
  const { data: row } = await admin.from("whatsapp_items").select("id, status, chat_id, payload, whatsapp_chats(jid)").eq("id", itemId).maybeSingle()
  if (!row) throw new ExtensionError("Ese paso ya no existe", 404)
  if (row.status !== "pending") throw new ExtensionError("Ese paso ya se resolvió")
  const now = new Date().toISOString()
  if (action === "discard") {
    await admin.from("whatsapp_items").update({ status: "discarded", resolved_at: now }).eq("id", itemId)
    return { ok: true, label: "Descartado" }
  }
  const jid = (row.whatsapp_chats as unknown as { jid: string } | null)?.jid
  const chat = await requireChat(jid ?? "")
  const item = parseItem(raw)
  try {
    const { label, taskId } = await executeItem(item, profileId, chat, parseVentas((row.payload as { ventas?: unknown } | null)?.ventas))
    const { id: _id, duda: _d, ...payload } = item
    void _id; void _d
    const notice = taskId && chat.kind === "cliente" && (item.tipo === "tarea" || item.tipo === "actualizar_tarea") ? "pending" : null
    await admin.from("whatsapp_items").update({
      status: "done", kind: item.tipo, payload, duda: null, task_id: taskId, client_notice: notice, resolved_at: now,
    }).eq("id", itemId)
    await logRun(`WhatsApp «${chat.name}» (aprobado a mano)`, [{ tipo: item.tipo }])
    return { ok: true, label }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logRun(`WhatsApp «${chat.name}» (aprobado a mano)`, [{ tipo: item.tipo, error: msg }])
    return { ok: false, label: msg }
  }
}

// Deshacer lo que la IA guardó sola en Ventas.
export async function undoSaved(profileId: string, raw: unknown) {
  const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && UUID_RE.test(x)).slice(0, 20) : []
  if (!ids.length) throw new ExtensionError("No hay nada que deshacer")
  const failed: string[] = []
  for (const id of ids) {
    try { await undoEvent(createAdminClient(), id, { actor: "persona", via: "extension", profile_id: profileId }) } catch (e) { failed.push(e instanceof Error ? e.message : String(e)) }
  }
  return { ok: failed.length < ids.length, label: failed.length ? `Deshecho en parte: ${failed[0]}` : "Deshecho" }
}
