// Subida reanudable (protocolo TUS) a Supabase Storage desde el servidor.
//
// Para archivos grandes (videos de cientos de MB o GB): se manda en trozos
// de 6 MB (el tamaño que pide Supabase), así que nunca se carga el archivo
// entero en memoria, y si la función se acaba a la mitad se puede continuar
// después desde el último byte confirmado (la URL de subida dura 24 h).
//
// SIN "use server" a propósito: usa la llave de servicio.

export const TUS_CHUNK = 6 * 1024 * 1024

function base(): { endpoint: string; key: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error("Falta NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY")
  return { endpoint: `${url.replace(/\/$/, "")}/storage/v1/upload/resumable`, key }
}

function authHeaders(key: string): Record<string, string> {
  return { Authorization: `Bearer ${key}`, apikey: key, "Tus-Resumable": "1.0.0" }
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64")

export class StorageUploadError extends Error {
  constructor(message: string, readonly transient: boolean) {
    super(message)
    this.name = "StorageUploadError"
  }
}

async function failure(res: Response, what: string): Promise<StorageUploadError> {
  const body = (await res.text().catch(() => "")).slice(0, 300)
  if (res.status === 413 || /maximum allowed size|too large|exceeded/i.test(body)) {
    return new StorageUploadError("Supabase rechazó el archivo por tamaño: sube el «Upload file size limit» en Supabase → Storage → Settings (y el del bucket creative-assets si tiene uno).", false)
  }
  return new StorageUploadError(`Storage (${what}) respondió ${res.status}${body ? `: ${body}` : ""}`, res.status >= 500 || res.status === 429 || res.status === 409)
}

// Crea la subida y regresa su URL (para PATCH/HEAD).
export async function createResumableUpload(opts: { bucket: string; path: string; size: number; contentType: string }): Promise<string> {
  const { endpoint, key } = base()
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      ...authHeaders(key),
      "Upload-Length": String(opts.size),
      "Upload-Metadata": [
        `bucketName ${b64(opts.bucket)}`,
        `objectName ${b64(opts.path)}`,
        `contentType ${b64(opts.contentType)}`,
        `cacheControl ${b64("3600")}`,
      ].join(","),
      "x-upsert": "true",
    },
    signal: AbortSignal.timeout(30_000),
  })
  const loc = res.headers.get("location")
  if (res.status !== 201 || !loc) throw await failure(res, "crear subida")
  return new URL(loc, endpoint).toString()
}

// Cuántos bytes ya confirmó Storage; null si la subida ya no existe (expiró).
export async function resumableOffset(uploadUrl: string): Promise<number | null> {
  const { key } = base()
  const res = await fetch(uploadUrl, { method: "HEAD", headers: authHeaders(key), signal: AbortSignal.timeout(20_000) })
  if (res.status === 404 || res.status === 410) return null
  if (!res.ok) throw await failure(res, "consultar subida")
  return Number(res.headers.get("upload-offset") ?? 0)
}

export async function patchChunk(uploadUrl: string, offset: number, chunk: Uint8Array<ArrayBuffer>): Promise<number> {
  const { key } = base()
  let lastErr: StorageUploadError | null = null
  // Un trozo que falla por red se reintenta un par de veces antes de rendirse.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(uploadUrl, {
        method: "PATCH",
        headers: { ...authHeaders(key), "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" },
        body: chunk,
        signal: AbortSignal.timeout(60_000),
      })
      if (res.status === 204 || res.ok) return Number(res.headers.get("upload-offset") ?? offset + chunk.byteLength)
      lastErr = await failure(res, "subir trozo")
      if (!lastErr.transient) throw lastErr
    } catch (e) {
      if (e instanceof StorageUploadError && !e.transient) throw e
      lastErr = e instanceof StorageUploadError ? e : new StorageUploadError(`Se cortó la subida a Storage (${e instanceof Error ? e.message : String(e)})`, true)
    }
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
  }
  throw lastErr!
}
