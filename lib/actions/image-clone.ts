"use server"

import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import Anthropic from "@anthropic-ai/sdk"
import { saveAd } from "@/lib/actions/ad-lab"
import type { ImageClone, ImageCloneLine, MetaAdResult, BrandBrain, VisualDirection } from "@/lib/types"
import { anthropicClient, recordApiCall } from "@/lib/api-costs/log"
import { replicateImageCost } from "@/lib/api-costs/pricing"
import { estimateImageCostUsd } from "@/lib/actions/ad-nodes/providers/pricing"

const REPLICATE_BASE = "https://api.replicate.com/v1"
const REPLICATE_MODEL = "google/nano-banana-pro"

async function assertAuth() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("No autenticado")
  return { supabase, user }
}

// ── Storage mirror ────────────────────────────────────────────

async function mirrorGeneratedImages(cloneId: string, sourceUrls: string[]): Promise<string[]> {
  const adminStorage = createAdminClient()
  const mirrored: string[] = []
  // Round-unique prefix — a clone can now go through several generate/review
  // rounds ("Guardar y generar otra tanda"), and without this a later round's
  // gen-0/gen-1/... paths would overwrite (upsert: true) an earlier round's
  // already-accepted images living at the same path.
  const roundToken = Date.now().toString(36)

  for (let i = 0; i < sourceUrls.length; i++) {
    try {
      const res = await fetch(sourceUrls[i], { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) { mirrored.push(sourceUrls[i]); continue }
      const buffer      = await res.arrayBuffer()
      const contentType = res.headers.get("content-type") ?? "image/jpeg"
      const ext         = (contentType.split("/")[1]?.split(";")[0] ?? "jpg").slice(0, 4)
      const path        = `image-clones/${cloneId}/${roundToken}-gen-${i}.${ext}`
      const { error }   = await adminStorage.storage
        .from("ad-lab")
        .upload(path, buffer, { contentType, upsert: true })
      if (error) { mirrored.push(sourceUrls[i]); continue }
      const { data: { publicUrl } } = adminStorage.storage.from("ad-lab").getPublicUrl(path)
      mirrored.push(publicUrl)
    } catch {
      mirrored.push(sourceUrls[i]) // fallback to original if mirror fails
    }
  }

  return mirrored
}

// Extracts the "ad-lab" bucket storage path from a public URL produced by
// mirrorGeneratedImages(), or null for anything else (e.g. a Replicate URL
// we fell back to keeping because the mirror upload itself failed).
function extractStoragePath(publicUrl: string): string | null {
  const marker = "/storage/v1/object/public/ad-lab/"
  const idx = publicUrl.indexOf(marker)
  return idx === -1 ? null : publicUrl.slice(idx + marker.length)
}

async function deleteMirroredImages(urls: string[]): Promise<void> {
  const paths = urls.map(extractStoragePath).filter((p): p is string => !!p)
  if (paths.length === 0) return
  const adminStorage = createAdminClient()
  await adminStorage.storage.from("ad-lab").remove(paths)
}

// ── Replicate helpers ─────────────────────────────────────────

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function replicateSubmitWithRetry(input: Record<string, unknown>): Promise<string> {
  let delay = 12_000
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await replicateSubmit(input)
    } catch (err) {
      const msg = String(err).toLowerCase()
      const isThrottled = msg.includes("throttled") || msg.includes("rate limit") || msg.includes("429")
      if (!isThrottled || attempt === 4) throw err
      await sleep(delay)
      delay = Math.min(Math.floor(delay * 1.5), 60_000)
    }
  }
  throw new Error("Max retries exceeded")
}

function replicateHeaders() {
  const token = process.env.REPLICATE_KEY
  if (!token) throw new Error("REPLICATE_KEY no configurado")
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
}

async function replicateSubmit(input: Record<string, unknown>): Promise<string> {
  const started = Date.now()
  const res = await fetch(`${REPLICATE_BASE}/models/${REPLICATE_MODEL}/predictions`, {
    method: "POST",
    headers: replicateHeaders(),
    body: JSON.stringify({ input }),
    cache: "no-store",
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    const message = (err as { detail?: string }).detail ?? `Replicate error ${res.status}`
    recordApiCall({ feature: "clonar_imagen.generar" }, { provider: "replicate", model: REPLICATE_MODEL, ok: false, httpStatus: res.status, error: message, durationMs: Date.now() - started, costUsd: 0 })
    throw new Error(message)
  }
  recordApiCall({ feature: "clonar_imagen.generar" }, { provider: "replicate", model: REPLICATE_MODEL, ok: true, httpStatus: res.status, durationMs: Date.now() - started, units: { images: 1 }, costUsd: replicateImageCost(REPLICATE_MODEL) })
  const data = await res.json() as { id: string }
  return data.id
}

// "poll_error" marks a transient failure of the polling GET itself (network
// blip, rate limit, 5xx) — distinct from Replicate's own "failed" status.
// Treating the two the same used to finalize a multi-variant clone as "done"
// with whatever URLs had succeeded so far the instant ANY one prediction hit
// a bad poll response, silently dropping the rest of the variants.
async function replicatePoll(predictionId: string): Promise<{ status: string; urls?: string[]; error?: string }> {
  const res = await fetch(`${REPLICATE_BASE}/predictions/${predictionId}`, {
    headers: replicateHeaders(),
    cache: "no-store",
  })
  if (!res.ok) return { status: "poll_error" }
  const data = await res.json() as {
    status: string
    output?: string | string[] | null
    error?: string | null
  }
  // Replicate may return a single string or an array of strings
  const raw = data.output
  const urls = Array.isArray(raw) ? raw : raw ? [String(raw)] : []
  return {
    status: data.status,
    urls,
    error: data.error ?? undefined,
  }
}

// ── APIMart helpers (gpt-image-2.5-sunburst) ──────────────────
//
// Deliberadamente duplicado en vez de importar el adaptador de Ad Nodes
// (lib/actions/ad-nodes/providers/apimart.ts) — mismo criterio que ya usa
// este archivo (y ad-scratch.ts) en todo el proyecto: no compartir código
// de generación entre features distintas, aunque el proveedor sea el
// mismo. Contrato confirmado contra docs.apimart.ai/api-reference/images/gpt-image-2.5/generation
// (no adivinado): async, POST /v1/images/generations → task_id, GET
// /v1/tasks/{task_id} para el resultado. Acepta hasta 16 imágenes de
// referencia vía image_urls (más que el tope de 8 que impone Replicate) y
// puede generar 1-4 imágenes en una sola llamada (`n`), a diferencia de
// Replicate, que solo genera 1 por predicción — por eso APIMart se somete
// una sola vez por clon en vez de N veces secuenciales.
const APIMART_BASE = "https://api.apimart.ai/v1"
const APIMART_MODEL = "gpt-image-2.5-sunburst" // precisión de edición — vs. "-flare" (rápido, uso diario)

function apimartHeaders() {
  const token = process.env.APIMART_API_KEY
  if (!token) throw new Error("APIMART_API_KEY no configurado")
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
}

function apimartErrorMessage(value: unknown): string | null {
  if (!value) return null
  if (typeof value === "string") return value
  if (typeof value === "object" && "message" in value && typeof (value as { message?: unknown }).message === "string") {
    return (value as { message: string }).message
  }
  try { return JSON.stringify(value) } catch { return String(value) }
}

interface ApimartTaskResponse {
  task_id?: string
  id?: string
  status?: string
  result?: { images?: { url: string | string[] }[] }
  error?: string | { message?: string }
  error_message?: string
  message?: string
  data?: ApimartTaskResponse | ApimartTaskResponse[]
}

// data puede llegar como objeto plano o como arreglo de un elemento —
// confirmado contra logs reales al construir el adaptador de Ad Nodes; se
// trata igual aquí por si aplica al mismo endpoint de imágenes.
function apimartUnwrap(data: ApimartTaskResponse): ApimartTaskResponse {
  if (!data.data) return data
  return Array.isArray(data.data) ? (data.data[0] ?? data) : data.data
}

async function apimartSubmit(input: Record<string, unknown>): Promise<string> {
  const started = Date.now()
  const res = await fetch(`${APIMART_BASE}/images/generations`, {
    method: "POST",
    headers: apimartHeaders(),
    body: JSON.stringify({ model: APIMART_MODEL, ...input }),
    cache: "no-store",
  })
  if (!res.ok) {
    const err = apimartUnwrap(await res.json().catch(() => ({})) as ApimartTaskResponse)
    const message = apimartErrorMessage(err.error) ?? apimartErrorMessage(err.message) ?? `APIMart error ${res.status}`
    recordApiCall({ feature: "clonar_imagen.generar" }, { provider: "apimart", model: APIMART_MODEL, ok: false, httpStatus: res.status, error: message, durationMs: Date.now() - started, costUsd: 0 })
    throw new Error(message)
  }
  const images = typeof input.n === "number" && input.n > 0 ? input.n : 1
  const costUsd = estimateImageCostUsd(APIMART_MODEL, String(input.size ?? "1:1")).then((p) => (p == null ? null : p * images))
  recordApiCall({ feature: "clonar_imagen.generar" }, { provider: "apimart", model: APIMART_MODEL, ok: true, httpStatus: res.status, durationMs: Date.now() - started, units: { images }, costUsd })
  const parsed = await res.json() as ApimartTaskResponse
  const raw = apimartUnwrap(parsed)
  const jobId = raw.task_id ?? raw.id
  if (!jobId) throw new Error(`APIMart no regresó un task_id — respuesta: ${JSON.stringify(parsed).slice(0, 500)}`)
  return jobId
}

async function apimartPoll(taskId: string): Promise<{ status: string; urls?: string[]; error?: string }> {
  const res = await fetch(`${APIMART_BASE}/tasks/${taskId}?language=es`, {
    headers: apimartHeaders(),
    cache: "no-store",
  })
  if (!res.ok) return { status: "poll_error" }
  const data = apimartUnwrap(await res.json() as ApimartTaskResponse)

  if (data.status === "failed" || data.status === "cancelled") {
    return { status: "failed", error: apimartErrorMessage(data.error) ?? data.error_message ?? `APIMart: ${data.status}` }
  }

  const urls = (data.result?.images ?? []).flatMap((img) => Array.isArray(img.url) ? img.url : [img.url])
  if (urls.length > 0) return { status: "succeeded", urls }
  return { status: "processing" }
}

// ── Image URL validation ──────────────────────────────────────

/**
 * Returns true if the URL is reachable and responds with a raster image
 * content-type that Replicate accepts. SVGs and non-image responses are
 * rejected. Falls back to true for URLs we can't HEAD (e.g. some CDNs
 * drop HEAD), so we only filter clear failures.
 */
async function isValidReplicateImageUrl(url: string): Promise<boolean> {
  if (!url.startsWith("http")) return false
  // Reject SVGs early — Replicate doesn't support them
  if (/\.svg(\?|$)/i.test(url)) return false
  try {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(6_000) })
    if (res.status === 405) return true // HEAD not allowed → assume valid
    if (!res.ok) return false
    const ct = res.headers.get("content-type") ?? ""
    // Accept image/* but not SVG; if no content-type header, give benefit of doubt
    if (!ct) return true
    return ct.startsWith("image/") && !ct.includes("svg")
  } catch {
    return true // network timeout / CORS on HEAD → assume valid, let Replicate decide
  }
}

async function validateLogoUrl(url: string): Promise<{ valid: boolean; reason: string }> {
  if (!url.startsWith("http")) return { valid: false, reason: "URL no comienza con http" }
  if (/\.svg(\?|$)/i.test(url)) return { valid: false, reason: "SVG no soportado por Replicate" }
  try {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(6_000) })
    if (res.status === 405) return { valid: true, reason: "HEAD 405 → asumiendo válida" }
    if (!res.ok) return { valid: false, reason: `HTTP ${res.status} ${res.statusText}` }
    const ct = res.headers.get("content-type") ?? ""
    if (!ct) return { valid: true, reason: "Sin content-type → asumiendo válida" }
    if (!ct.startsWith("image/")) return { valid: false, reason: `Content-Type no es imagen: "${ct}"` }
    if (ct.includes("svg")) return { valid: false, reason: `SVG detectado en content-type: "${ct}"` }
    return { valid: true, reason: `OK — ${ct}` }
  } catch (e) {
    return { valid: true, reason: `Timeout/error de red → asumiendo válida: ${e}` }
  }
}

// ── Claude Vision helpers ─────────────────────────────────────

type BrainContext = Pick<BrandBrain, "name" | "industry" | "language" | "tone_of_voice" | "usps" | "key_benefits" | "pain_points" | "target_audience" | "ctas" | "brand_colors" | "logo_url" | "logo_square_url" | "logo_horizontal_url">

// Descarga una imagen y la convierte al bloque de visión que pide la API
// de Anthropic (base64, no URL directa). Compartido por
// extractAndAdaptWithClaude y generateVisualDirection — antes cada uno lo
// hacía inline por separado.
async function downloadImageAsClaudeBlock(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`No se pudo descargar la imagen (${url}): HTTP ${res.status}`)
  const buffer = await res.arrayBuffer()
  const base64 = Buffer.from(buffer).toString("base64")
  const rawType = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim()
  const mediaType = (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(rawType) ? rawType : "image/jpeg") as "image/jpeg" | "image/png" | "image/webp" | "image/gif"
  return { type: "image" as const, source: { type: "base64" as const, media_type: mediaType, data: base64 } }
}

function langInstruction(lang: string | null | undefined): string {
  if (!lang) return ""
  const l = lang.toLowerCase().trim()
  const isEn = l === "en" || l.includes("engl") || l.includes("inglés") || l.includes("ingles")
  const isEs = l === "es" || l.includes("span") || l.includes("español") || l.includes("espanol")
  if (isEn) return "CRITICAL — OUTPUT LANGUAGE: Write ALL adapted text in English. Do NOT use Spanish under any circumstance."
  if (isEs) return "CRÍTICO — IDIOMA DE SALIDA: Escribe TODA la adaptación en español. No uses inglés bajo ninguna circunstancia."
  return `CRITICAL — OUTPUT LANGUAGE: Write ALL adapted text in this language: ${lang}.`
}

async function extractAndAdaptWithClaude(
  imageUrl: string,
  brain: BrainContext,
  angulo?: string,
): Promise<ImageCloneLine[]> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")

  const client = anthropicClient({ feature: "clonar_imagen.extraer" }, { apiKey })

  const usps     = (brain.usps         ?? []).join(", ") || "—"
  const benefits = (brain.key_benefits ?? []).join(", ") || "—"
  const pains    = (brain.pain_points   ?? []).join(", ") || "—"
  const ctas     = (brain.ctas          ?? []).join(", ") || "—"

  const anguloBlock = angulo?.trim()
    ? `\nÁNGULO DEL CREATIVO:\n"${angulo.trim()}"\nTen en cuenta este ángulo al adaptar el copy: que el mensaje refleje este objetivo sin perder el tono de voz de la marca.\n`
    : ""

  const langBlock = langInstruction(brain.language)

  const prompt = `Eres un experto en publicidad digital y copywriting.
${langBlock ? `\n${langBlock}\n` : ""}
PASO 1 — EXTRAE todos los elementos de texto visibles en este anuncio de imagen. Incluye: headline, subheadline, body copy, CTA, tags, precios, disclaimers, y cualquier texto visible. Omite textos puramente decorativos o ilegibles.

PASO 2 — ADAPTA cada elemento al Brand Brain de la marca destino. Mantén la función comunicativa de cada elemento (un headline sigue siendo headline, un CTA sigue siendo CTA). Adapta el producto, los beneficios, el tono y el lenguaje al nuevo contexto de marca.
${anguloBlock}
MARCA DESTINO:
- Nombre: ${brain.name}
- Industria: ${brain.industry ?? "—"}
- Idioma: ${brain.language ?? "español"}
- Tono de voz: ${brain.tone_of_voice ?? "—"}
- USPs: ${usps}
- Beneficios clave: ${benefits}
- Dolores del cliente: ${pains}
- Audiencia objetivo: ${brain.target_audience ?? "—"}
- CTAs: ${ctas}

Devuelve ÚNICAMENTE un array JSON válido (sin markdown, sin texto extra) donde cada elemento tenga este formato exacto:
{"element": "<tipo de elemento, e.g. Headline>", "original": "<texto exacto del anuncio>", "adapted": "<texto adaptado para la marca — en ${brain.language ?? "español"}>"}`

  const imageRes = await fetch(imageUrl, { signal: AbortSignal.timeout(15_000) })
  if (!imageRes.ok) throw new Error("No se pudo descargar la imagen del anuncio")

  const imageBuffer = await imageRes.arrayBuffer()
  const base64 = Buffer.from(imageBuffer).toString("base64")
  const mediaType = (imageRes.headers.get("content-type") ?? "image/jpeg") as "image/jpeg" | "image/png" | "image/webp" | "image/gif"

  const msg = await client.messages.create({
    model: "claude-opus-4-7",
    max_tokens: 2048,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: mediaType, data: base64 },
          },
          { type: "text", text: prompt },
        ],
      },
    ],
  })

  const raw = (msg.content[0] as { type: string; text: string }).text.trim()
  return JSON.parse(raw) as ImageCloneLine[]
}

// Serializa el VisualDirection aprobado a las instrucciones que el
// generador de imagen debe seguir AL PIE DE LA LETRA — reemplaza el
// análisis estructural genérico de las fases 1/2 (ya no hace falta que el
// modelo "adivine" la estructura, ya se decidió en el paso anterior).
function buildDirectionBlock(direction: VisualDirection): string {
  const d = direction.design_diagnosis
  const elementMapLines = Object.entries(direction.element_map)
    .filter(([, v]) => v?.trim())
    .map(([k, v]) => `- ${k}: ${v}`)
    .join("\n")

  return [
    `APPROVED VISUAL DIRECTION — FOLLOW EXACTLY. Do not reinterpret brand colors, background strategy, or layout independently; this direction already resolved those decisions.`,
    `Direction: ${direction.direction_name}\n${direction.summary}`,
    `Core mechanic to preserve: ${d.core_mechanic}`,
    d.retain.length ? `Retain:\n${d.retain.map((r) => `- ${r}`).join("\n")}` : "",
    d.translate.length ? `Translate:\n${d.translate.map((t) => `- ${t}`).join("\n")}` : "",
    `Visual anchor: ${direction.visual_anchor.source} — ${direction.visual_anchor.reason}`,
    `Style: ${direction.style.keywords.join(", ")} (intensity: ${direction.style.intensity})`,
    `Color roles — canvas: ${direction.palette.canvas}; primary text: ${direction.palette.primary_text}; neutral surface: ${direction.palette.neutral_surface}; brand surface: ${direction.palette.brand_surface}; accent: ${direction.palette.accent}; supporting accent: ${direction.palette.supporting_accent}.`,
    `Dominant colors: ${direction.color_logic.dominant.join(", ") || "—"}. Supporting: ${direction.color_logic.supporting.join(", ") || "—"}. Accent-only (budget: ${direction.color_logic.accent_budget}): ${direction.color_logic.accent_only.join(", ") || "—"}.`,
    `Background: ${direction.background_strategy.preserve_literal_environment ? "preserve the literal source environment" : "translate the environment"} — ${direction.background_strategy.destination_treatment}`,
    elementMapLines ? `Layout zones:\n${elementMapLines}` : "",
    `Emphasis — primary: ${direction.emphasis.primary.join(", ") || "—"}; secondary: ${direction.emphasis.secondary.join(", ") || "—"}; tertiary: ${direction.emphasis.tertiary.join(", ") || "—"}.`,
    (d.issues_to_correct.length || direction.avoid.length)
      ? `Avoid:\n${[...d.issues_to_correct, ...direction.avoid].map((a) => `- ${a}`).join("\n")}`
      : "",
  ].filter(Boolean).join("\n\n")
}

function buildGenerationPrompt(
  adaptedLines: ImageCloneLine[],
  brain: BrainContext,
  primaryColor: string | null,
  additionalContext: string,
  direction: VisualDirection | null,
): string {
  const allColors = (brain.brand_colors ?? []).map((c) => c.hex)
  const primary = primaryColor ?? allColors[0] ?? null
  const secondaryColors = allColors.filter((h) => h !== primary)

  // Sin dirección visual aprobada (paso saltado, o clon viejo de antes de
  // esta feature), se cae al bloque de color genérico de siempre — con
  // dirección, el manejo de color YA viene resuelto en buildDirectionBlock,
  // así que este bloque genérico no aplica.
  const colorBlock = !direction && primary
    ? [
        `Primary: ${primary}`,
        secondaryColors.length > 0 ? `Secondary: ${secondaryColors.join(", ")}` : "",
        `→ Apply primary to main backgrounds, buttons, and dominant graphic elements.`,
        secondaryColors.length > 0 ? `→ Apply secondary as accents, borders, and supporting elements.` : "",
        `→ Remove all original brand colors completely.`,
      ].filter(Boolean).join("\n")
    : ""

  const textBlock = adaptedLines
    .map((l, i) => `${i + 1}. "${l.original}" → "${l.adapted}"`)
    .join("\n")

  const extraLine = additionalContext.trim()
    ? `\n\n---\n\nADDITIONAL INSTRUCTIONS\n${additionalContext.trim()}`
    : ""

  const openingBlock = direction
    ? `You are a visual design system that clones ad layouts for new brands. A senior art director already analyzed image 1 and produced the visual direction below — implement it, don't redesign it.`
    : `You are a visual design system that clones ad layouts for new brands.

PHASE 1 — STRUCTURAL ANALYSIS (before applying any brand elements):
Study image 1 and extract the following:
- Layout zones: identify every distinct region (background, product area, text blocks, badges, dividers, etc.)
- Visual hierarchy: note which elements are dominant, secondary, and tertiary
- Contrast logic: identify where light-on-dark, dark-on-light, and accent pops occur
- Spatial rhythm: note padding, proportions, and alignment patterns

PHASE 2 — BRAND SUBSTITUTION:
Rebuild the exact same layout using the brand system below. Preserve all structural decisions from Phase 1. Apply brand colors by mapping them to the contrast logic you identified — not by filling every element with the primary color.`

  return [
    openingBlock,
    direction ? `---\n\n${buildDirectionBlock(direction)}` : "",
    `---`,
    `BRAND\nName: ${brain.name}${brain.industry ? `\nIndustry: ${brain.industry}` : ""}${brain.tone_of_voice ? `\nTone: ${brain.tone_of_voice}` : ""}`,
    colorBlock ? `---\n\nCOLORS\n${colorBlock}` : "",
    `---\n\nTEXT REPLACEMENTS\nReplace each string exactly as written, in its original position:\n${textBlock}`,
    extraLine,
  ].filter(Boolean).join("\n\n")
}

// ── Visual Direction (paso 3 del modal, entre "aprobar copy" y "generar") ──
//
// Un art director senior (Claude) analiza el anuncio fuente + referencias
// de marca + copy aprobado + contexto creativo, y regresa un plan
// estructurado de qué conservar/traducir/evitar, antes de que se genere
// ninguna imagen. buildDirectionBlock() ya arriba serializa esto al
// prompt final de generación.
const VISUAL_DIRECTION_PROMPT = `You are the senior art director responsible for translating an existing advertisement into a destination brand.

You are NOT designing a new layout.

Your job is to preserve the winning visual mechanic, composition and communication logic of the source advertisement while determining how the destination brand should visually inhabit that structure.

IMPORTANT CONTEXT:

This system intentionally adapts winning advertising formats across different industries.

The source advertisement may come from a completely different:
- industry
- product category
- audience
- lifestyle world
- visual identity
- use case

This is expected.

Do not assume the destination brand should inherit the literal world of the source advertisement.

Preserve what makes the FORMAT work.
Translate what belongs specifically to the SOURCE BRAND.

---

INPUTS

IMAGE 1 — SOURCE ADVERTISEMENT
The advertisement whose composition and creative mechanic are being adapted.

ADDITIONAL IMAGES
Optional destination-brand references such as:
- logo
- product photography
- packaging
- screenshots
- website/app UI
- photography
- other visual assets

BRAND BRAIN
May contain:
- brand name
- industry
- tone of voice
- audience
- USPs
- benefits
- pain points
- CTAs
- declared brand colors

APPROVED COPY
The final adapted text that must appear in the new creative.

CREATIVE CONTEXT
May contain:
- selected product/service
- creative concept
- funnel stage
- strategic angle

---

YOUR TASK

Create a VISUAL DIRECTION PLAN before image generation.

Think like a senior art director translating a successful creative format into another brand.

Determine:

1. What structural decisions make the source ad work.
2. Which structural decisions should remain unchanged.
3. Which visual characteristics belong specifically to the source brand or source industry and should NOT be copied literally.
4. Any visual weaknesses in the original that should not be inherited.
5. The strongest available visual anchor for the destination brand.
6. How the destination brand colors should function inside this specific composition.
7. How much saturation and visual intensity should be used.
8. How every major layout zone should be treated.
9. How the background, environment and lifestyle world should be handled.
10. Which elements deserve the strongest visual emphasis based on the approved copy and strategic concept.
11. What the image generator must explicitly avoid.

---

CORE PRINCIPLE

PRESERVE THE CREATIVE MECHANIC, NOT THE SOURCE BRAND.

Examples:

A fashion advertisement showing a product physically emerging from a phone screen may become a web-development advertisement where a website or interface emerges from the device.

A wellness beach collage may become a fast-food summer lifestyle scene while preserving the casual social-media collage mechanic.

A comparison advertisement from supplements may become a refurbished-phone comparison while preserving the A-vs-B structure.

Preserve:
- composition
- hierarchy
- spatial rhythm
- communication mechanic
- emotional purpose
- visual storytelling device

Translate when necessary:
- products
- props
- environments
- lifestyle context
- category-specific imagery
- source-brand colors
- source-brand identity cues

---

STRUCTURE RULE

Preserve the source advertisement's:
- overall layout
- relative placement of major elements
- visual hierarchy
- spatial rhythm
- core graphic mechanic

Do not redesign the advertisement from scratch.

Improve the visual system without destroying the recognizable structure that made the source creative useful.

---

CROSS-INDUSTRY TRANSLATION RULE

Assume cross-industry adaptation is normal.

When the source and destination industries differ:

Preserve the FUNCTION of an element before preserving its literal subject.

Ask:

"What job is this element doing in the advertisement?"

Then find the destination-brand equivalent.

Examples:

Source:
Product floating around a lifestyle photograph.

Destination:
Destination products/assets floating in the same compositional role.

Source:
Physical product emerging from a device.

Destination:
Website, dashboard, interface, service result or destination product emerging from the device.

Source:
Wellness-oriented summer environment.

Destination:
A destination-brand-compatible summer/lifestyle environment delivering the same emotional function.

Do not copy category-specific props or environments simply because they appear in the source.

---

BACKGROUND ADAPTATION RULE

Preserve the functional role of the background before preserving its literal appearance.

Determine whether the source background is:

A. STRUCTURAL
Example:
simple studio backdrop, texture, gradient, neutral surface.

B. EMOTIONAL / LIFESTYLE
Example:
beach, bedroom, gym, street, restaurant, office, party.

C. CATEGORY-SPECIFIC
Example:
clinical supplement environment, fashion runway, restaurant table, construction site.

If the literal environment works naturally for the destination brand, it may be preserved.

If it does not, translate it into a destination-brand-coherent environment that delivers the same:

- mood
- energy
- depth
- framing
- compositional role
- emotional purpose

Do not introduce a new branded environment without a reason.

If no destination visual references exist, prefer a coherent, restrained translation of the source environment rather than inventing an entirely new aesthetic universe.

---

VISUAL ANCHOR RULE

Identify the strongest destination-brand visual anchor.

Possible anchors include:
- product photography
- packaging
- website/app UI
- logo
- existing photography
- brand palette
- declared visual identity

If product imagery, packaging or interface references provide a richer visual system than the declared brand colors, they may become the primary art-direction anchor.

Do not assume the logo or primary brand color must dominate.

---

COLOR RULE

Brand colors are ingredients, not mandatory surface fills.

NEVER assume:

Primary brand color = largest surface.

Instead assign colors semantic roles such as:

- canvas
- primary text
- neutral surface
- branded surface
- accent
- supporting accent
- highlight
- badge
- CTA

Highly saturated colors should often be restricted to smaller areas when using them broadly would reduce visual quality.

Do not force every declared brand color into the creative.

Brand recognizability should come from:
- hierarchy
- controlled repetition
- semantic color roles
- product/brand references
- intentional accents

not maximum brand-color coverage.

---

SATURATION RULE

Create a saturation strategy appropriate to the composition.

If the brand contains multiple highly saturated colors, do not allow them all to compete equally.

Define:
- dominant visual colors
- supporting colors
- accent-only colors

Use high saturation intentionally.

---

COPY HIERARCHY RULE

The approved text is final.

Use the functional role of each copy element to inform hierarchy.

Examples:
- headline = primary
- supporting statement = secondary
- option label = tertiary
- discount = accent
- certification = trust signal
- CTA = action

Do not change the meaning of the approved copy.

---

AVOID GENERIC "BRANDIFICATION"

Do not simply:

- recolor the entire ad with brand colors
- replace every source color with the closest brand color
- place the primary color on every major surface
- turn the background into a brand-color gradient without justification
- overuse the logo
- force all available visual references into the composition

The final direction should feel intentionally art-directed, not mechanically recolored.

---

OUTPUT

Return JSON only, no markdown, no commentary. Use exactly this schema:

{
  "direction_name": "",
  "summary": "",
  "design_diagnosis": {
    "core_mechanic": "",
    "retain": [],
    "translate": [],
    "issues_to_correct": []
  },
  "visual_anchor": { "source": "", "reason": "" },
  "style": { "keywords": [], "intensity": "subtle | balanced | bold" },
  "palette": {
    "canvas": "",
    "primary_text": "",
    "neutral_surface": "",
    "brand_surface": "",
    "accent": "",
    "supporting_accent": ""
  },
  "color_logic": {
    "dominant": [],
    "supporting": [],
    "accent_only": [],
    "accent_budget": ""
  },
  "background_strategy": {
    "source_role": "",
    "preserve_literal_environment": true,
    "reason": "",
    "destination_treatment": ""
  },
  "element_map": {
    "background": "",
    "headline": "",
    "secondary_text": "",
    "primary_visual": "",
    "secondary_visuals": "",
    "comparison_A": "",
    "comparison_B": "",
    "badges": "",
    "product": "",
    "icons": "",
    "cta": ""
  },
  "emphasis": { "primary": [], "secondary": [], "tertiary": [] },
  "avoid": []
}`

function parseVisualDirectionJson(raw: string): VisualDirection {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim()
  return JSON.parse(cleaned) as VisualDirection
}

/**
 * Runs the art-director pass — analyzes the source ad + destination brand
 * references + approved copy + creative context, and returns a structured
 * plan of what to retain/translate/avoid. Persists on the clone so
 * generateImages() can inject it into the final generation prompt.
 * extraInstructions lets the user nudge a regeneration ("más saturado",
 * "no uses el fondo original", etc.) without starting over from scratch.
 */
export async function generateVisualDirection(
  cloneId: string,
  extraInstructions?: string,
): Promise<VisualDirection> {
  const { supabase } = await assertAuth()
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")

  const { data: clone, error } = await supabase
    .from("image_clones")
    .select(`
      adapted_lines, reference_image_urls,
      brand_brain:brand_brains(name, industry, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas, brand_colors, logo_url, logo_square_url, logo_horizontal_url),
      saved_ad:saved_ads(cached_image_url, image_url),
      concept:creative_concepts(name, angle_type, funnel_stage, target_persona)
    `)
    .eq("id", cloneId)
    .single()
  if (error) throw error

  const savedAd = clone.saved_ad as unknown as { cached_image_url: string | null; image_url: string | null } | null
  const adImageUrl = savedAd?.cached_image_url ?? savedAd?.image_url ?? null
  if (!adImageUrl) throw new Error("No se encontró la imagen del anuncio original.")

  const brain = clone.brand_brain as unknown as BrainContext | null
  const concept = clone.concept as unknown as { name: string | null; angle_type: string | null; funnel_stage: string | null; target_persona: string | null } | null
  const refUrls: string[] = clone.reference_image_urls ?? []
  const logoUrl = brain?.logo_square_url ?? brain?.logo_url ?? brain?.logo_horizontal_url ?? null

  // Image 1 = source ad siempre primero, mismo orden/convención que usa
  // generateImages() — cap de 6 para no disparar latencia/costo de Claude
  // Vision innecesariamente (el logo y 1-2 referencias ya dicen lo que
  // hace falta para el art direction, no se necesitan las 16 posibles).
  const imageUrls = [adImageUrl, ...(logoUrl ? [logoUrl] : []), ...refUrls].slice(0, 6)
  const imageBlocks = await Promise.all(imageUrls.map(downloadImageAsClaudeBlock))

  const contextText = [
    `BRAND BRAIN`,
    `Name: ${brain?.name ?? "—"}`,
    `Industry: ${brain?.industry ?? "—"}`,
    `Tone of voice: ${brain?.tone_of_voice ?? "—"}`,
    `Audience: ${brain?.target_audience ?? "—"}`,
    `USPs: ${(brain?.usps ?? []).join(", ") || "—"}`,
    `Benefits: ${(brain?.key_benefits ?? []).join(", ") || "—"}`,
    `Pain points: ${(brain?.pain_points ?? []).join(", ") || "—"}`,
    `CTAs: ${(brain?.ctas ?? []).join(", ") || "—"}`,
    `Declared brand colors: ${(brain?.brand_colors ?? []).map((c) => c.hex).join(", ") || "—"}`,
    ``,
    `APPROVED COPY`,
    (clone.adapted_lines as ImageCloneLine[] ?? []).map((l) => `${l.element}: "${l.adapted}"`).join("\n") || "—",
    ``,
    `CREATIVE CONTEXT`,
    `Concept: ${concept?.name ?? "—"}`,
    `Strategic angle: ${concept?.angle_type ?? "—"}`,
    `Funnel stage: ${concept?.funnel_stage ?? "—"}`,
    `Target persona: ${concept?.target_persona ?? "—"}`,
    ``,
    `IMAGE ORDER`,
    `Image 1 = source advertisement.`,
    logoUrl ? `Image 2 = destination brand logo.` : "",
    refUrls.length > 0 ? `Remaining images = destination brand references (product/packaging/UI/etc).` : "",
    extraInstructions?.trim() ? `\nUSER ADJUSTMENT REQUEST\n${extraInstructions.trim()}` : "",
  ].filter(Boolean).join("\n")
  const client = anthropicClient({ feature: "clonar_imagen.direccion" }, { apiKey })
  const message = await client.messages.create({
    model: "claude-opus-4-7",
    max_tokens: 4096,
    messages: [{
      role: "user",
      content: [...imageBlocks, { type: "text", text: `${VISUAL_DIRECTION_PROMPT}\n\n---\n\n${contextText}` }],
    }],
  })
  const raw = message.content[0].type === "text" ? message.content[0].text : ""
  const direction = parseVisualDirectionJson(raw)

  await supabase.from("image_clones").update({ visual_direction: direction }).eq("id", cloneId)
  return direction
}

// ── Public actions ────────────────────────────────────────────

/**
 * Evaluates the compatibility of an ángulo (creative angle) against a Brand Brain.
 * Returns a short advisory note and a compatible flag.
 */
export async function checkAnguloCompatibility(
  brainId: string,
  angulo: string,
): Promise<{ compatible: boolean; note: string }> {
  const { supabase } = await assertAuth()
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")

  const { data: brain } = await supabase
    .from("brand_brains")
    .select("name, industry, tone_of_voice, usps, key_benefits, pain_points, target_audience")
    .eq("id", brainId)
    .single()
  if (!brain) throw new Error("Brand Brain no encontrado")

  const client = anthropicClient({ feature: "clonar_imagen.compatibilidad" }, { apiKey })
  const usps     = ((brain.usps as string[] | null)         ?? []).join(", ") || "—"
  const benefits = ((brain.key_benefits as string[] | null) ?? []).join(", ") || "—"
  const pains    = ((brain.pain_points as string[] | null)  ?? []).join(", ") || "—"

  const msg = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 256,
    messages: [{
      role: "user",
      content: `Evalúa si el siguiente ángulo creativo es compatible con el Brand Brain de la marca.

BRAND BRAIN:
- Nombre: ${brain.name}
- Industria: ${brain.industry ?? "—"}
- Tono de voz: ${brain.tone_of_voice ?? "—"}
- USPs: ${usps}
- Beneficios clave: ${benefits}
- Dolores del cliente: ${pains}
- Audiencia objetivo: ${brain.target_audience ?? "—"}

ÁNGULO PROPUESTO:
"${angulo.trim()}"

Responde ÚNICAMENTE con un JSON válido (sin markdown) con este formato exacto:
{"compatible": true, "note": "<una sola oración de advisory en español, máx 20 palabras>"}`,
    }],
  })

  const raw = (msg.content[0] as { type: string; text: string }).text.trim()
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim()
    return JSON.parse(cleaned) as { compatible: boolean; note: string }
  } catch {
    return { compatible: true, note: raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").slice(0, 120) }
  }
}

/**
 * Creates an image_clone row and immediately runs Claude Vision
 * to extract + adapt text. Returns cloneId, shareToken, and the lines.
 */
export async function startImageClone(
  ad: MetaAdResult,
  brandBrainId: string,
  angulo?: string,
  conceptId?: string | null,
): Promise<{ cloneId: string; shareToken: string; lines: ImageCloneLine[] }> {
  const { supabase, user } = await assertAuth()

  // 1. Upsert saved ad
  // Resolve media from all Apify shapes: cards[], videos[], images[]
  const snap      = ad.snapshot
  const card      = snap?.cards?.[0]
  const videoItem = (snap as any)?.videos?.[0]
  const imageItem = (snap as any)?.images?.[0]
  const imageUrl  = card?.resized_image_url ?? card?.original_image_url
    ?? card?.video_preview_image_url
    ?? (imageItem?.resized_image_url ?? imageItem?.original_image_url)
    ?? (videoItem?.video_preview_image_url)
    ?? null
  const videoUrl  = card?.video_hd_url ?? card?.video_sd_url
    ?? (videoItem?.video_hd_url ?? videoItem?.video_sd_url) ?? null
  const toDate = (ts: number | null) =>
    ts ? new Date(ts * 1000).toISOString().slice(0, 10) : null

  const savedAd = await saveAd({
    ad_archive_id:     ad.ad_archive_id,
    page_id:           ad.page_id,
    page_name:         ad.page_name,
    body:              ad.snapshot?.body?.text ?? card?.body ?? null,
    image_url:         imageUrl,
    video_url:         videoUrl,
    snapshot_url:      ad.ad_library_url ?? null,
    start_date:        toDate(ad.start_date),
    end_date:          toDate(ad.end_date),
    status:            ad.is_active ? "active" : "inactive",
    platforms:         (ad.publisher_platform ?? []).map((p) => p.toLowerCase()),
    spend_lower:       ad.spend?.lower_bound ?? null,
    spend_upper:       ad.spend?.upper_bound ?? null,
    impressions_lower: null,
    impressions_upper: null,
    currency:          ad.currency ?? "MXN",
    ad_snapshot:       ad,
  })

  // 2. Create image_clones row
  const { data: clone, error: cloneErr } = await supabase
    .from("image_clones")
    .insert({
      saved_ad_id:    savedAd.id,
      brand_brain_id: brandBrainId,
      concept_id:     conceptId || null,
      status:         "extracting",
      created_by:     user.id,
    })
    .select("id, share_token")
    .single()
  if (cloneErr) throw cloneErr

  // 3. Resolve image URL (use cached if available)
  const srcImageUrl = savedAd.cached_image_url ?? savedAd.image_url ?? imageUrl
  if (!srcImageUrl) {
    await supabase
      .from("image_clones")
      .update({ status: "error", error_message: "Este anuncio no tiene imagen para analizar." })
      .eq("id", clone.id)
    return { cloneId: clone.id, shareToken: clone.share_token, lines: [] }
  }

  // 4. Fetch brand brain
  const { data: brain, error: brainErr } = await supabase
    .from("brand_brains")
    .select("id, name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas, brand_colors, logo_url, logo_square_url, logo_horizontal_url")
    .eq("id", brandBrainId)
    .single()
  if (brainErr || !brain) {
    await supabase
      .from("image_clones")
      .update({ status: "error", error_message: "Brand Brain no encontrado" })
      .eq("id", clone.id)
    return { cloneId: clone.id, shareToken: clone.share_token, lines: [] }
  }

  // 5. Run Claude Vision
  try {
    const lines = await extractAndAdaptWithClaude(srcImageUrl, brain as BrainContext, angulo)
    const originalLines = lines.map((l) => ({ element: l.element, original: l.original, adapted: "" }))
    await supabase
      .from("image_clones")
      .update({
        status:         "ready",
        original_lines: originalLines,
        adapted_lines:  lines,
        updated_at:     new Date().toISOString(),
      })
      .eq("id", clone.id)
    return { cloneId: clone.id, shareToken: clone.share_token, lines }
  } catch (err) {
    await supabase
      .from("image_clones")
      .update({ status: "error", error_message: String(err) })
      .eq("id", clone.id)
    return { cloneId: clone.id, shareToken: clone.share_token, lines: [] }
  }
}

/**
 * Starts an image clone directly from an EXISTING saved_ads row —
 * no MetaAdResult, no re-upserting the ad. Used for organic posts
 * (already saved via saveOrganicPost) and, for carousels, lets the
 * caller override which slide to use as the source image instead of
 * defaulting to the post's cover image.
 */
export async function startImageCloneFromSavedAd(
  savedAdId: string,
  brandBrainId: string,
  angulo?: string,
  conceptId?: string | null,
  overrideImageUrl?: string,
): Promise<{ cloneId: string; shareToken: string; lines: ImageCloneLine[] }> {
  const { supabase, user } = await assertAuth()

  const { data: savedAd, error: adErr } = await supabase
    .from("saved_ads")
    .select("id, cached_image_url, image_url")
    .eq("id", savedAdId)
    .single()
  if (adErr || !savedAd) throw new Error("Post guardado no encontrado")

  const { data: clone, error: cloneErr } = await supabase
    .from("image_clones")
    .insert({
      saved_ad_id:    savedAd.id,
      brand_brain_id: brandBrainId,
      concept_id:     conceptId || null,
      status:         "extracting",
      created_by:     user.id,
    })
    .select("id, share_token")
    .single()
  if (cloneErr) throw cloneErr

  const srcImageUrl = overrideImageUrl ?? savedAd.cached_image_url ?? savedAd.image_url
  if (!srcImageUrl) {
    await supabase
      .from("image_clones")
      .update({ status: "error", error_message: "Este post no tiene imagen para analizar." })
      .eq("id", clone.id)
    return { cloneId: clone.id, shareToken: clone.share_token, lines: [] }
  }

  const { data: brain, error: brainErr } = await supabase
    .from("brand_brains")
    .select("id, name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas, brand_colors, logo_url, logo_square_url, logo_horizontal_url")
    .eq("id", brandBrainId)
    .single()
  if (brainErr || !brain) {
    await supabase
      .from("image_clones")
      .update({ status: "error", error_message: "Brand Brain no encontrado" })
      .eq("id", clone.id)
    return { cloneId: clone.id, shareToken: clone.share_token, lines: [] }
  }

  try {
    const lines = await extractAndAdaptWithClaude(srcImageUrl, brain as BrainContext, angulo)
    const originalLines = lines.map((l) => ({ element: l.element, original: l.original, adapted: "" }))
    await supabase
      .from("image_clones")
      .update({
        status:         "ready",
        original_lines: originalLines,
        adapted_lines:  lines,
        updated_at:     new Date().toISOString(),
      })
      .eq("id", clone.id)
    return { cloneId: clone.id, shareToken: clone.share_token, lines }
  } catch (err) {
    await supabase
      .from("image_clones")
      .update({ status: "error", error_message: String(err) })
      .eq("id", clone.id)
    return { cloneId: clone.id, shareToken: clone.share_token, lines: [] }
  }
}

/**
 * Uploads product reference images to Supabase storage and
 * stores their URLs on the clone record. Returns the public URLs.
 */
export async function uploadReferenceImages(
  cloneId: string,
  formData: FormData,
): Promise<string[]> {
  // assertAuth verifies the user is authenticated before we proceed
  const { supabase } = await assertAuth()
  // Use admin client for storage uploads — bucket INSERT policies may not be
  // configured for the authenticated user role, and this runs server-side.
  const adminStorage = createAdminClient()

  const files = formData.getAll("files") as File[]
  if (!files.length) return []

  const urls: string[] = []
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    const ext = file.name.split(".").pop() ?? "jpg"
    const path = `image-clones/${cloneId}/ref-${Date.now()}-${i}.${ext}`
    const buffer = await file.arrayBuffer()

    const { error } = await adminStorage.storage
      .from("ad-lab")
      .upload(path, buffer, { contentType: file.type, upsert: false })
    if (error) throw new Error(`Error subiendo imagen: ${error.message}`)

    const { data: { publicUrl } } = adminStorage.storage.from("ad-lab").getPublicUrl(path)
    urls.push(publicUrl)
  }

  const { error } = await supabase
    .from("image_clones")
    .update({ reference_image_urls: urls })
    .eq("id", cloneId)
  if (error) throw error

  return urls
}

/**
 * Saves user edits to the adapted lines.
 */
export async function updateImageAdaptedLines(
  cloneId: string,
  adaptedLines: ImageCloneLine[],
): Promise<void> {
  const { supabase } = await assertAuth()
  const { error } = await supabase
    .from("image_clones")
    .update({ adapted_lines: adaptedLines, updated_at: new Date().toISOString() })
    .eq("id", cloneId)
  if (error) throw error
}

/**
 * Submits generation job(s) — Replicate (google/nano-banana-pro, default)
 * or APIMart (gpt-image-2.5-sunburst, toggle en el modal). Replicate genera
 * 1 imagen por predicción, así que numImages = N submissions secuenciales;
 * APIMart genera 1-4 en una sola llamada (`n`), así que ahí es una sola
 * submission. Stores the provider used so pollImageGeneration() knows
 * which API to poll for this specific clone.
 */
export async function generateImages(
  cloneId: string,
  config: {
    adaptedLines:      ImageCloneLine[]
    brandColor:        string | null
    aspectRatio:       string
    numImages:         number
    additionalContext: string
    sourceImageUrl?:   string   // NEW: overrides saved_ad image for reclones
    provider?:         "replicate" | "apimart"   // default "replicate"
  },
): Promise<{ prompt: string }> {
  const { supabase } = await assertAuth()
  const provider = config.provider ?? "replicate"

  const { data: clone, error } = await supabase
    .from("image_clones")
    .select("*, brand_brain:brand_brains(id, name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas, brand_colors, logo_url, logo_square_url, logo_horizontal_url), saved_ad:saved_ads(cached_image_url, image_url)")
    .eq("id", cloneId)
    .single()
  if (error) throw error

  // Original ad is always the first reference (layout/composition anchor).
  // User-uploaded product images are appended after it.
  const savedAd = clone.saved_ad as { cached_image_url: string | null; image_url: string | null } | null
  const adImageUrl = config.sourceImageUrl ?? savedAd?.cached_image_url ?? savedAd?.image_url ?? null
  if (!adImageUrl) throw new Error("No se encontró imagen del anuncio original.")

  const userUploads: string[] = clone.reference_image_urls ?? []
  const brain = clone.brand_brain as BrainContext | null
  const logoUrl = brain?.logo_square_url ?? brain?.logo_url ?? brain?.logo_horizontal_url ?? null

  // Validate auxiliary URLs before sending to Replicate.
  // adImageUrl is always included (it lives in our own Storage).
  // Logo and user uploads are validated with a HEAD request — any URL that
  // returns a non-image or is unreachable (SVG, private bucket, expired CDN)
  // is dropped to avoid Replicate E006 errors.
  const auxUrls = [...(logoUrl ? [logoUrl] : []), ...userUploads]
  const auxValidations = await Promise.all(auxUrls.map(async (url) => {
    const result = await validateLogoUrl(url)
    console.log(`[image-clone] logo URL validation — ${result.valid ? "✓" : "✗"} ${result.reason}\n  URL: ${url}`)
    return result.valid ? url : null
  }))
  const validatedAux = auxValidations.filter(Boolean) as string[]

  // Order: original ad → valid logo (if any) → valid user uploads.
  // Replicate's cap is 8; APIMart's gpt-image-2.5 accepts up to 16.
  const imageCap = provider === "apimart" ? 16 : 8
  const inputImages = [adImageUrl, ...validatedAux].slice(0, imageCap)
  console.log(`[image-clone] images sent to ${provider} (${inputImages.length}): ${JSON.stringify(inputImages)}`)

  const prompt = buildGenerationPrompt(
    config.adaptedLines,
    brain ?? { name: "Marca", industry: null, language: null, tone_of_voice: null, usps: [], key_benefits: [], pain_points: [], target_audience: null, ctas: [], brand_colors: [], logo_url: null, logo_square_url: null, logo_horizontal_url: null },
    config.brandColor,
    config.additionalContext,
    (clone.visual_direction as VisualDirection | null) ?? null,
  )

  await supabase
    .from("image_clones")
    .update({
      adapted_lines:       config.adaptedLines,
      brand_color:         config.brandColor,
      aspect_ratio:        config.aspectRatio,
      num_images:          config.numImages,
      generation_provider: provider,
      status:              "generating",
    })
    .eq("id", cloneId)

  try {
    if (provider === "apimart") {
      // Una sola llamada — gpt-image-2.5 genera 1-4 imágenes (`n`) en un
      // mismo task, a diferencia de Replicate (1 predicción = 1 imagen).
      const submissionInput = {
        prompt,
        image_urls:     inputImages,
        size:           config.aspectRatio,
        resolution:     "2k",
        quality:        "high",
        output_format:  "jpeg",
        moderation:     "low",
        n:              config.numImages,
      }
      const taskId = await apimartSubmit(submissionInput)
      await supabase
        .from("image_clones")
        .update({ fal_request_id: JSON.stringify([taskId]), generation_input: submissionInput, retry_count: 0 })
        .eq("id", cloneId)
    } else {
      // Submit N predictions — nano-banana-pro genera 1 imagen por
      // predicción, y el burst=1 de Replicate obliga a mandarlas
      // secuenciales, no en paralelo.
      const submissionInput = {
        prompt,
        image_input:         inputImages,
        aspect_ratio:        config.aspectRatio,
        resolution:          "2K",
        output_format:       "jpg",
        safety_filter_level: "block_only_high",
      }
      const ids: string[] = []
      for (let i = 0; i < config.numImages; i++) {
        if (i > 0) await sleep(300) // small gap between sequential calls
        ids.push(await replicateSubmitWithRetry(submissionInput))
      }
      await supabase
        .from("image_clones")
        // generation_input is kept so pollImageGeneration() can resubmit any
        // prediction that comes back failed/canceled with the exact same
        // payload, instead of quietly returning fewer variants than asked.
        .update({ fal_request_id: JSON.stringify(ids), generation_input: submissionInput, retry_count: 0 })
        .eq("id", cloneId)
    }
  } catch (err) {
    await supabase
      .from("image_clones")
      .update({ status: "error", error_message: String(err) })
      .eq("id", cloneId)
    throw err
  }

  return { prompt }
}

/**
 * Polls the generation provider recorded for this clone (Replicate or
 * APIMart — see generation_provider). Marks done when everything settles.
 * Returns the current clone record.
 */
export async function pollImageGeneration(cloneId: string): Promise<ImageClone> {
  const { supabase } = await assertAuth()

  const { data: clone, error } = await supabase
    .from("image_clones")
    .select("*")
    .eq("id", cloneId)
    .single()
  if (error) throw error

  if (clone.status === "done" || clone.status === "reviewing" || clone.status === "error" || !clone.fal_request_id) {
    return clone as ImageClone
  }

  // fal_request_id stores a JSON array of prediction IDs
  let ids: string[]
  try {
    const parsed = JSON.parse(clone.fal_request_id)
    ids = Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    ids = [clone.fal_request_id]
  }

  const isApimart = clone.generation_provider === "apimart"
  const poll = isApimart ? apimartPoll : replicatePoll
  const results = await Promise.all(ids.map((id) => poll(id)))

  const allSettled = results.every((r) => r.status === "succeeded" || r.status === "failed" || r.status === "canceled")
  if (!allSettled) {
    // Still in progress (or hitting transient poll_error) — keep polling,
    // but give up after 5 minutes so a permanently-broken prediction
    // doesn't leave the clone stuck "generating" forever. Measured from
    // updated_at (bumped by generateImages() when it kicks off, and again
    // on each retry submission) rather than created_at — the clone row is
    // created back in step 1, and the user can spend several minutes
    // picking a brand/uploading references before ever starting generation.
    const ageMs = Date.now() - new Date(clone.updated_at).getTime()
    if (ageMs > 5 * 60 * 1000) {
      const msg = "Tiempo de espera agotado generando las imágenes"
      await supabase
        .from("image_clones")
        .update({ status: "error", error_message: msg })
        .eq("id", cloneId)
      return { ...clone, status: "error", error_message: msg } as ImageClone
    }
    return clone as ImageClone
  }

  const succeededResults = results.filter((r) => r.status === "succeeded")
  const shortfall = ids.length - succeededResults.length

  // Some predictions came back failed/canceled — this happens for real
  // (not just transient poll errors, already filtered out above), most
  // likely the underlying model rejecting/erroring under concurrent load
  // when several variants are submitted close together. Give the missing
  // ones exactly one retry, resubmitted with the same payload, before
  // accepting fewer images than the user asked for. Replicate-only — for
  // APIMart, `ids` siempre tiene un solo task que ya genera varias
  // imágenes juntas (`n`), así que un "shortfall" ahí significa que ESE
  // task falló por completo, no que falten predicciones individuales por
  // reintentar; se deja caer directo a "todo falló" más abajo.
  if (!isApimart && shortfall > 0 && clone.retry_count < 1 && clone.generation_input) {
    const reasons = results.filter((r) => r.status !== "succeeded").map((r) => r.error ?? r.status).join("; ")
    console.warn(`[image-clone] ${shortfall}/${ids.length} prediction(s) failed for clone ${cloneId} — retrying once. Reasons: ${reasons}`)
    try {
      const newIds: string[] = []
      for (let i = 0; i < shortfall; i++) {
        if (i > 0) await sleep(300)
        newIds.push(await replicateSubmitWithRetry(clone.generation_input as Record<string, unknown>))
      }
      const succeededIds = ids.filter((_, idx) => results[idx].status === "succeeded")
      await supabase
        .from("image_clones")
        .update({ fal_request_id: JSON.stringify([...succeededIds, ...newIds]), retry_count: clone.retry_count + 1 })
        .eq("id", cloneId)
      return clone as ImageClone // keep polling — new predictions are still in flight
    } catch (err) {
      console.error("[image-clone] retry submission failed:", err)
      // fall through and finalize with whatever succeeded the first time
    }
  }

  const urls = succeededResults.flatMap((r) => r.urls ?? [])
  if (urls.length > 0) {
    // "reviewing", not "done" — not every generated variant is a keeper.
    // The clone only becomes "done" (and shows up in the ad's gallery /
    // share link) once finalizeImageClone() records which ones the user
    // actually chose to keep.
    const stableUrls = await mirrorGeneratedImages(cloneId, urls)
    await supabase
      .from("image_clones")
      .update({
        status:               "reviewing",
        generated_image_urls: stableUrls,
        updated_at:           new Date().toISOString(),
      })
      .eq("id", cloneId)
    return { ...clone, status: "reviewing", generated_image_urls: stableUrls } as ImageClone
  }

  // All predictions failed
  const msg = results.find((r) => r.error)?.error ?? "Error en la generación"
  await supabase
    .from("image_clones")
    .update({ status: "error", error_message: msg })
    .eq("id", cloneId)
  return { ...clone, status: "error", error_message: msg } as ImageClone
}

/**
 * Returns all done image clones for a saved ad (with brand brain name).
 */
export async function getImageClones(savedAdId: string): Promise<ImageClone[]> {
  const { supabase } = await assertAuth()
  const { data } = await supabase
    .from("image_clones")
    .select("*, brand_brain:brand_brains(id, name)")
    .eq("saved_ad_id", savedAdId)
    .eq("status", "done")
    .order("created_at", { ascending: false })
  return (data ?? []) as ImageClone[]
}

/**
 * Returns a map of savedAdId → done clone count for a batch of ad IDs.
 */
export async function getImageCloneCountsByAdIds(
  savedAdIds: string[],
): Promise<Record<string, number>> {
  const { supabase } = await assertAuth()
  if (savedAdIds.length === 0) return {}
  const { data } = await supabase
    .from("image_clones")
    .select("saved_ad_id")
    .in("saved_ad_id", savedAdIds)
    .eq("status", "done")
  const counts: Record<string, number> = {}
  for (const row of (data ?? [])) {
    counts[row.saved_ad_id] = (counts[row.saved_ad_id] ?? 0) + 1
  }
  return counts
}

export async function deleteImageClone(cloneId: string): Promise<void> {
  const { supabase } = await assertAuth()
  const { data, error } = await supabase
    .from("image_clones")
    .delete()
    .eq("id", cloneId)
    .select("id, generated_image_urls")
  if (error) throw error
  if (!data || data.length === 0) throw new Error("No se pudo eliminar el clon — verifica permisos")
  await deleteMirroredImages((data[0].generated_image_urls as string[] | null) ?? [])
}

/**
 * Called when the user finishes reviewing a "reviewing" clone's variants —
 * keepUrls is the subset of THIS ROUND's generated_image_urls they chose to
 * keep. Discarded variants (this round) are removed from storage. The final
 * saved set is accepted_image_urls (locked in from earlier rounds, via
 * acceptRoundAndContinue) plus keepUrls from this last round. If that
 * combined set is empty, the whole clone is deleted rather than left as an
 * empty "done" row.
 */
export async function finalizeImageClone(cloneId: string, keepUrls: string[]): Promise<ImageClone | null> {
  const { supabase } = await assertAuth()

  const { data: clone, error } = await supabase
    .from("image_clones")
    .select("generated_image_urls, accepted_image_urls")
    .eq("id", cloneId)
    .single()
  if (error) throw error

  const roundUrls  = (clone.generated_image_urls as string[] | null) ?? []
  const accepted    = (clone.accepted_image_urls as string[] | null) ?? []
  const discarded   = roundUrls.filter((u) => !keepUrls.includes(u))
  const finalUrls   = [...accepted, ...keepUrls]

  if (finalUrls.length === 0) {
    await deleteMirroredImages(roundUrls)
    await supabase.from("image_clones").delete().eq("id", cloneId)
    return null
  }

  await deleteMirroredImages(discarded)
  const { data: updated, error: updateError } = await supabase
    .from("image_clones")
    .update({
      status: "done",
      generated_image_urls: finalUrls,
      accepted_image_urls: [],
      updated_at: new Date().toISOString(),
    })
    .eq("id", cloneId)
    .select("*")
    .single()
  if (updateError) throw updateError
  return updated as ImageClone
}

/**
 * "Guardar y generar otra tanda" — locks keepUrls into accepted_image_urls
 * (permanent, matches finalize's immediate-lock semantics) and discards the
 * rest of the current round's storage files, then resets the round fields so
 * the wizard can go back to the config step and generate again. The clone
 * row stays alive throughout — nothing here is a terminal action.
 */
export async function acceptRoundAndContinue(cloneId: string, keepUrls: string[]): Promise<string[]> {
  const { supabase } = await assertAuth()

  const { data: clone, error } = await supabase
    .from("image_clones")
    .select("generated_image_urls, accepted_image_urls")
    .eq("id", cloneId)
    .single()
  if (error) throw error

  const roundUrls  = (clone.generated_image_urls as string[] | null) ?? []
  const accepted    = (clone.accepted_image_urls as string[] | null) ?? []
  const discarded   = roundUrls.filter((u) => !keepUrls.includes(u))
  const newAccepted = [...accepted, ...keepUrls]

  await deleteMirroredImages(discarded)
  const { error: updateError } = await supabase
    .from("image_clones")
    .update({
      status: "pending",
      accepted_image_urls: newAccepted,
      generated_image_urls: [],
      fal_request_id: null,
      generation_input: null,
      retry_count: 0,
      updated_at: new Date().toISOString(),
    })
    .eq("id", cloneId)
  if (updateError) throw updateError
  return newAccepted
}

/**
 * "Descartar y regresar" — discards the entire current round (nothing
 * kept) and resets for another round, same as acceptRoundAndContinue with
 * an empty keep list, but named separately since it's a distinct UI action
 * with no selection involved.
 */
export async function discardRoundAndContinue(cloneId: string): Promise<string[]> {
  return acceptRoundAndContinue(cloneId, [])
}

export async function getAllImageClones(limit = 12): Promise<ImageClone[]> {
  const { supabase } = await assertAuth()
  const { data } = await supabase
    .from("image_clones")
    .select("*, brand_brain:brand_brains(id, name, logo_url, brand_colors), saved_ad:saved_ads(id, page_name, cached_image_url, image_url)")
    .eq("status", "done")
    .order("created_at", { ascending: false })
    .limit(limit)
  return (data ?? []) as ImageClone[]
}

// For the "elegir del banco de creativos" asset source in AssetModal — lets
// picking any Brand Brain's already-saved clones, not just the project's own.
export async function getImageClonesByBrandBrain(brandBrainId: string, limit = 60): Promise<ImageClone[]> {
  const { supabase } = await assertAuth()
  const { data } = await supabase
    .from("image_clones")
    .select("*, saved_ad:saved_ads(id, page_name, cached_image_url, image_url)")
    .eq("brand_brain_id", brandBrainId)
    .eq("status", "done")
    .order("created_at", { ascending: false })
    .limit(limit)
  return (data ?? []) as ImageClone[]
}

/**
 * Creates an image_clone row from a previously generated image URL.
 * Skips text extraction — copies parent clone's adapted_lines directly.
 * Returns cloneId, shareToken, and the inherited lines.
 */
export async function startImageCloneFromGenerated(params: {
  sourceImageUrl: string
  savedAdId:      string
  brandBrainId:   string
  parentCloneId:  string
  angulo?:        string
  conceptId?:     string | null
}): Promise<{ cloneId: string; shareToken: string; lines: ImageCloneLine[] }> {
  const { supabase, user } = await assertAuth()

  const { data: parent } = await supabase
    .from("image_clones")
    .select("adapted_lines")
    .eq("id", params.parentCloneId)
    .single()

  const lines = (parent?.adapted_lines ?? []) as ImageCloneLine[]

  const { data: clone, error } = await supabase
    .from("image_clones")
    .insert({
      saved_ad_id:    params.savedAdId,
      brand_brain_id: params.brandBrainId,
      concept_id:     params.conceptId || null,
      status:         "ready",
      adapted_lines:  lines,
      original_lines: lines,
      created_by:     user.id,
    })
    .select("id, share_token")
    .single()

  if (error) throw error
  return { cloneId: clone.id, shareToken: clone.share_token, lines }
}

/**
 * Fetches a clone by share token — no auth required (uses admin client).
 */
export async function getImageCloneByToken(token: string): Promise<ImageClone | null> {
  const supabase = createAdminClient()
  const { data } = await supabase
    .from("image_clones")
    .select("*, brand_brain:brand_brains(id, name), saved_ad:saved_ads(id, page_name, cached_image_url, image_url)")
    .eq("share_token", token)
    .single()
  return (data as ImageClone) ?? null
}

// ── Clonar carrusel completo ──────────────────────────────────
//
// Cada slide es un image_clone hijo (batch_id + slide_index +
// source_image_url, migración 103), así se reutiliza todo el motor de un
// clon de imagen: generación, sondeo y regenerar un slide suelto. Lo nuevo
// es la adaptación CONJUNTA: Claude ve todos los slides en orden y adapta
// la narrativa completa (gancho → desarrollo → cierre), no cada slide por
// separado, y una sola dirección visual se comparte entre todos.

export interface CarouselSlideState {
  cloneId: string
  slideIndex: number
  sourceImageUrl: string
  role: string | null
  lines: ImageCloneLine[]
  status: string
  generatedUrls: string[]
  errorMessage: string | null
}

export async function startCarouselClone(params: {
  savedAdId: string
  brandBrainId: string
  conceptId?: string | null
  angulo?: string
  slideUrls: string[]
}): Promise<{ batchId: string; slides: CarouselSlideState[]; narrative: string | null }> {
  const { supabase, user } = await assertAuth()
  if (params.slideUrls.length === 0) throw new Error("Elige al menos un slide")
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")

  const [{ data: brain }, { data: concept }] = await Promise.all([
    supabase.from("brand_brains")
      .select("id, name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas, brand_colors, logo_url, logo_square_url, logo_horizontal_url")
      .eq("id", params.brandBrainId).single(),
    params.conceptId
      ? supabase.from("creative_concepts").select("name, angle_type, target_persona, pain_point, transformation, why_it_works, funnel_stage").eq("id", params.conceptId).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  if (!brain) throw new Error("Brand Brain no encontrado")
  const b = brain as BrainContext

  const batchId = crypto.randomUUID()
  const rows = params.slideUrls.map((url, i) => ({
    saved_ad_id: params.savedAdId,
    brand_brain_id: params.brandBrainId,
    concept_id: params.conceptId || null,
    status: "extracting",
    created_by: user.id,
    batch_id: batchId,
    slide_index: i,
    source_image_url: url,
  }))
  const { data: created, error } = await supabase.from("image_clones").insert(rows).select("id, slide_index")
  if (error) throw new Error(error.message)
  const idByIndex = new Map((created ?? []).map((r) => [r.slide_index as number, r.id as string]))

  const c = concept as { name: string | null; angle_type: string | null; target_persona: string | null; pain_point: string | null; transformation: string | null; why_it_works: string | null; funnel_stage: string | null } | null
  const conceptBlock = c ? `
CONCEPTO QUE DEBE CONTAR EL CARRUSEL (la narrativa adaptada tiene que servir a este concepto):
- Nombre: ${c.name ?? "—"}
- Ángulo: ${c.angle_type ?? "—"}
- Persona: ${c.target_persona ?? "—"}
- Dolor: ${c.pain_point ?? "—"}
- Transformación: ${c.transformation ?? "—"}
- Por qué funciona: ${c.why_it_works ?? "—"}
- Funnel: ${c.funnel_stage ?? "—"}
` : params.angulo?.trim() ? `\nÁNGULO: "${params.angulo.trim()}"\n` : ""

  const langBlock = langInstruction(b.language)
  const prompt = `Eres un experto en publicidad y copywriting de carruseles.
${langBlock ? `\n${langBlock}\n` : ""}
Recibes los ${params.slideUrls.length} slides de un carrusel, EN ORDEN (SLIDE 1 es el primero que se ve).

PASO 1 — Entiende la NARRATIVA del carrusel completo: qué hace cada slide dentro de la secuencia (gancho, problema, desarrollo, prueba, oferta, CTA…) y cómo se conecta con el siguiente.
PASO 2 — Por cada slide, EXTRAE todos sus textos visibles (headline, body, CTA, tags, precios…; omite decorativos o ilegibles).
PASO 3 — ADAPTA el carrusel COMPLETO a la marca destino${c ? " y al concepto" : ""}: conserva la estructura narrativa y el rol de cada slide, y que la adaptación de cada slide continúe la del anterior (no adaptaciones sueltas). Cada elemento conserva su función (un headline sigue siendo headline).
${conceptBlock}
MARCA DESTINO:
- Nombre: ${b.name}
- Industria: ${b.industry ?? "—"}
- Idioma: ${b.language ?? "español"}
- Tono de voz: ${b.tone_of_voice ?? "—"}
- USPs: ${(b.usps ?? []).join(", ") || "—"}
- Beneficios: ${(b.key_benefits ?? []).join(", ") || "—"}
- Dolores: ${(b.pain_points ?? []).join(", ") || "—"}
- Audiencia: ${b.target_audience ?? "—"}
- CTAs: ${(b.ctas ?? []).join(", ") || "—"}

Responde ÚNICAMENTE con JSON válido (sin markdown):
{"narrative": "<1-2 oraciones: cómo fluye el carrusel adaptado>", "slides": [{"slide": 1, "role": "<rol en la narrativa, ej. Gancho>", "lines": [{"element": "Headline", "original": "<texto exacto>", "adapted": "<texto adaptado>"}]}]}`

  try {
    const images = await Promise.all(params.slideUrls.map((u) => downloadImageAsClaudeBlock(u)))
    const content: Anthropic.Messages.ContentBlockParam[] = []
    images.forEach((img, i) => { content.push({ type: "text", text: `SLIDE ${i + 1}` }); content.push(img) })
    content.push({ type: "text", text: prompt })

    const client = anthropicClient({ feature: "carrusel.clonar" }, { apiKey })
    const msg = await client.messages.create({ model: "claude-opus-4-7", max_tokens: 8192, messages: [{ role: "user", content }] })
    const text = msg.content.filter((x) => x.type === "text").map((x) => (x as { text: string }).text).join("").trim()
    if (msg.stop_reason === "max_tokens") throw new Error("La respuesta de la IA se cortó (carrusel muy largo). Intenta con menos slides.")
    const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
    const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] ?? cleaned) as { narrative?: string; slides: { slide: number; role?: string; lines: ImageCloneLine[] }[] }

    const slides: CarouselSlideState[] = []
    for (let i = 0; i < params.slideUrls.length; i++) {
      const s = parsed.slides.find((x) => x.slide === i + 1)
      const lines = s?.lines ?? []
      const id = idByIndex.get(i)!
      await supabase.from("image_clones").update({
        status: "ready",
        original_lines: lines.map((l) => ({ element: l.element, original: l.original, adapted: "" })),
        adapted_lines: lines,
        // El rol del slide viaja en generation_input hasta que se genere.
        generation_input: { carousel_role: s?.role ?? null, carousel_narrative: parsed.narrative ?? null },
        updated_at: new Date().toISOString(),
      }).eq("id", id)
      slides.push({ cloneId: id, slideIndex: i, sourceImageUrl: params.slideUrls[i], role: s?.role ?? null, lines, status: "ready", generatedUrls: [], errorMessage: null })
    }
    return { batchId, slides, narrative: parsed.narrative ?? null }
  } catch (err) {
    await supabase.from("image_clones").update({ status: "error", error_message: String(err) }).eq("batch_id", batchId)
    throw err instanceof Error ? err : new Error(String(err))
  }
}

export async function getCarouselBatch(batchId: string): Promise<CarouselSlideState[]> {
  const { supabase } = await assertAuth()
  const { data, error } = await supabase.from("image_clones")
    .select("id, slide_index, source_image_url, adapted_lines, status, generated_image_urls, accepted_image_urls, error_message, generation_input")
    .eq("batch_id", batchId).order("slide_index")
  if (error) throw new Error(error.message)
  return (data ?? []).map((r) => ({
    cloneId: r.id,
    slideIndex: r.slide_index ?? 0,
    sourceImageUrl: r.source_image_url ?? "",
    role: (r.generation_input as { carousel_role?: string } | null)?.carousel_role ?? null,
    lines: (r.adapted_lines as ImageCloneLine[]) ?? [],
    status: r.status,
    generatedUrls: [...((r.accepted_image_urls as string[]) ?? []), ...((r.generated_image_urls as string[]) ?? [])],
    errorMessage: r.error_message,
  }))
}

// Una dirección visual para todo el set: se genera sobre el slide 1 y se
// copia a los demás, para que todos compartan paleta, estilo y tipografía.
export async function generateCarouselDirection(batchId: string, extraInstructions?: string): Promise<VisualDirection> {
  const { supabase } = await assertAuth()
  const { data: rows } = await supabase.from("image_clones").select("id, slide_index").eq("batch_id", batchId).order("slide_index")
  if (!rows?.length) throw new Error("Carrusel no encontrado")
  const direction = await generateVisualDirection(rows[0].id as string, [
    "Esta dirección se aplicará a TODOS los slides de un carrusel: define un sistema visual consistente (misma paleta, tipografía, estilo y tratamiento de fondo) que funcione para cada slide.",
    extraInstructions ?? "",
  ].filter(Boolean).join("\n"))
  await supabase.from("image_clones").update({ visual_direction: direction }).eq("batch_id", batchId)
  return direction
}

// Genera (o regenera, si se pasan cloneIds) los slides. Una imagen por
// slide, usando su slide original como referencia de composición.
export async function generateCarouselSlides(batchId: string, config: {
  aspectRatio: string
  brandColor: string | null
  additionalContext: string
  provider?: "replicate" | "apimart"
  cloneIds?: string[]
}): Promise<{ started: number; errors: string[] }> {
  const slides = await getCarouselBatch(batchId)
  const targets = config.cloneIds?.length ? slides.filter((s) => config.cloneIds!.includes(s.cloneId)) : slides
  const errors: string[] = []
  // De 3 en 3 para no chocar con el rate limit del proveedor.
  for (let i = 0; i < targets.length; i += 3) {
    await Promise.all(targets.slice(i, i + 3).map(async (s) => {
      try {
        await generateImages(s.cloneId, {
          adaptedLines: s.lines,
          brandColor: config.brandColor,
          aspectRatio: config.aspectRatio,
          numImages: 1,
          additionalContext: [
            `This is slide ${s.slideIndex + 1} of ${slides.length} of a carousel${s.role ? ` (role: ${s.role})` : ""}. Keep the exact same visual system as the other slides.`,
            config.additionalContext,
          ].filter(Boolean).join("\n"),
          sourceImageUrl: s.sourceImageUrl,
          provider: config.provider,
        })
      } catch (e) {
        errors.push(`Slide ${s.slideIndex + 1}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }))
  }
  return { started: targets.length - errors.length, errors }
}

// Cierra el carrusel: cada slide se queda con su última imagen generada.
export async function finalizeCarousel(batchId: string): Promise<string[]> {
  const slides = await getCarouselBatch(batchId)
  const urls: string[] = []
  for (const s of slides) {
    const last = s.generatedUrls[s.generatedUrls.length - 1]
    if (!last) throw new Error(`El slide ${s.slideIndex + 1} todavía no tiene imagen`)
    await finalizeImageClone(s.cloneId, [last])
    urls.push(last)
  }
  return urls
}
