// Ventas unificadas: reglas puras (sin base de datos ni red). Una venta es una
// ficha en sales_deals (migración 153). Ver roadmap/ventas-unificadas.md.
// Pruebas: `node scripts/test-sales.mjs`.

// ── Etapas ────────────────────────────────────────────────────────

export type DealStage = "nuevo" | "contactado" | "respondio" | "por_cotizar" | "enviada" | "considerando" | "diferida" | "perdida" | "ganada"

// Las mismas etapas que "aM Lead Pipeline" en GHL, con su id.
export const DEAL_STAGES: { key: DealStage; label: string; ghlStageId: string }[] = [
  { key: "nuevo", label: "Nuevo", ghlStageId: "3edec801-3196-4630-b740-be975a021052" },
  { key: "contactado", label: "Contactado", ghlStageId: "e03cf9dd-34f1-41c6-8f97-cf10e5b3fd1a" },
  { key: "respondio", label: "Respondió", ghlStageId: "df1bc5b4-704e-4a72-9646-360ec41ff57d" },
  { key: "por_cotizar", label: "Por cotizar", ghlStageId: "303a2770-c9e1-4d49-827a-8ed2b66a8f7d" },
  { key: "enviada", label: "Propuesta enviada", ghlStageId: "803c0d30-bb34-4c60-836a-181c4e368a42" },
  { key: "considerando", label: "Considerando", ghlStageId: "edee68ff-b322-47b9-9a25-63922fcab3cc" },
  { key: "diferida", label: "Diferida", ghlStageId: "2906cb52-5cfc-441f-820c-bd7b25f529ff" },
  { key: "perdida", label: "Perdida", ghlStageId: "1fe7c053-c3b2-4a80-95ba-af24db5ec2d2" },
  { key: "ganada", label: "Ganada", ghlStageId: "e4082f96-466e-461b-89cb-9fe6b11b662c" },
]
export const stageFromGhl = (id: string | null | undefined): DealStage | null => DEAL_STAGES.find((s) => s.ghlStageId === id)?.key ?? null
export const isClosed = (s: DealStage) => s === "ganada" || s === "perdida"

// ── Teléfono: la llave para reconocer a la misma persona ──────────

// Últimos 10 dígitos: +52 449…, +521 449… (como lo guarda WhatsApp) y 449…
// son el mismo número. Misma regla que sales_deals.phone_key.
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/[^0-9]/g, "")
  return digits.length >= 10 ? digits.slice(-10) : null
}
const emailKey = (e: string | null | undefined) => e?.trim().toLowerCase() || null

export interface Identity { phone?: string | null; email?: string | null; ghl_contact_id?: string | null; ghl_opportunity_id?: string | null }

// ¿Es la misma persona? Solo por datos que la identifican, nunca por nombre.
export function samePerson(a: Identity, b: Identity): boolean {
  if (a.ghl_contact_id && a.ghl_contact_id === b.ghl_contact_id) return true
  const pa = phoneKey(a.phone), pb = phoneKey(b.phone)
  if (pa && pb) return pa === pb
  const ea = emailKey(a.email)
  return !!ea && ea === emailKey(b.email)
}

// ── Datos que se enriquecen ───────────────────────────────────────

export type FactSource = "persona" | "prospecto" | "formulario" | "ia"
export const FACT_FIELDS = ["company", "email", "phone", "origin", "referred_by", "giro", "need", "budget", "socials", "website", "business_size"] as const
export type FactField = (typeof FACT_FIELDS)[number]
export type Facts = Partial<Record<FactField, string | null>>

// Lo que la IA guarda sin preguntar. Etapa, precio y cierre esperan a una persona.
export const AI_SAVES_ALONE: readonly string[] = [...FACT_FIELDS, "next_step", "follow_up_at"]
export const needsApproval = (field: string) => !AI_SAVES_ALONE.includes(field)

export interface FactConflict { field: FactField; current: string; incoming: string }

// Junta datos nuevos con la ficha:
// - un campo vacío se llena con lo que llegue; algo vacío nunca borra;
// - lo que escribe una persona siempre entra, y nadie más lo pisa;
// - lo dicho por el prospecto o el formulario corrige lo deducido por la IA;
// - cualquier otra contradicción se devuelve para preguntar.
export function mergeFacts(current: Facts, sources: Partial<Record<FactField, FactSource>>, incoming: Facts, from: FactSource) {
  const patch: Facts = {}
  const nextSources = { ...sources }
  const conflicts: FactConflict[] = []
  for (const field of FACT_FIELDS) {
    const value = incoming[field]?.trim()
    if (!value) continue
    const now = current[field]?.trim()
    if (now === value) continue
    // Un dato sin origen registrado se trata como escrito por una persona.
    const owner = now ? sources[field] ?? "persona" : null
    if (!now || from === "persona" || owner === "ia") {
      patch[field] = value
      nextSources[field] = from
    } else conflicts.push({ field, current: now, incoming: value })
  }
  return { patch, sources: nextSources, conflicts }
}

// ── Espejo con GHL ────────────────────────────────────────────────

export interface GhlOpp {
  id: string; name?: string; status: string; pipelineStageId: string; contactId?: string
  monetaryValue?: number | null; lastStageChangeAt?: string | null; lastStatusChangeAt?: string | null
  contact?: { name?: string | null; phone?: string | null; email?: string | null; companyName?: string | null } | null
}
const ts = (d: string | null | undefined) => (d ? Date.parse(d) || 0 : 0)

// En GHL una oportunidad se cierra por estado (won/lost) o arrastrándola a la
// columna de cierre. Si se contradicen, cuenta lo último que se movió.
export function ghlStage(o: GhlOpp): DealStage | null {
  const byColumn = stageFromGhl(o.pipelineStageId)
  const byStatus: DealStage | null = o.status === "won" ? "ganada" : o.status === "lost" || o.status === "abandoned" ? "perdida" : null
  if (!byStatus || !byColumn) return byStatus ?? byColumn
  return ts(o.lastStageChangeAt) > ts(o.lastStatusChangeAt) ? byColumn : byStatus
}

// Quién manda cuando la etapa no coincide: el último que la movió.
export function whoWins(deal: { stage: DealStage; stage_changed_at: string }, o: GhlOpp): "igual" | "ghl" | "dashboard" {
  const stage = ghlStage(o)
  if (!stage || stage === deal.stage) return "igual"
  return Math.max(ts(o.lastStageChangeAt), ts(o.lastStatusChangeAt)) > ts(deal.stage_changed_at) ? "ghl" : "dashboard"
}

export const ghlStatus = (s: DealStage) => (s === "ganada" ? "won" : s === "perdida" ? "lost" : "open")

// ── La venta y sus cotizaciones ───────────────────────────────────

interface QuoteBit { status: string; price: number | null }

// Monto de la venta: lo ganado; si no, la cotización más alta que sigue viva.
export function dealValue(quotes: QuoteBit[]): number | null {
  const won = quotes.filter((q) => q.status === "ganada")
  const prices = (won.length ? won : quotes.filter((q) => q.status !== "perdida")).map((q) => q.price).filter((p): p is number => p != null)
  return prices.length ? Math.max(...prices) : null
}

// Etapa de la venta después de mover una de sus cotizaciones.
export function stageAfterQuote(current: DealStage, changed: string, others: string[]): DealStage {
  if (changed === "ganada" || changed === "enviada") return changed
  if (changed === "perdida") return others.every((s) => s === "perdida") ? "perdida" : current
  return others.some((s) => s === "enviada" || s === "ganada") ? current : "por_cotizar"
}

// Las dos formas en que GHL puede tener guardado un celular mexicano: su
// buscador solo encuentra el formato exacto.
export function phoneVariants(phone: string | null | undefined): string[] {
  const key = phoneKey(phone)
  if (!key) return []
  const digits = phone!.replace(/[^0-9]/g, "")
  const mx = digits.length === 10 || /^521?\d{10}$/.test(digits)
  return mx ? [`+521${key}`, `+52${key}`] : [`+${digits}`]
}

// ── Pantalla Ventas ───────────────────────────────────────────────

export const ORIGINS: { key: string; label: string }[] = [
  { key: "campana", label: "Campaña" }, { key: "recomendacion", label: "Recomendación" },
  { key: "instagram", label: "Instagram" }, { key: "directo", label: "Directo" }, { key: "otro", label: "Otro" },
]

// Último mensaje con esa persona, venga de GHL o de la extensión.
export interface Touch { from: "ellos" | "nosotros"; at: string; text?: string | null }
export const latestTouch = (...t: (Touch | null | undefined)[]): Touch | null =>
  t.filter((x): x is Touch => !!x?.at).sort((a, b) => ts(b.at) - ts(a.at))[0] ?? null

export type Bucket = "contestar" | "hoy" | "contactar" | "cotizar" | "seguimiento" | "cobrar"
export const BUCKETS: { key: Bucket; label: string; hint: string }[] = [
  { key: "contestar", label: "Contestar", hint: "Ellos escribieron al último" },
  { key: "hoy", label: "Toca hoy", hint: "Su próximo paso ya venció o es hoy" },
  { key: "cobrar", label: "Ganadas sin anticipo", hint: "Falta registrar el pago y abrir el proyecto" },
  { key: "contactar", label: "Primer contacto", hint: "Todavía nadie les escribe" },
  { key: "cotizar", label: "Por cotizar", hint: "Esperan su propuesta" },
  { key: "seguimiento", label: "Dar seguimiento", hint: "Llevan días sin moverse" },
]
const DAY = 86_400_000
export const daysAgo = (iso: string | null | undefined, now = Date.now()) => (iso ? Math.max(0, Math.floor((now - ts(iso)) / DAY)) : 0)

interface TodayDeal { stage: DealStage; stage_changed_at: string; updated_at?: string; follow_up_at?: string | null; project_id?: string | null }
// En qué grupo de "Hoy" cae una venta (null = hoy no necesita nada).
// today = fecha local YYYY-MM-DD.
export function todayBucket(d: TodayDeal, touch: Touch | null, today: string, now = Date.now()): Bucket | null {
  if (d.stage === "ganada") return !d.project_id && daysAgo(d.stage_changed_at, now) <= 45 ? "cobrar" : null
  if (d.stage === "perdida") return null
  const waiting = !!d.follow_up_at && d.follow_up_at > today
  // Con fecha a futuro se espera, salvo que hayan escrito después de ponerla.
  if (touch?.from === "ellos" && daysAgo(touch.at, now) <= 14 && (!waiting || ts(touch.at) > ts(d.updated_at))) return "contestar"
  if (waiting) return null
  if (d.follow_up_at) return "hoy"
  if (d.stage === "nuevo") return "contactar"
  if (d.stage === "por_cotizar") return "cotizar"
  if (d.stage === "diferida") return null
  return daysAgo(touch?.at ?? d.stage_changed_at, now) >= 3 ? "seguimiento" : null
}

// Lo que falta para poder cotizar. Todo lo demás puede ir incompleto.
export function missingToQuote(d: { company?: string | null; need?: string | null }, q: { proposal_type: string | null; price: number | null }): string[] {
  return [!d.company?.trim() && "negocio", !d.need?.trim() && "necesidad", !q.proposal_type && "tipo", q.price == null && "precio"].filter((x): x is string => !!x)
}
