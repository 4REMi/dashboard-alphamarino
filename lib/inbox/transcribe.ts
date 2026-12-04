// Piloto de WhatsApp: transcripción de notas de voz con Gemini (audio en
// línea, no se guarda). SIN "use server": solo lo llaman las rutas
// app/api/extension/inbox/* después de withExtensionAuth.

import { ExtensionError } from "@/lib/ad-lab/extension"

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

// ── Transcripción (Gemini, audio en línea) ────────────────────────

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models"
const GEMINI_MODELS = [process.env.GEMINI_MODEL, "gemini-3.8-flash", "gemini-flash-latest", "gemini-3-flash-preview"]
  .filter((m, i, a): m is string => !!m && a.indexOf(m) === i)

export async function transcribe(audio: { base64: string; mime: string }): Promise<string> {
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
