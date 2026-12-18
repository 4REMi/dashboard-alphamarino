"use server"

import { requireSessionOrTrusted } from "@/lib/auth/guards"
import { createAdminClient } from "@/lib/supabase/admin"
import { trackedFetch } from "@/lib/api-costs/log"

const REPLICATE_BASE  = "https://api.replicate.com/v1"
const REPLICATE_MODEL = "google/nano-banana-pro"

function replicateHeaders() {
  const token = process.env.REPLICATE_KEY
  if (!token) throw new Error("REPLICATE_KEY no configurado")
  return {
    Authorization:  `Bearer ${token}`,
    "Content-Type": "application/json",
  }
}

/** Submit one resize prediction, retrying on 429 rate-limit responses. Returns prediction ID. */
export async function submitResizePrediction(imageUrl: string, ratio: string): Promise<string> {
  await requireSessionOrTrusted()
  const body = JSON.stringify({
    input: {
      prompt:              "",
      image_input:         [imageUrl],
      aspect_ratio:        ratio,
      resolution:          "2K",
      output_format:       "jpg",
      safety_filter_level: "block_only_high",
    },
  })

  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await trackedFetch({ feature: "imagenes.redimensionar" })(`${REPLICATE_BASE}/models/${REPLICATE_MODEL}/predictions`, {
      method: "POST", headers: replicateHeaders(), body, cache: "no-store",
    })

    if (res.ok) {
      const data = await res.json() as { id: string }
      return data.id
    }

    const err = await res.json().catch(() => ({})) as { detail?: string }

    // Rate-limited: parse the suggested wait time and retry
    if (res.status === 429 && attempt < 5) {
      const match = (err.detail ?? "").match(/~?(\d+)s/)
      const waitMs = match ? (parseInt(match[1]) + 3) * 1000 : 15_000
      await new Promise((r) => setTimeout(r, waitMs))
      continue
    }

    throw new Error(err.detail ?? `Replicate error ${res.status}`)
  }

  throw new Error("Rate limit de Replicate: demasiados intentos. Espera un momento e intenta de nuevo.")
}

/** Poll one prediction. Returns status + output URL when done. */
export async function pollResizePrediction(predictionId: string): Promise<{
  status: string
  url?: string
  error?: string
}> {
  await requireSessionOrTrusted()
  const token = process.env.REPLICATE_KEY
  if (!token) throw new Error("REPLICATE_KEY no configurado")

  const res = await fetch(`${REPLICATE_BASE}/predictions/${predictionId}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache:   "no-store",
  })
  if (!res.ok) return { status: "failed" }

  const data = await res.json() as {
    status: string
    output?: string | string[] | null
    error?: string | null
  }
  const raw = data.output
  const url = Array.isArray(raw) ? raw[0] : raw ? String(raw) : undefined

  return { status: data.status, url, error: data.error ?? undefined }
}

/** Mirror a Replicate output URL to Supabase Storage (they expire). Returns stable public URL. */
export async function mirrorResizeResult(replicateUrl: string, sessionId: string, ratio: string): Promise<string> {
  await requireSessionOrTrusted()
  const admin = createAdminClient()
  try {
    const fetched = await fetch(replicateUrl, { signal: AbortSignal.timeout(30_000) })
    if (!fetched.ok) return replicateUrl

    const buffer      = await fetched.arrayBuffer()
    const contentType = fetched.headers.get("content-type") ?? "image/jpeg"
    const ext         = contentType.split("/")[1]?.split(";")[0] ?? "jpg"
    const safeRatio   = ratio.replace(":", "x")
    const path        = `resizes/${sessionId}/${safeRatio}.${ext}`

    const { error } = await admin.storage.from("ad-lab").upload(path, buffer, { contentType, upsert: true })
    if (error) return replicateUrl

    return admin.storage.from("ad-lab").getPublicUrl(path).data.publicUrl
  } catch {
    return replicateUrl
  }
}
