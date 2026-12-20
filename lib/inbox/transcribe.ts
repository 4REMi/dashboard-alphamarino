// Piloto de WhatsApp: transcripción de notas de voz (no se guardan). Primero
// Groq (Whisper large v3 turbo: muy rápido) si hay GROQ_API_KEY; si falta la
// llave o Groq falla, Gemini (audio en línea) como respaldo. SIN "use server": solo lo llaman las rutas
// app/api/extension/inbox/* después de withExtensionAuth.

import { ExtensionError } from "@/lib/ad-lab/extension"
import { trackedFetch } from "@/lib/api-costs/log"
import type { FeatureKey } from "@/lib/api-costs/features"

type Track = typeof fetch

export const MAX_AUDIO_B64 = 4_000_000 // ~3 MB de audio por envío (WhatsApp: ~1 min ≈ 100 KB)
const str = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : "")

export function parseAudios(raw: unknown): { id: string; base64: string; mime: string }[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ExtensionError("No llegaron audios")
  if (raw.length > 12) throw new ExtensionError("Máximo 12 audios por tanda")
  const out = raw.map((r, i) => {
    const a = (r ?? {}) as Record<string, unknown>
    const mime = str(a.mime, 60).split(";")[0]
    return { id: str(a.id, 200) || `a${i}`, base64: str(a.base64, MAX_AUDIO_B64), mime: /^audio\/[\w.+-]+$/.test(mime) ? mime : "audio/ogg" }
  }).filter((a) => a.base64)
  if (out.reduce((n, a) => n + a.base64.length, 0) > MAX_AUDIO_B64) throw new ExtensionError("Tanda de audio demasiado grande")
  return out
}

// ── Groq (Whisper, API compatible con OpenAI) ─────────────────────

const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
const GROQ_MODEL = process.env.GROQ_STT_MODEL || "whisper-large-v3-turbo"
const EXT: Record<string, string> = { "audio/ogg": "ogg", "audio/opus": "opus", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "m4a", "audio/webm": "webm", "audio/wav": "wav", "audio/x-wav": "wav", "audio/flac": "flac" }

async function transcribeGroq(audio: { base64: string; mime: string }, key: string, track: Track): Promise<string> {
  const form = new FormData()
  const bytes = Buffer.from(audio.base64, "base64")
  form.set("file", new Blob([bytes], { type: audio.mime }), `nota.${EXT[audio.mime] ?? "ogg"}`)
  form.set("model", GROQ_MODEL)
  form.set("response_format", "verbose_json") // trae `duration`: con eso se calcula el costo
  form.set("temperature", "0")
  let last = ""
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await track(GROQ_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    })
    const j = await res.json().catch(() => null)
    if (res.ok) {
      const text = String(j?.text ?? "").trim()
      return text || "(inaudible)"
    }
    last = `Groq ${res.status}: ${j?.error?.message ?? "error"}`
    if (![429, 500, 502, 503].includes(res.status)) break
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
  }
  throw new Error(last || "Groq sin respuesta")
}

// feature: a qué función se carga el costo (Costos en /actividad-ia).
export async function transcribe(audio: { base64: string; mime: string }, feature: FeatureKey = "whatsapp.transcribir"): Promise<string> {
  const track = trackedFetch({ feature })
  const groqKey = process.env.GROQ_API_KEY
  if (groqKey) {
    try {
      return await transcribeGroq(audio, groqKey, track)
    } catch (e) {
      console.warn("[inbox] Groq falló, uso Gemini:", e instanceof Error ? e.message : e)
    }
  }
  return transcribeGemini(audio, track)
}

// ── Respaldo: Gemini (audio en línea) ─────────────────────────────

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models"
const GEMINI_MODELS = [process.env.GEMINI_MODEL, "gemini-3.8-flash", "gemini-flash-latest", "gemini-3-flash-preview"]
  .filter((m, i, a): m is string => !!m && a.indexOf(m) === i)

async function transcribeGemini(audio: { base64: string; mime: string }, track: Track): Promise<string> {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new Error("Falta GROQ_API_KEY o GEMINI_API_KEY en el servidor")
  let lastError = "sin respuesta"
  for (const model of GEMINI_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await track(`${GEMINI}/${model}:generateContent?key=${key}`, {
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

// Transcribir una tanda (revisión de historial: la extensión manda los audios
// por tandas y luego el texto completo a processInbox).
export async function transcribeMany(audios: { id: string; base64: string; mime: string }[]) {
  const transcripts: { id: string; text: string }[] = []
  const errors: string[] = []
  await Promise.all(audios.map(async (a) => {
    try {
      transcripts.push({ id: a.id, text: await transcribe(a) })
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }))
  return { transcripts, errors }
}
