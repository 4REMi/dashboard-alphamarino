// Piloto de WhatsApp: la bandeja (qué te toca en todo el número de WhatsApp)
// y la sugerencia de tipo para un chat que nadie ha clasificado. Ver
// docs/agent-guides/piloto-whatsapp.md.
//
// SIN "use server": usa el cliente admin y la API de Claude. Lo llaman las
// rutas app/api/extension/inbox/* después de withExtensionAuth.

import { createAdminClient } from "@/lib/supabase/admin"
import { CHAT_KINDS, LEAD_LABEL, effectiveStage, type ChatKind, type SalesStage } from "@/lib/inbox/chats"
import { anthropicClient } from "@/lib/api-costs/log"

// ── Sugerir el tipo de un chat nuevo ──────────────────────────────

export interface KindSuggestion {
  kind: ChatKind | null
  reason: string
  projectId?: string | null
  quoteLeadId?: string | null
  negocio?: string | null
  necesidad?: string | null
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()
// Palabras que no identifican a nadie (los grupos suelen llamarse «Marca x Alpha Marino»).
const STOP = new Set(["alpha", "marino", "am", "x", "y", "de", "la", "el", "los", "las", "grupo", "equipo", "team", "the", "and", "con", "del", "agencia", "soporte"])
const tokens = (s: string) => norm(s).split(" ").filter((t) => t.length >= 3 && !STOP.has(t))

// ¿El nombre del chat corresponde a este nombre? Solo coincidencias claras.
function matches(chatName: string, candidate: string | null | undefined): boolean {
  if (!candidate) return false
  const c = tokens(candidate)
  if (!c.length) return false
  const chat = new Set(tokens(chatName))
  // Todas las palabras significativas del candidato están en el nombre del chat
  // (o todas las del chat en el candidato, para chats con solo el nombre de pila).
  if (c.every((t) => chat.has(t))) return true
  const chatList = [...chat]
  return chatList.length >= 2 && chatList.every((t) => c.includes(t))
}

export async function suggestKind(input: { name: string; isGroup: boolean; messages: { mine: boolean; sender: string; text: string }[] }): Promise<KindSuggestion> {
  const admin = createAdminClient()
  const [{ data: people }, { data: projects }, { data: customers }, { data: leads }] = await Promise.all([
    admin.from("profiles").select("id, full_name"),
    admin.from("projects").select("id, name, customer_id, status").order("created_at", { ascending: false }).limit(500),
    admin.from("customers").select("id, name, company, status").limit(1000),
    admin.from("quote_leads").select("id, name, company, status, problem").not("status", "in", "(ganada,perdida)").order("created_at", { ascending: false }).limit(400),
  ])
  const name = input.name

  // 1) Alguien del equipo (chat 1 a 1 con su nombre).
  const first = tokens(name)
  const mate = !input.isGroup && (people ?? []).find((p) => p.full_name &&
    (matches(name, p.full_name as string) || (first.length === 1 && tokens(p.full_name as string)[0] === first[0])))
  if (mate) return { kind: "equipo", reason: `Es ${mate.full_name}, del equipo.` }

  // 2) Un proyecto o cliente del dashboard.
  const project = (projects ?? []).find((p) => matches(name, p.name as string))
  if (project) return { kind: "cliente", reason: `Coincide con el proyecto «${project.name}».`, projectId: project.id as string }
  const customer = (customers ?? []).find((c) => matches(name, c.name as string) || matches(name, c.company as string | null))
  if (customer) {
    const proj = (projects ?? []).find((p) => p.customer_id === customer.id)
    if (customer.status === "Prospect") return { kind: "prospecto", reason: `«${customer.name}» está como prospecto en clientes.` }
    return { kind: "cliente", reason: `Coincide con el cliente «${customer.name}»${proj ? ` (proyecto ${proj.name})` : ""}.`, projectId: (proj?.id as string | undefined) ?? null }
  }

  // 3) Un lead abierto del hub de cotizaciones (los de campañas entran desde GHL).
  const lead = (leads ?? []).find((l) => matches(name, l.name as string) || matches(name, l.company as string | null))
  if (lead) return { kind: "prospecto", reason: `Está en el hub de cotizaciones (${LEAD_LABEL[lead.status as string] ?? lead.status}).`, quoteLeadId: lead.id as string, necesidad: (lead.problem as string | null) ?? null }

  // 4) Sin coincidencias: que lo lea la IA (rápido y barato).
  const lines = input.messages.slice(-15).map((m) => `${m.mine ? "Yo (agencia)" : m.sender || "Contacto"}: ${m.text.slice(0, 400)}`).filter((l) => l.length > 8)
  if (!lines.length) return { kind: null, reason: "" }
  return classifyWithAi(name, input.isGroup, lines).catch((e) => {
    console.error("[whatsapp suggest]", e instanceof Error ? e.message : e)
    return { kind: null, reason: "" }
  })
}

async function classifyWithAi(name: string, isGroup: boolean, lines: string[]): Promise<KindSuggestion> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return { kind: null, reason: "" }
  const res = await anthropicClient({ feature: "whatsapp.clasificar" }, { apiKey }).messages.create({
    model: process.env.WA_CLASSIFY_MODEL || "claude-haiku-5-5",
    max_tokens: 300,
    tools: [{
      name: "clasificar",
      description: "Clasifica qué es este chat de WhatsApp para una agencia de marketing.",
      input_schema: {
        type: "object",
        properties: {
          tipo: { type: "string", enum: CHAT_KINDS, description: "cliente = ya trabajamos para él (pide cambios, reporta, da seguimiento a un proyecto). prospecto = cliente potencial (pregunta precios, servicios, quiere cotización, llegó de un anuncio). equipo = alguien de la agencia. proveedor = freelance o proveedor externo que nos hace trabajos. otro = personal, spam o nada del negocio." },
          motivo: { type: "string", description: "Por qué, en máx. 10 palabras, ej. 'pregunta precios de una tienda en línea'." },
          negocio: { type: "string", description: "Solo prospecto: su negocio o giro si lo dice." },
          necesidad: { type: "string", description: "Solo prospecto: qué busca, si lo dice." },
        },
        required: ["tipo", "motivo"],
      },
    }],
    tool_choice: { type: "tool", name: "clasificar" },
    messages: [{ role: "user", content: `Chat «${name}»${isGroup ? " (grupo)" : ""}. Últimos mensajes:\n${lines.join("\n")}` }],
  })
  const t = res.content.find((b) => b.type === "tool_use")
  const out = (t && t.type === "tool_use" ? t.input : {}) as { tipo?: string; motivo?: string; negocio?: string; necesidad?: string }
  const kind = CHAT_KINDS.includes(out.tipo as ChatKind) ? (out.tipo as ChatKind) : null
  return { kind, reason: out.motivo?.trim() || "", negocio: out.negocio?.trim() || null, necesidad: out.necesidad?.trim() || null }
}

// ── Bandeja ───────────────────────────────────────────────────────

export interface BoardItem { name: string; jid: string; kind: ChatKind; line: string; hot?: boolean }
export interface BoardSection { key: string; title: string; items: BoardItem[] }

const COLD_DAYS = 5

function ago(iso: string): string {
  const min = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60_000))
  if (min < 60) return `hace ${min} min`
  const h = Math.round(min / 60)
  if (h < 24) return `hace ${h} h`
  const d = Math.round(h / 24)
  return `hace ${d} día${d === 1 ? "" : "s"}`
}

export async function getBoard(): Promise<{ sections: BoardSection[]; chats: { name: string; kind: ChatKind }[] }> {
  const admin = createAdminClient()
  const [{ data: chats }, { data: pending }, { data: noticeRows }] = await Promise.all([
    admin.from("whatsapp_chats").select("id, jid, name, kind, stage, next_step, follow_up_at, quote_lead_id, last_in_at, last_out_at"),
    admin.from("whatsapp_items").select("chat_id").eq("status", "pending"),
    admin.from("whatsapp_items").select("chat_id, task_id").eq("client_notice", "pending").not("task_id", "is", null),
  ])
  const all = (chats ?? []).filter((c) => c.kind !== "otro")
  const leadIds = all.map((c) => c.quote_lead_id as string | null).filter(Boolean) as string[]
  const noticeTaskIds = [...new Set((noticeRows ?? []).map((n) => n.task_id as string))]
  const [{ data: leads }, { data: doneTasks }] = await Promise.all([
    leadIds.length ? admin.from("quote_leads").select("id, status").in("id", leadIds) : Promise.resolve({ data: [] as { id: string; status: string }[] }),
    noticeTaskIds.length ? admin.from("tasks").select("id").in("id", noticeTaskIds).eq("status", "Done") : Promise.resolve({ data: [] as { id: string }[] }),
  ])
  const leadOf = (c: { quote_lead_id: unknown }) => ((leads ?? []).find((l) => l.id === c.quote_lead_id)?.status as string | undefined) ?? null
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" })
  const item = (c: Record<string, unknown>, line: string, hot = false): BoardItem => ({ name: c.name as string, jid: c.jid as string, kind: (c.kind as ChatKind) ?? "cliente", line, hot })

  const prospects = all.filter((c) => c.kind === "prospecto" && !["ganado", "perdido"].includes(effectiveStage({ stage: c.stage as SalesStage | null }, leadOf(c))))
  const due = prospects.filter((c) => c.follow_up_at && (c.follow_up_at as string) <= today)
    .sort((a, b) => String(a.follow_up_at).localeCompare(String(b.follow_up_at)))
    .map((c) => {
      const late = Math.round((Date.parse(today) - Date.parse(c.follow_up_at as string)) / 86_400_000)
      return item(c, `${c.next_step || "Darle seguimiento"} · ${late > 0 ? `vencido hace ${late} día${late === 1 ? "" : "s"}` : "hoy"}`, late > 0)
    })
  const waiting = all.filter((c) => c.last_in_at && (!c.last_out_at || Date.parse(c.last_in_at as string) > Date.parse(c.last_out_at as string)))
    .sort((a, b) => String(a.last_in_at).localeCompare(String(b.last_in_at)))
    .map((c) => item(c, `Te escribió ${ago(c.last_in_at as string)}`, Date.now() - Date.parse(c.last_in_at as string) > 24 * 3600_000))
  const proposals = prospects.filter((c) => ["nuevo", "lista", "generando", "generada", "error"].includes(leadOf(c) ?? ""))
    .map((c) => item(c, LEAD_LABEL[leadOf(c) as string] ?? "Propuesta pendiente", leadOf(c) === "generada"))
  const cold = prospects.filter((c) => {
    if (c.follow_up_at && (c.follow_up_at as string) > today) return false
    if (due.some((d) => d.jid === c.jid)) return false
    const last = Math.max(Date.parse((c.last_in_at as string) || "") || 0, Date.parse((c.last_out_at as string) || "") || 0)
    return last > 0 && Date.now() - last > COLD_DAYS * 86_400_000
  }).map((c) => {
    const last = [c.last_in_at, c.last_out_at].filter(Boolean).sort().pop() as string
    return item(c, `Sin movimiento ${ago(last)} y sin seguimiento`)
  })
  const counts = new Map<string, { pending: number; notices: number }>()
  for (const p of pending ?? []) counts.set(p.chat_id as string, { ...(counts.get(p.chat_id as string) ?? { pending: 0, notices: 0 }), pending: (counts.get(p.chat_id as string)?.pending ?? 0) + 1 })
  const doneSet = new Set((doneTasks ?? []).map((t) => t.id as string))
  const seen = new Set<string>()
  for (const n of noticeRows ?? []) {
    const key = `${n.chat_id}:${n.task_id}`
    if (!doneSet.has(n.task_id as string) || seen.has(key)) continue
    seen.add(key)
    counts.set(n.chat_id as string, { ...(counts.get(n.chat_id as string) ?? { pending: 0, notices: 0 }), notices: (counts.get(n.chat_id as string)?.notices ?? 0) + 1 })
  }
  const review = all.filter((c) => counts.has(c.id as string)).map((c) => {
    const n = counts.get(c.id as string)!
    return item(c, [n.pending && `⏳ ${n.pending} por aprobar`, n.notices && `📣 ${n.notices} por avisar`].filter(Boolean).join(" · "))
  })

  return {
    sections: [
      { key: "hoy", title: "📅 Seguimientos de hoy", items: due },
      { key: "esperando", title: "💬 Esperan tu respuesta", items: waiting },
      { key: "propuestas", title: "📄 Propuestas pendientes", items: proposals },
      { key: "frios", title: "🧊 Prospectos que se enfrían", items: cold },
      { key: "revisar", title: "⏳ Por aprobar o avisar", items: review },
    ],
    chats: (chats ?? []).map((c) => ({ name: c.name as string, kind: (c.kind as ChatKind) ?? "cliente" })),
  }
}
