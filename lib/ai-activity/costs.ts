import type { SupabaseClient } from "@supabase/supabase-js"
import { featureInfo, PROVIDERS } from "@/lib/api-costs/features"

// Datos de la pestaña "Costos" de /actividad-ia y de su exportación CSV
// (app/api/admin/api-costs/route.ts). Lee la vista api_call_costs (migración
// 144): las llamadas del dashboard más las corridas de los agentes.
// Siempre con el cliente admin y DESPUÉS de verificar rol admin.
//
// SIN "use server": no es un endpoint.

export const COSTS_PAGE_SIZE = 50
export const COSTS_EXPORT_MAX = 20_000
const AGG_MAX = 50_000
// México centro no tiene horario de verano desde 2022.
const TZ_OFFSET_MS = -6 * 3_600_000
const TZ = "-06:00"

// ── Periodo ──────────────────────────────────────────────────────

export const PERIODS = [
  { key: "mes", label: "Este mes" },
  { key: "7d", label: "7 días" },
  { key: "30d", label: "30 días" },
  { key: "90d", label: "90 días" },
  { key: "mes-pasado", label: "Mes pasado" },
] as const
export type PeriodKey = (typeof PERIODS)[number]["key"]

export type Period = {
  key: PeriodKey
  label: string
  from: Date            // inclusivo
  to: Date              // exclusivo
  prevFrom: Date
  prevTo: Date
  days: string[]        // YYYY-MM-DD (hora de CDMX), del primero al último
  monthDays?: number    // solo "Este mes": días del mes (para la proyección)
}

const ymd = (d: Date) => new Date(d.getTime() + TZ_OFFSET_MS).toISOString().slice(0, 10)
const startOfLocalDay = (s: string) => new Date(`${s}T00:00:00${TZ}`)
const addDays = (s: string, n: number) => { const t = new Date(`${s}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10) }
export const localDay = ymd

export function resolvePeriod(raw: string | undefined, now = new Date()): Period {
  const key = (PERIODS.find((p) => p.key === raw)?.key ?? "mes") as PeriodKey
  const label = PERIODS.find((p) => p.key === key)!.label
  const today = ymd(now)
  const tomorrow = addDays(today, 1)
  let fromDay: string, toDay: string, monthDays: number | undefined
  if (key === "mes" || key === "mes-pasado") {
    const [y, m] = today.split("-").map(Number)
    const first = key === "mes" ? new Date(Date.UTC(y, m - 1, 1)) : new Date(Date.UTC(y, m - 2, 1))
    fromDay = first.toISOString().slice(0, 10)
    const nextMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1)).toISOString().slice(0, 10)
    toDay = key === "mes" ? tomorrow : nextMonth
    if (key === "mes") monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate()
  } else {
    const n = key === "7d" ? 7 : key === "30d" ? 30 : 90
    fromDay = addDays(tomorrow, -n)
    toDay = tomorrow
  }
  const days: string[] = []
  for (let d = fromDay; d < toDay; d = addDays(d, 1)) days.push(d)
  const from = startOfLocalDay(fromDay), to = startOfLocalDay(toDay)
  // Periodo anterior del mismo largo (para "Este mes": el mismo tramo del mes pasado).
  let prevFrom: Date, prevTo: Date
  if (key === "mes" || key === "mes-pasado") {
    const f = new Date(`${fromDay}T00:00:00Z`)
    const prevFirst = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() - 1, 1)).toISOString().slice(0, 10)
    prevFrom = startOfLocalDay(prevFirst)
    prevTo = key === "mes" ? startOfLocalDay(addDays(prevFirst, days.length)) : from
  } else {
    prevFrom = new Date(from.getTime() - (to.getTime() - from.getTime()))
    prevTo = from
  }
  return { key, label, from, to, prevFrom, prevTo, days, monthDays }
}

// ── Filtros (todos en la URL) ────────────────────────────────────

export type CostFilters = {
  proveedor?: string
  funcion?: string
  persona?: string
  modelo?: string
  estado?: "ok" | "error"
}

const UUID = /^[0-9a-f-]{36}$/i
const SAFE = /^[a-z0-9_.:@/-]{1,120}$/i

export function parseCostFilters(sp: Record<string, string | string[] | undefined>): CostFilters {
  const one = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v)?.trim() || undefined }
  const proveedor = one("proveedor"), funcion = one("funcion"), persona = one("persona"), modelo = one("modelo"), estado = one("estado")
  return {
    proveedor: proveedor && proveedor in PROVIDERS ? proveedor : undefined,
    funcion: funcion && SAFE.test(funcion) ? funcion : undefined,
    persona: persona && UUID.test(persona) ? persona : undefined,
    modelo: modelo && SAFE.test(modelo) ? modelo : undefined,
    estado: estado === "ok" || estado === "error" ? estado : undefined,
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Q = any
function applyFilters(q: Q, f: CostFilters): Q {
  if (f.proveedor) q = q.eq("provider", f.proveedor)
  if (f.funcion) q = q.eq("feature", f.funcion)
  if (f.persona) q = q.eq("profile_id", f.persona)
  if (f.modelo) q = q.eq("model", f.modelo)
  if (f.estado) q = q.eq("ok", f.estado === "ok")
  return q
}

const ROW = "id, created_at, provider, model, feature, profile_id, project_id, ok, http_status, error, duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, units, cost_usd"

export type CostRow = {
  id: string
  created_at: string
  provider: string
  model: string | null
  feature: string
  profile_id: string | null
  project_id: string | null
  ok: boolean
  http_status: number | null
  error: string | null
  duration_ms: number | null
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  units: Record<string, unknown> | null
  cost_usd: number | string | null
}

export function costRowsQuery(db: SupabaseClient, period: Pick<Period, "from" | "to">, f: CostFilters, opts: { count?: boolean } = {}) {
  const q = db.from("api_call_costs").select(ROW, opts.count ? { count: "exact" } : undefined)
    .gte("created_at", period.from.toISOString()).lt("created_at", period.to.toISOString())
  return applyFilters(q, f).order("created_at", { ascending: false })
}

// ── Agregados ────────────────────────────────────────────────────

export type Slice = { key: string; label: string; sub?: string; cost: number; calls: number; unpriced: number }
export type DayPoint = { day: string } & Record<string, number | string>

export type CostSummary = {
  total: number
  prevTotal: number
  calls: number
  errors: number
  unpriced: number         // llamadas sin tarifa (costo desconocido)
  inputTokens: number
  outputTokens: number
  providers: string[]      // con gasto o llamadas en el periodo, en orden fijo
  daily: DayPoint[]
  byFeature: Slice[]
  byModel: Slice[]
  byPerson: Slice[]
  truncated: boolean
}

const num = (v: unknown) => (v == null ? 0 : Number(v) || 0)

// Orden fijo de proveedores: es el orden de color de las series.
export const PROVIDER_ORDER = ["anthropic", "gemini", "apimart", "replicate", "groq", "openai"]

export class MissingTableError extends Error {}

function isMissing(e: { code?: string; message?: string } | null) {
  return !!e && (e.code === "42P01" || e.code === "PGRST205" || /api_call_costs/.test(e.message ?? "") && /exist|schema cache/i.test(e.message ?? ""))
}

async function fetchAll(db: SupabaseClient, period: Pick<Period, "from" | "to">, f: CostFilters, select: string) {
  const out: Record<string, unknown>[] = []
  for (let from = 0; from < AGG_MAX; from += 1000) {
    const q = applyFilters(db.from("api_call_costs").select(select)
      .gte("created_at", period.from.toISOString()).lt("created_at", period.to.toISOString()), f)
    const { data, error } = await q.order("created_at", { ascending: false }).range(from, from + 999)
    if (isMissing(error)) throw new MissingTableError()
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

export async function costSummary(db: SupabaseClient, period: Period, f: CostFilters, names: Map<string, string>): Promise<CostSummary> {
  const [rows, prev] = await Promise.all([
    fetchAll(db, period, f, "created_at, provider, model, feature, profile_id, ok, cost_usd, input_tokens, output_tokens, cache_read_tokens"),
    fetchAll(db, { from: period.prevFrom, to: period.prevTo }, f, "cost_usd"),
  ])

  const daily = new Map<string, DayPoint>(period.days.map((d) => [d, { day: d }]))
  const feat = new Map<string, Slice>(), model = new Map<string, Slice>(), person = new Map<string, Slice>()
  const seen = new Set<string>()
  let total = 0, errors = 0, unpriced = 0, inputTokens = 0, outputTokens = 0

  const bump = (m: Map<string, Slice>, key: string, label: string, sub: string | undefined, cost: number | null) => {
    const s = m.get(key) ?? { key, label, sub, cost: 0, calls: 0, unpriced: 0 }
    s.calls++
    if (cost == null) s.unpriced++
    else s.cost += cost
    m.set(key, s)
  }

  for (const r of rows) {
    const cost = r.cost_usd == null ? null : num(r.cost_usd)
    const provider = String(r.provider)
    seen.add(provider)
    if (cost != null) total += cost
    else unpriced++
    if (!r.ok) errors++
    inputTokens += num(r.input_tokens) + num(r.cache_read_tokens)
    outputTokens += num(r.output_tokens)

    const p = daily.get(localDay(new Date(String(r.created_at))))
    if (p && cost != null) p[provider] = num(p[provider]) + cost

    const fi = featureInfo(String(r.feature))
    bump(feat, String(r.feature), fi.label, fi.area, cost)
    const m = (r.model as string | null) ?? "—"
    bump(model, `${provider}|${m}`, m, PROVIDERS[provider] ?? provider, cost)
    const pid = (r.profile_id as string | null) ?? ""
    bump(person, pid, pid ? names.get(pid) ?? "Perfil borrado" : "Sin sesión (automático)", undefined, cost)
  }

  const sort = (m: Map<string, Slice>) => [...m.values()].sort((a, b) => b.cost - a.cost || b.calls - a.calls)
  const providers = PROVIDER_ORDER.filter((p) => seen.has(p)).concat([...seen].filter((p) => !PROVIDER_ORDER.includes(p)))
  const points = [...daily.values()].map((p) => { for (const pr of providers) p[pr] = num(p[pr]); return p })

  return {
    total,
    prevTotal: prev.reduce((n, r) => n + num(r.cost_usd), 0),
    calls: rows.length,
    errors,
    unpriced,
    inputTokens,
    outputTokens,
    providers,
    daily: points,
    byFeature: sort(feat),
    byModel: sort(model),
    byPerson: sort(person),
    truncated: rows.length >= AGG_MAX,
  }
}

// Opciones de los filtros: lo que aparece en el periodo.
export function filterOptions(s: CostSummary) {
  return {
    features: s.byFeature.map((x) => ({ value: x.key, label: `${x.sub} · ${x.label}` })).sort((a, b) => a.label.localeCompare(b.label)),
    models: s.byModel.map((x) => ({ value: x.label, label: x.label })).filter((x) => x.value !== "—").sort((a, b) => a.label.localeCompare(b.label)),
    people: s.byPerson.filter((x) => x.key).map((x) => ({ value: x.key, label: x.label })).sort((a, b) => a.label.localeCompare(b.label)),
  }
}

// ── Formato ──────────────────────────────────────────────────────

export function fmtUsd(v: number | null | undefined, opts: { compact?: boolean } = {}): string {
  if (v == null) return "—"
  if (v === 0) return "$0.00"
  const a = Math.abs(v)
  const digits = a >= 100 ? 0 : a >= 1 ? 2 : a >= 0.01 ? 3 : 4
  if (opts.compact && a >= 1000) return `$${(v / 1000).toFixed(1)}K`
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: Math.min(digits, 2), maximumFractionDigits: digits })}`
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}K`
  return n.toLocaleString("es-MX")
}

// "Uso" de una fila en palabras cortas: tokens, audio o imágenes.
export function usageText(r: Pick<CostRow, "input_tokens" | "output_tokens" | "cache_read_tokens" | "units">): string {
  const u = r.units ?? {}
  const parts: string[] = []
  if (r.input_tokens || r.output_tokens || r.cache_read_tokens) parts.push(`${fmtTokens(r.input_tokens + r.cache_read_tokens)} → ${fmtTokens(r.output_tokens)} tok`)
  if (typeof u.audio_seconds === "number") parts.push(`${Math.round(u.audio_seconds)} s de audio`)
  if (typeof u.images === "number") parts.push(`${u.images} ${u.images === 1 ? "imagen" : "imágenes"}`)
  if (typeof u.video_seconds === "number" && u.video_seconds) parts.push(`${u.video_seconds} s de video`)
  return parts.join(" · ") || "—"
}
