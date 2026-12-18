// Tarifas de las APIs externas que paga el dashboard. De aquí sale el costo
// estimado de cada fila de api_calls (lib/api-costs/log.ts) y la tabla
// "Tarifas usadas" de /actividad-ia → Costos.
//
// Para cambiar un precio o agregar un modelo, edita SOLO este archivo. El
// costo se guarda al momento de la llamada: cambiar una tarifa no recalcula
// el historial.
//
// `source`:
//   - "oficial":  lista de precios del proveedor.
//   - "terceros": no se pudo leer la página oficial; viene de comparativos
//                 publicados. Confírmalo contra el proveedor cuando puedas.
//
// SIN "use server": no es un endpoint.

export type PriceSource = "oficial" | "terceros"

// USD por millón de tokens.
type TokenPrice = { input: number; output: number; cacheRead?: number; cacheWrite?: number }

export type TokenRate = TokenPrice & {
  kind: "tokens"
  provider: string
  label: string
  source: PriceSource
  checked: string                        // cuándo se revisó (YYYY-MM-DD)
  // Prompt de más de `threshold` tokens de entrada: se cobra a otra tarifa.
  longContext?: { threshold: number } & TokenPrice
  // Cambio de precio programado (fecha en UTC, inclusive).
  changes?: ({ from: string } & TokenPrice)[]
  note?: string
}

export type AudioRate = {
  kind: "audio"
  provider: string
  label: string
  perHour: number                        // USD por hora de audio
  minSeconds: number                     // mínimo que cobra por petición
  source: PriceSource
  checked: string
  note?: string
}

export type Rate = TokenRate | AudioRate

const ANTHROPIC = { kind: "tokens" as const, provider: "anthropic", source: "oficial" as const, checked: "2026-11-03" }
const GEMINI = { kind: "tokens" as const, provider: "gemini", source: "terceros" as const, checked: "2026-12-18" }

// La clave es el id del modelo o su prefijo (se toma el prefijo más largo que
// coincida: "claude-haiku-4-5-20251001" usa "claude-haiku-4-5").
export const RATES: Record<string, Rate> = {
  // ── Claude (Anthropic) ────────────────────────────────────────────
  "claude-fable-5-2":  { ...ANTHROPIC, label: "Claude Fable 5.2", input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-5":   { ...ANTHROPIC, label: "Claude Opus 5.5", input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5":     { ...ANTHROPIC, label: "Claude Opus 5", input: 5, output: 25 },
  "claude-opus-4-8":   { ...ANTHROPIC, label: "Claude Opus 4.8", input: 5, output: 25 },
  "claude-opus-4-7":   { ...ANTHROPIC, label: "Claude Opus 4.7", input: 5, output: 25 },
  "claude-opus-4-6":   { ...ANTHROPIC, label: "Claude Opus 4.6", input: 5, output: 25 },
  "claude-sonnet-5-5": { ...ANTHROPIC, label: "Claude Sonnet 5.5", input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5":   { ...ANTHROPIC, label: "Claude Sonnet 5", input: 2, output: 10 },
  "claude-sonnet-4-6": { ...ANTHROPIC, label: "Claude Sonnet 4.6", input: 3, output: 15 },
  "claude-haiku-5-5":  {
    ...ANTHROPIC, label: "Claude Haiku 5.5", input: 0.1, output: 0.5,
    longContext: { threshold: 100_000, input: 0.5, output: 2.5 },
    note: "Prompts de más de 100K tokens: $0.50 / $2.50.",
  },
  "claude-haiku-4-5":  { ...ANTHROPIC, label: "Claude Haiku 4.5", input: 1, output: 5 },

  // ── Gemini (Google) ───────────────────────────────────────────────
  // El audio y el video de entrada pueden tener otra tarifa que el texto; aquí
  // se usa la de texto, así que esas filas son aproximadas.
  "gemini-3.8-flash": {
    ...GEMINI, label: "Gemini 3.8 Flash", input: 0.75, output: 3.75,
    changes: [{ from: "2027-01-01", input: 1.5, output: 7.5 }],
    note: "Sube a $1.50 / $7.50 el 1 de enero de 2027.",
  },
  "gemini-3-flash":       { ...GEMINI, label: "Gemini 3 Flash", input: 0.5, output: 3 },
  "gemini-3.1-pro":       { ...GEMINI, label: "Gemini 3.1 Pro", input: 2, output: 12 },
  "gemini-transcribe-1":  { ...GEMINI, label: "Gemini Transcribe 1", input: 1.25, output: 7.5 },
  "gemini-2.5-pro":       { ...GEMINI, label: "Gemini 2.5 Pro", input: 1.25, output: 10 },
  "gemini-2.5-flash-lite": { ...GEMINI, label: "Gemini 2.5 Flash-Lite", input: 0.1, output: 0.4 },
  "gemini-2.5-flash":     { ...GEMINI, label: "Gemini 2.5 Flash", input: 0.3, output: 2.5 },

  // ── Groq (transcripción) ──────────────────────────────────────────
  "whisper-large-v3-turbo": { kind: "audio", provider: "groq", label: "Whisper Large v3 Turbo (Groq)", perHour: 0.04, minSeconds: 10, source: "terceros", checked: "2026-12-18" },
  "whisper-large-v3":       { kind: "audio", provider: "groq", label: "Whisper Large v3 (Groq)", perHour: 0.111, minSeconds: 10, source: "terceros", checked: "2026-12-18" },
}

// Sin tarifa en este archivo (su costo queda en NULL):
// - APIMart: el costo de cada imagen o video lo da su propia API de precios
//   (lib/actions/ad-nodes/providers/pricing.ts) al momento de enviar el
//   trabajo; el chat (GPT-5 vía APIMart) no tiene tarifa por token aquí.
// - Replicate (google/nano-banana-pro): cobra por imagen generada; falta
//   confirmar la tarifa. Agrégala como `REPLICATE_PER_IMAGE` cuando la tengas.
export const REPLICATE_PER_IMAGE: Record<string, number> = {}

export function findRate(model: string | null | undefined): { key: string; rate: Rate } | null {
  if (!model) return null
  const m = model.replace(/^models\//, "").toLowerCase()
  let best: string | null = null
  for (const key of Object.keys(RATES)) {
    if ((m === key || m.startsWith(`${key}-`) || m.startsWith(`${key}@`)) && (!best || key.length > best.length)) best = key
  }
  return best ? { key: best, rate: RATES[best] } : null
}

export type Usage = {
  inputTokens?: number      // sin contar lo leído o escrito en caché
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  audioSeconds?: number
}

function priceAt(rate: TokenRate, at: Date, promptTokens: number): TokenPrice {
  let p: TokenPrice = rate
  for (const c of rate.changes ?? []) if (at.getTime() >= Date.parse(`${c.from}T00:00:00Z`)) p = c
  if (rate.longContext && promptTokens > rate.longContext.threshold) p = rate.longContext
  return p
}

// Costo en USD, o null si no hay tarifa para ese modelo.
export function estimateCost(model: string | null | undefined, u: Usage, at = new Date()): number | null {
  const found = findRate(model)
  if (!found) return null
  const { rate } = found
  if (rate.kind === "audio") {
    if (u.audioSeconds == null) return null
    return (Math.max(u.audioSeconds, rate.minSeconds) / 3600) * rate.perHour
  }
  const input = u.inputTokens ?? 0, output = u.outputTokens ?? 0
  const read = u.cacheReadTokens ?? 0, write = u.cacheWriteTokens ?? 0
  const p = priceAt(rate, at, input + read + write)
  const cacheRead = p.cacheRead ?? p.input * 0.1
  const cacheWrite = p.cacheWrite ?? p.input * 1.25
  return (input * p.input + output * p.output + read * cacheRead + write * cacheWrite) / 1_000_000
}

// Costo de N imágenes de Replicate, o null si falta la tarifa del modelo.
export function replicateImageCost(model: string, images = 1): number | null {
  const p = REPLICATE_PER_IMAGE[model]
  return p == null ? null : p * images
}
