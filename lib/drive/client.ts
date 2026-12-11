// Cliente mínimo de la API de Google Drive (v3), sin dependencias.
//
// SIN "use server" a propósito: descarga archivos y usa credenciales; solo
// lo llaman módulos del servidor que ya verificaron permisos
// (lib/drive/import-jobs.ts, lib/actions/drive-import.ts, lib/mcp/drive-tools.ts).
//
// Credenciales (variables de entorno, ver docs/agent-guides/creative-tracker.md):
//  - GOOGLE_SERVICE_ACCOUNT_JSON: la llave .json de una cuenta de servicio de
//    Google Cloud con la API de Drive activada (el JSON tal cual o en base64).
//    Ve todo lo que se le comparte a su correo (client_email) y también los
//    archivos "cualquiera con el enlace".
//  - GOOGLE_DRIVE_API_KEY (opcional): respaldo para archivos "cualquiera con
//    el enlace" si la cuenta de servicio no puede (o no está configurada).
// Con cualquiera de las dos basta; si están las dos, se intenta primero la
// cuenta de servicio y, si Drive responde 403/404, la clave de API.

import { createSign } from "crypto"

const API = "https://www.googleapis.com/drive/v3"
const SCOPE = "https://www.googleapis.com/auth/drive.readonly"
const FOLDER_MIME = "application/vnd.google-apps.folder"
const SHORTCUT_MIME = "application/vnd.google-apps.shortcut"

// Videos: 2 GB por defecto (lo que acepta la Files API de Gemini para el
// análisis; Meta acepta más). Ajustable con DRIVE_MAX_VIDEO_MB. Se copian a
// Storage por trozos (lib/storage/resumable-upload.ts), sin cargarlos
// enteros en memoria. Supabase debe permitir ese tamaño (Storage → Settings).
const envMb = Number(process.env.DRIVE_MAX_VIDEO_MB)
export const DRIVE_MAX_VIDEO_BYTES = (Number.isFinite(envMb) && envMb > 0 ? envMb : 2048) * 1024 * 1024
export const DRIVE_MAX_IMAGE_BYTES = 20 * 1024 * 1024
export const maxLabel = (kind: "video" | "image") => {
  const mb = (kind === "video" ? DRIVE_MAX_VIDEO_BYTES : DRIVE_MAX_IMAGE_BYTES) / 1024 / 1024
  return mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${Math.round(mb)} MB`
}
const fmtSize = (bytes: number) => bytes >= 1024 ** 3 ? `${Math.round((bytes / 1024 ** 3) * 10) / 10} GB` : `${Math.round(bytes / 1024 / 1024)} MB`

export class DriveError extends Error {
  constructor(message: string, readonly status = 0, readonly transient = false) {
    super(message)
    this.name = "DriveError"
  }
}

// ── Links ─────────────────────────────────────────────────────────────

export interface ParsedDriveLink {
  id: string
  resourceKey: string | null
  // Lo que dice la forma del link; la API confirma después.
  hint: "file" | "folder" | null
}

const ID_RE = /^[A-Za-z0-9_-]{20,}$/

// Acepta los formatos que da Drive al compartir (archivo o carpeta), el
// link de descarga y el id suelto. Regresa null si no parece de Drive.
export function parseDriveUrl(input: string): ParsedDriveLink | null {
  const raw = input.trim()
  if (!raw) return null
  if (ID_RE.test(raw)) return { id: raw, resourceKey: null, hint: null }

  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return null
  }
  if (!/(^|\.)(drive|docs)\.google\.com$/i.test(url.hostname) && !/^drive\.usercontent\.google\.com$/i.test(url.hostname)) return null

  const resourceKey = url.searchParams.get("resourcekey") || null
  const folder = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(url.pathname)
  if (folder) return { id: folder[1], resourceKey, hint: "folder" }
  const file = /\/(?:file\/)?d\/([A-Za-z0-9_-]{10,})/.exec(url.pathname)
  if (file) return { id: file[1], resourceKey, hint: "file" }
  const qid = url.searchParams.get("id")
  if (qid && /^[A-Za-z0-9_-]{10,}$/.test(qid)) return { id: qid, resourceKey, hint: null }
  return null
}

export function driveFileUrl(id: string): string {
  return `https://drive.google.com/file/d/${id}/view`
}

// ── Credenciales ──────────────────────────────────────────────────────

interface ServiceAccount { client_email: string; private_key: string; token_uri?: string }

let cachedSa: ServiceAccount | null | undefined
let saProblem: string | null = null
function serviceAccount(): ServiceAccount | null {
  if (cachedSa !== undefined) return cachedSa
  let raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
  cachedSa = null
  if (!raw) return cachedSa
  // Tolerar el JSON pegado entre comillas.
  if ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"') && !raw.startsWith('"{'))) raw = raw.slice(1, -1).trim()
  try {
    let parsed: unknown = JSON.parse(raw.startsWith("{") || raw.startsWith('"') ? raw : Buffer.from(raw, "base64").toString("utf8"))
    if (typeof parsed === "string") parsed = JSON.parse(parsed)   // JSON escapado como texto
    const j = parsed as ServiceAccount
    if (j.client_email && j.private_key) {
      cachedSa = { ...j, private_key: j.private_key.replace(/\\n/g, "\n") }
    } else {
      saProblem = "GOOGLE_SERVICE_ACCOUNT_JSON existe pero no trae client_email y private_key: pega el contenido COMPLETO del archivo .json de la llave."
    }
  } catch {
    saProblem = "GOOGLE_SERVICE_ACCOUNT_JSON existe pero no es un JSON válido: pega el contenido completo del archivo .json de la llave, tal cual, sin cortar."
  }
  if (saProblem) console.error("[drive]", saProblem)
  return cachedSa
}

const apiKey = () => process.env.GOOGLE_DRIVE_API_KEY?.trim() || null

export function driveConfigured(): boolean {
  return !!serviceAccount() || !!apiKey()
}

// Por qué no está configurado (para el mensaje de error), o null si sí.
export function driveConfigProblem(): string | null {
  if (driveConfigured()) return null
  return saProblem ?? "La importación desde Google Drive no está configurada: falta la variable GOOGLE_SERVICE_ACCOUNT_JSON en el servidor (Vercel → Settings → Environment Variables, entorno Production) o falta volver a desplegar después de agregarla."
}

// Correo con el que hay que compartir carpetas privadas (o null).
export function driveServiceAccountEmail(): string | null {
  return serviceAccount()?.client_email ?? null
}

export function driveAccessHint(): string {
  const email = driveServiceAccountEmail()
  return email
    ? `Compártelo con ${email} (como lector) o ponlo como "cualquiera con el enlace".`
    : `Ponlo como "cualquiera con el enlace".`
}

let cachedToken: { token: string; exp: number } | null = null

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")

async function serviceAccountToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.token
  const aud = sa.token_uri || "https://oauth2.googleapis.com/token"
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud, iat: now, exp: now + 3600 }))
  const signer = createSign("RSA-SHA256")
  signer.update(`${header}.${claims}`)
  const jwt = `${header}.${claims}.${b64url(signer.sign(sa.private_key))}`
  const res = await fetch(aud, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => "")
    console.error("[drive] token de la cuenta de servicio falló", res.status, detail.slice(0, 300))
    throw new DriveError("No se pudo autenticar la cuenta de servicio de Google (revisa GOOGLE_SERVICE_ACCOUNT_JSON).", res.status)
  }
  const j = (await res.json()) as { access_token: string; expires_in: number }
  cachedToken = { token: j.access_token, exp: now + (j.expires_in ?? 3600) }
  return j.access_token
}

type Auth = { kind: "sa"; token: string } | { kind: "key"; key: string }

async function authChain(): Promise<Auth[]> {
  const chain: Auth[] = []
  const sa = serviceAccount()
  if (sa) chain.push({ kind: "sa", token: await serviceAccountToken(sa) })
  const key = apiKey()
  if (key) chain.push({ kind: "key", key })
  if (!chain.length) throw new DriveError(driveConfigProblem() ?? "La importación desde Google Drive no está configurada.")
  return chain
}

// GET a la API probando cada credencial; la siguiente solo si Drive dice
// que no hay acceso (403/404). Regresa la respuesta OK o lanza DriveError.
async function driveGet(
  path: string,
  params: Record<string, string>,
  resourceKeys: { id: string; key: string | null }[],
  timeoutMs = 20_000,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const chain = await authChain()
  const rk = resourceKeys.filter((r) => r.key).map((r) => `${r.id}/${r.key}`).join(",")
  let last: Response | null = null
  for (const auth of chain) {
    const qs = new URLSearchParams({ supportsAllDrives: "true", ...params })
    if (auth.kind === "key") qs.set("key", auth.key)
    const headers: Record<string, string> = { ...extraHeaders }
    if (auth.kind === "sa") headers.Authorization = `Bearer ${auth.token}`
    if (rk) headers["X-Goog-Drive-Resource-Keys"] = rk
    let res: Response
    try {
      res = await fetch(`${API}${path}?${qs}`, { headers, signal: AbortSignal.timeout(timeoutMs) })
    } catch (e) {
      throw new DriveError(`No se pudo conectar con Google Drive (${e instanceof Error ? e.message : String(e)}).`, 0, true)
    }
    if (res.ok) return res
    last = res
    if (res.status !== 403 && res.status !== 404) break
  }
  throw await toDriveError(last!)
}

async function toDriveError(res: Response): Promise<DriveError> {
  let reason = ""
  try {
    const j = (await res.json()) as { error?: { message?: string; errors?: { reason?: string }[] } }
    reason = j.error?.errors?.[0]?.reason ?? j.error?.message ?? ""
  } catch { /* cuerpo no JSON */ }
  if (res.status === 404 || (res.status === 403 && /forbidden|insufficient|notFound|cannotDownload/i.test(reason))) {
    return new DriveError(`No tengo acceso a ese archivo de Drive (o no existe). ${driveAccessHint()}`, res.status)
  }
  if (res.status === 429 || /rateLimit|userRateLimit|quota/i.test(reason)) {
    return new DriveError("Google Drive pidió esperar (límite de uso). Se reintenta en un momento.", res.status, true)
  }
  if (res.status >= 500) return new DriveError(`Google Drive falló (${res.status}). Se reintenta en un momento.`, res.status, true)
  return new DriveError(`Google Drive respondió ${res.status}${reason ? ` (${reason})` : ""}.`, res.status)
}

// ── Metadatos y carpetas ─────────────────────────────────────────────

export interface DriveFile {
  id: string
  resourceKey: string | null
  name: string
  mimeType: string
  kind: "video" | "image" | "folder" | "other"
  size: number | null
  thumbnailLink: string | null
  durationMs: number | null
}

const FILE_FIELDS = "id,name,mimeType,size,thumbnailLink,resourceKey,videoMediaMetadata(durationMillis),shortcutDetails(targetId,targetMimeType,targetResourceKey)"

function kindOf(mime: string): DriveFile["kind"] {
  if (mime === FOLDER_MIME) return "folder"
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("image/")) return "image"
  return "other"
}

interface RawFile {
  id: string; name: string; mimeType: string; size?: string; thumbnailLink?: string; resourceKey?: string
  videoMediaMetadata?: { durationMillis?: string }
  shortcutDetails?: { targetId: string; targetMimeType?: string; targetResourceKey?: string }
}

function toFile(r: RawFile, fallbackKey: string | null): DriveFile {
  return {
    id: r.id,
    resourceKey: r.resourceKey ?? fallbackKey,
    name: r.name,
    mimeType: r.mimeType,
    kind: kindOf(r.mimeType),
    size: r.size ? Number(r.size) : null,
    thumbnailLink: r.thumbnailLink ?? null,
    durationMs: r.videoMediaMetadata?.durationMillis ? Number(r.videoMediaMetadata.durationMillis) : null,
  }
}

export async function getDriveFile(id: string, resourceKey: string | null = null): Promise<DriveFile> {
  const res = await driveGet(`/files/${encodeURIComponent(id)}`, { fields: FILE_FIELDS }, [{ id, key: resourceKey }])
  const raw = (await res.json()) as RawFile
  // Acceso directo de Drive → el archivo al que apunta.
  if (raw.mimeType === SHORTCUT_MIME && raw.shortcutDetails?.targetId) {
    return getDriveFile(raw.shortcutDetails.targetId, raw.shortcutDetails.targetResourceKey ?? null)
  }
  return toFile(raw, resourceKey)
}

export interface DriveFolderListing {
  folder: DriveFile
  files: DriveFile[]        // solo videos e imágenes, por nombre
  subfolders: DriveFile[]   // no se recorren: se avisan
  skipped: number           // otros tipos (docs, zips…)
  truncated: boolean
}

const MAX_LIST = 500

export async function listDriveFolder(id: string, resourceKey: string | null = null): Promise<DriveFolderListing> {
  const folder = await getDriveFile(id, resourceKey)
  if (folder.kind !== "folder") throw new DriveError("Ese link es de un archivo, no de una carpeta.")
  const all: DriveFile[] = []
  let pageToken: string | undefined
  let truncated = false
  do {
    const params: Record<string, string> = {
      q: `'${folder.id.replace(/'/g, "")}' in parents and trashed = false`,
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      pageSize: "200",
      orderBy: "name_natural",
      includeItemsFromAllDrives: "true",
    }
    if (pageToken) params.pageToken = pageToken
    const res = await driveGet("/files", params, [{ id: folder.id, key: folder.resourceKey }])
    const j = (await res.json()) as { files?: RawFile[]; nextPageToken?: string }
    for (const r of j.files ?? []) {
      if (r.mimeType === SHORTCUT_MIME && r.shortcutDetails?.targetId) {
        // Accesos directos dentro de la carpeta: se listan con el tipo del destino.
        const tm = r.shortcutDetails.targetMimeType ?? ""
        all.push({ ...toFile({ ...r, id: r.shortcutDetails.targetId, mimeType: tm, resourceKey: r.shortcutDetails.targetResourceKey }, null), size: null, thumbnailLink: null })
      } else {
        all.push(toFile(r, null))
      }
    }
    pageToken = j.nextPageToken
    if (all.length >= MAX_LIST && pageToken) { truncated = true; break }
  } while (pageToken)

  return {
    folder,
    files: all.filter((f) => f.kind === "video" || f.kind === "image"),
    subfolders: all.filter((f) => f.kind === "folder"),
    skipped: all.filter((f) => f.kind === "other").length,
    truncated,
  }
}

// ¿Se puede importar? null = sí; si no, el motivo.
export function importableProblem(f: DriveFile): string | null {
  if (f.kind === "folder") return "Es una carpeta"
  if (f.kind !== "video" && f.kind !== "image") return "No es video ni imagen"
  const max = f.kind === "video" ? DRIVE_MAX_VIDEO_BYTES : DRIVE_MAX_IMAGE_BYTES
  if (f.size != null && f.size > max) return `Pesa ${fmtSize(f.size)} (máximo ${maxLabel(f.kind)})`
  return null
}

// ── Descargas ────────────────────────────────────────────────────────

// Archivo completo en memoria: solo para imágenes y archivos chicos.
export async function downloadDriveFile(f: DriveFile, timeoutMs = 240_000): Promise<{ data: ArrayBuffer; contentType: string }> {
  const res = await driveGet(`/files/${encodeURIComponent(f.id)}`, { alt: "media" }, [{ id: f.id, key: f.resourceKey }], timeoutMs)
  const max = f.kind === "video" ? DRIVE_MAX_VIDEO_BYTES : DRIVE_MAX_IMAGE_BYTES
  const len = Number(res.headers.get("content-length") ?? 0)
  if (len > max) throw new DriveError(`El archivo pesa ${fmtSize(len)} (máximo ${maxLabel(f.kind === "video" ? "video" : "image")}).`)
  let data: ArrayBuffer
  try {
    data = await res.arrayBuffer()
  } catch (e) {
    throw new DriveError(`La descarga desde Drive se cortó (${e instanceof Error ? e.message : String(e)}).`, 0, true)
  }
  if (data.byteLength > max) throw new DriveError(`El archivo pesa más de ${maxLabel(f.kind === "video" ? "video" : "image")}.`)
  if (data.byteLength === 0) throw new DriveError("Drive regresó un archivo vacío.", 0, true)
  return { data, contentType: f.mimeType || res.headers.get("content-type") || "application/octet-stream" }
}

// Descarga por streaming desde el byte `offset` (para continuar una copia
// cortada). Quien la usa lee el cuerpo por partes; no hay límite de tiempo
// total aquí: el que copia decide cuándo parar.
export async function openDriveStream(f: DriveFile, offset = 0): Promise<ReadableStream<Uint8Array>> {
  const res = await driveGet(
    `/files/${encodeURIComponent(f.id)}`, { alt: "media" }, [{ id: f.id, key: f.resourceKey }],
    60_000, offset > 0 ? { Range: `bytes=${offset}-` } : {},
  )
  if (offset > 0 && res.status !== 206) throw new DriveError("Drive no permitió continuar la descarga desde donde se quedó.", res.status, true)
  if (!res.body) throw new DriveError("Drive no regresó el archivo.", res.status, true)
  return res.body
}

// Miniatura que genera Drive (en videos recién subidos puede no existir
// todavía). Mejor esfuerzo: null si no hay.
export async function downloadDriveThumbnail(f: DriveFile): Promise<ArrayBuffer | null> {
  if (!f.thumbnailLink) return null
  const url = f.thumbnailLink.replace(/=s\d+$/, "=s1280")
  const sa = serviceAccount()
  const attempts: Record<string, string>[] = []
  if (sa) {
    try { attempts.push({ Authorization: `Bearer ${await serviceAccountToken(sa)}` }) } catch { /* sigue sin token */ }
  }
  attempts.push({})
  for (const headers of attempts) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) })
      if (res.ok && (res.headers.get("content-type") ?? "").startsWith("image/")) return await res.arrayBuffer()
    } catch { /* siguiente intento */ }
  }
  return null
}

export function extensionFor(f: Pick<DriveFile, "name" | "mimeType" | "kind">): string {
  const fromName = /\.([A-Za-z0-9]{2,4})$/.exec(f.name)?.[1]?.toLowerCase()
  if (fromName) return fromName
  const fromMime: Record<string, string> = {
    "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-m4v": "m4v",
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic",
  }
  return fromMime[f.mimeType] ?? (f.kind === "video" ? "mp4" : "jpg")
}
