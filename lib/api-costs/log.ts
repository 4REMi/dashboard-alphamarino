import { after } from "next/server"
import Anthropic, { type ClientOptions } from "@anthropic-ai/sdk"
import { createAdminClient } from "@/lib/supabase/admin"
import { createClient } from "@/lib/supabase/server"
import { estimateCost, replicateImageCost } from "@/lib/api-costs/pricing"
import { estimateImageCostUsd, estimateVideoCostUsd } from "@/lib/actions/ad-nodes/providers/pricing"
import type { FeatureKey } from "@/lib/api-costs/features"
import { getTrustedProfileId } from "@/lib/trusted-context"

// Registro de costos de APIs externas (tabla api_calls, migración 144).
//
// Tres formas de usarlo, según cómo llama cada archivo al proveedor:
//   - Claude:            anthropicClient({ feature }) en lugar de new Anthropic().
//   - fetch a mano:      trackedFetch({ feature })(url, init) en lugar de fetch()
//                        (Gemini, Groq, Replicate, APIMart).
//   - costo ya conocido: recordApiCall({ feature }, { … }).
//
// trackedFetch lee el uso que reporta el proveedor (tokens, segundos de
// audio) en una copia de la respuesta, calcula el costo con
// lib/api-costs/pricing.ts y guarda la fila en after(): no suma latencia y si
// falla no rompe la llamada original. Los reintentos del SDK quedan como
// filas separadas (los fallidos con costo 0).
//
// La persona se toma de la sesión de Supabase de la petición en curso; donde
// no hay sesión (cron, webhooks, bot de Telegram) queda vacía, salvo que se
// pase `profileId`.
//
// SIN "use server" a propósito: nada de esto debe ser un endpoint.

export type CallContext = {
  feature: FeatureKey
  profileId?: string | null
  projectId?: string | null
}

export type ApiCallEntry = {
  provider: string
  model?: string | null
  ok: boolean
  httpStatus?: number | null
  error?: string | null
  durationMs?: number | null
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  units?: Record<string, unknown> | null
  // undefined = calcularlo con la tabla de tarifas; null = no se conoce.
  costUsd?: number | null
}

const MAX_ERROR = 500
const clip = (s: string) => (s.length > MAX_ERROR ? `${s.slice(0, MAX_ERROR)}…` : s)
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0)

// Quién provocó la llamada. Se pide ANTES de la llamada (los request APIs no
// siempre se pueden leer dentro de after()); afuera de una petición devuelve null.
async function sessionProfileId(): Promise<string | null> {
  try {
    const supabase = await createClient()
    const { data } = await supabase.auth.getClaims()
    const sub = data?.claims?.sub
    return typeof sub === "string" ? sub : null
  } catch {
    return null
  }
}

// Sin sesión (MCP, Telegram, cron) se usa el perfil autenticado de la
// petición de confianza, si lo hay: así el gasto del MCP queda a nombre de
// quien llamó la herramienta.
function whoFor(ctx: CallContext): Promise<string | null> {
  if (ctx.profileId !== undefined) return Promise.resolve(ctx.profileId)
  const trusted = getTrustedProfileId()
  return sessionProfileId().then((id) => id ?? trusted)
}

// after() solo existe dentro de una petición de Next; afuera (scripts) se
// corre sin esperar.
function schedule(task: () => Promise<void>) {
  const run = () => task().catch((e) => console.warn("[api-costs] no se guardó la llamada:", e instanceof Error ? e.message : e))
  try {
    after(run)
  } catch {
    void run()
  }
}

async function insert(ctx: CallContext, profileId: string | null, e: ApiCallEntry) {
  const usage = {
    inputTokens: int(e.inputTokens),
    outputTokens: int(e.outputTokens),
    cacheReadTokens: int(e.cacheReadTokens),
    cacheWriteTokens: int(e.cacheWriteTokens),
    audioSeconds: typeof e.units?.audio_seconds === "number" ? e.units.audio_seconds : undefined,
  }
  const cost = e.costUsd !== undefined ? e.costUsd : e.ok ? estimateCost(e.model, usage) : 0
  const { error } = await createAdminClient().from("api_calls").insert({
    provider: e.provider,
    model: e.model ?? null,
    feature: ctx.feature,
    profile_id: profileId,
    project_id: ctx.projectId ?? null,
    ok: e.ok,
    http_status: e.httpStatus ?? null,
    error: e.error ? clip(e.error) : null,
    duration_ms: e.durationMs == null ? null : Math.round(e.durationMs),
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    cache_read_tokens: usage.cacheReadTokens,
    cache_write_tokens: usage.cacheWriteTokens,
    units: e.units ?? null,
    cost_usd: cost,
  })
  if (error) throw new Error(error.message)
}

// Registrar una llamada cuyo resultado ya se conoce. El costo puede llegar
// como promesa (p. ej. la API de precios de APIMart): se resuelve en after().
export function recordApiCall(ctx: CallContext, entry: Omit<ApiCallEntry, "costUsd"> & { costUsd?: number | null | Promise<number | null> }) {
  const who = whoFor(ctx)
  schedule(async () => {
    const costUsd = await Promise.resolve(entry.costUsd).catch(() => null)
    await insert(ctx, await who, { ...entry, costUsd })
  })
}

// ── Lectura del uso por proveedor ────────────────────────────────

type Parsed = Omit<ApiCallEntry, "ok" | "httpStatus" | "durationMs">

function bodyJson(init?: RequestInit): Record<string, unknown> | null {
  if (typeof init?.body !== "string") return null
  try { return JSON.parse(init.body) as Record<string, unknown> } catch { return null }
}

function errorText(j: unknown, status: number): string {
  const err = (j as { error?: unknown } | null)?.error
  const detail = (j as { detail?: unknown } | null)?.detail
  if (typeof err === "string") return err
  if (typeof detail === "string") return detail
  const msg = (err as { message?: unknown } | undefined)?.message
  return typeof msg === "string" ? msg : `HTTP ${status}`
}

type Matcher = {
  provider: string
  test: (url: URL, method: string) => boolean
  parse: (j: unknown, url: URL, init?: RequestInit) => Parsed | Promise<Parsed>
}

const MATCHERS: Matcher[] = [
  {
    provider: "anthropic",
    test: (u, m) => m === "POST" && u.hostname === "api.anthropic.com" && /\/v1\/messages\/?$/.test(u.pathname),
    parse: (j, _u, init) => {
      const r = j as { model?: string; usage?: Record<string, number> } | null
      const usage = r?.usage ?? {}
      return {
        provider: "anthropic",
        model: r?.model ?? (bodyJson(init)?.model as string | undefined) ?? null,
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        cacheReadTokens: usage.cache_read_input_tokens,
        cacheWriteTokens: usage.cache_creation_input_tokens,
      }
    },
  },
  {
    provider: "gemini",
    test: (u, m) => m === "POST" && u.hostname === "generativelanguage.googleapis.com" && /:generateContent$/.test(u.pathname),
    parse: (j, u) => {
      const r = j as { modelVersion?: string; usageMetadata?: Record<string, number> } | null
      const meta = r?.usageMetadata ?? {}
      const cached = int(meta.cachedContentTokenCount)
      return {
        provider: "gemini",
        model: r?.modelVersion || decodeURIComponent(u.pathname.match(/\/models\/([^:/]+):/)?.[1] ?? "") || null,
        inputTokens: Math.max(0, int(meta.promptTokenCount) - cached),
        cacheReadTokens: cached,
        outputTokens: int(meta.candidatesTokenCount) + int(meta.thoughtsTokenCount),
      }
    },
  },
  {
    provider: "groq",
    test: (u, m) => m === "POST" && u.hostname === "api.groq.com" && /\/audio\/(transcriptions|translations)$/.test(u.pathname),
    parse: (j, _u, init) => {
      const r = j as { duration?: number } | null
      const model = init?.body instanceof FormData ? String(init.body.get("model") ?? "") || null : null
      return { provider: "groq", model, units: typeof r?.duration === "number" ? { audio_seconds: r.duration } : null }
    },
  },
  {
    // Replicate: se registra al crear la predicción (consultar su estado no cobra).
    provider: "replicate",
    test: (u, m) => m === "POST" && u.hostname === "api.replicate.com" && /\/predictions\/?$/.test(u.pathname),
    parse: (j, u, init) => {
      const model = u.pathname.match(/\/models\/([^/]+\/[^/]+)\/predictions/)?.[1]
        ?? (j as { model?: string } | null)?.model ?? (bodyJson(init)?.version as string | undefined) ?? null
      return { provider: "replicate", model, units: { images: 1 }, costUsd: j && model ? replicateImageCost(model) : null }
    },
  },
  {
    // APIMart: imagen y video se cobran por trabajo (tarifa de su API de
    // precios); el chat trae tokens pero no hay tarifa por token aquí.
    provider: "apimart",
    test: (u, m) => m === "POST" && u.hostname === "api.apimart.ai" && /\/v1\/(images\/generations|videos\/generations|chat\/completions)$/.test(u.pathname),
    parse: async (j, u, init) => {
      const body = bodyJson(init) ?? {}
      const model = typeof body.model === "string" ? body.model : null
      if (u.pathname.endsWith("/chat/completions")) {
        const usage = (j as { usage?: Record<string, number> } | null)?.usage ?? {}
        return { provider: "apimart", model, inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, costUsd: null }
      }
      if (!j || !model) return { provider: "apimart", model }
      if (u.pathname.includes("/videos/")) {
        const seconds = Number(body.duration ?? body.duration_seconds ?? 0) || 0
        const cost = await estimateVideoCostUsd(model, String(body.resolution ?? ""), seconds).catch(() => null)
        return { provider: "apimart", model, units: { video_seconds: seconds }, costUsd: cost }
      }
      const images = typeof body.n === "number" && body.n > 0 ? body.n : 1
      const per = await estimateImageCostUsd(model, String(body.size ?? body.aspect_ratio ?? "1:1")).catch(() => null)
      return { provider: "apimart", model, units: { images }, costUsd: per == null ? null : per * images }
    },
  },
]

function urlOf(input: string | URL | Request): URL | null {
  try { return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url) } catch { return null }
}

// Un fetch que registra las llamadas cobrables a Claude, Gemini, Groq,
// Replicate y APIMart. Las
// demás (subir archivos, consultar estado…) pasan sin registrarse.
export function trackedFetch(ctx: CallContext): typeof fetch {
  return async (input, init) => {
    const url = urlOf(input)
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    const matcher = url ? MATCHERS.find((m) => m.test(url, method)) : undefined
    if (!matcher || !url) return fetch(input, init)

    const who = whoFor(ctx)
    const started = Date.now()
    let res: Response
    try {
      res = await fetch(input, init)
    } catch (e) {
      const durationMs = Date.now() - started
      schedule(async () => {
        const parsed = await matcher.parse(null, url, init)
        await insert(ctx, await who, { ...parsed, ok: false, error: e instanceof Error ? e.message : String(e), durationMs, costUsd: 0 })
      })
      throw e
    }

    const copy = res.clone()
    schedule(async () => {
      const isJson = (copy.headers.get("content-type") ?? "").includes("json")
      const j = isJson ? await copy.json().catch(() => null) : null
      const durationMs = Date.now() - started
      const parsed = await matcher.parse(j, url, init)
      await insert(ctx, await who, {
        ...parsed,
        ok: res.ok,
        httpStatus: res.status,
        error: res.ok ? null : errorText(j, res.status),
        durationMs,
        // Fallida: no se cobra. Respuesta en streaming: no trae el uso en un
        // JSON, se registra sin costo.
        costUsd: !res.ok ? 0 : !isJson ? null : parsed.costUsd,
      })
    })
    return res
  }
}

// Cliente de Claude que registra cada llamada (mismas opciones que new Anthropic()).
export function anthropicClient(ctx: CallContext, opts: ClientOptions = {}): Anthropic {
  return new Anthropic({ ...opts, fetch: trackedFetch(ctx) })
}
