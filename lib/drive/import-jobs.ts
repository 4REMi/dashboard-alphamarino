// Importar creativos desde Google Drive: la cola y el trabajador.
//
// Flujo: quien importa (modal del Creative Tracker, clasificador o MCP)
// llama enqueueDriveImport → se crea el asset al momento con
// import_status 'pending' y se despierta al trabajador
// (/api/drive-import-worker, mismo patrón que la cola de auditorías en
// lib/ad-audit/analysis-jobs.ts). El trabajador toma hasta 2 a la vez, los
// descarga de Drive, los sube a Storage (creative-assets) con su miniatura y
// deja el asset igual que uno subido a mano (import_status NULL). Si quedan
// más, se vuelve a despertar. Si la cadena se corta (deploy, error de red),
// la siguiente consulta de estado (getDriveImportStatuses) la retoma.
//
// SIN "use server" a propósito: usa el cliente admin. Quien lo llama ya
// verificó la sesión o el token del MCP; aquí se verifica el permiso sobre
// el proyecto con assertCanManageProjectAssets.

import { headers } from "next/headers"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  DriveError, downloadDriveThumbnail, extensionFor, getDriveFile, importableProblem, openDriveStream,
  type DriveFile,
} from "@/lib/drive/client"
import { StorageUploadError, TUS_CHUNK, createResumableUpload, patchChunk, resumableOffset } from "@/lib/storage/resumable-upload"

const BATCH = 2
const STALE_MS = 6 * 60_000     // una vuelta no pasa de ~5 min (límite de Vercel)
// Cada vuelta del trabajador copia hasta este tiempo; si el video no
// terminó, guarda su avance y vuelve a la cola para la siguiente vuelta.
const SLICE_MS = 230_000
const PROGRESS_EVERY = 5 * TUS_CHUNK  // guardar avance cada ~30 MB
const MAX_ATTEMPTS = 3
const BUCKET = "creative-assets"

const db = () => createAdminClient()

export type ImportStatus = "pending" | "importing" | "error" | null

// ── Permisos ──────────────────────────────────────────────────────────

// Mismo criterio que subir un asset a mano (assertCanManageAssets en
// lib/actions/creatives.ts y la RLS de la migración 042): admin/subadmin o
// miembro del proyecto.
export async function assertCanManageProjectAssets(projectId: string, profileId: string): Promise<void> {
  const { data: me } = await db().from("profiles").select("role").eq("id", profileId).single()
  if (me?.role === "admin" || me?.role === "subadmin") return
  const { data } = await db().from("project_members").select("project_id").eq("project_id", projectId).eq("profile_id", profileId).maybeSingle()
  if (!data) throw new Error("No tienes permiso para subir creativos a este proyecto (solo admin/subadmin o miembros del proyecto).")
}

// ── Duplicados ────────────────────────────────────────────────────────

export interface DriveDuplicate { assetId: string; conceptName: string | null; status: ImportStatus }

// Archivos de Drive que ya se importaron a este proyecto (fileId → el asset más reciente).
export async function findDriveDuplicates(projectId: string, fileIds: string[]): Promise<Map<string, DriveDuplicate>> {
  const out = new Map<string, DriveDuplicate>()
  if (!fileIds.length) return out
  const { data } = await db()
    .from("creative_assets")
    .select("id, drive_file_id, import_status, created_at, concept:creative_concepts!concept_id(name)")
    .eq("project_id", projectId)
    .in("drive_file_id", fileIds)
    .order("created_at", { ascending: true })
  for (const r of data ?? []) {
    out.set(r.drive_file_id as string, {
      assetId: r.id as string,
      conceptName: (r.concept as unknown as { name: string } | null)?.name ?? null,
      status: (r.import_status as ImportStatus) ?? null,
    })
  }
  return out
}

// ── Encolar ───────────────────────────────────────────────────────────

export interface EnqueueInput {
  projectId: string
  profileId: string
  file: DriveFile
  conceptId?: string | null
  briefId?: string | null
  platform?: string | null
  revisesAssetId?: string | null
  cycleId?: string | null
}

// Crea el asset (borrador, oculto al cliente) en estado 'pending' y regresa
// su id. No despierta al trabajador: el que llama hace kickDriveImportWorker
// una vez al final (con after()), aunque encole varios.
export async function enqueueDriveImport(input: EnqueueInput): Promise<string> {
  const { projectId, file } = input
  await assertCanManageProjectAssets(projectId, input.profileId)
  const problem = importableProblem(file)
  if (problem) throw new Error(`"${file.name}": ${problem}.`)

  // Lo que llega como id debe ser de ESTE proyecto (la action es pública).
  if (input.conceptId) {
    const { data } = await db().from("creative_concepts").select("id").eq("id", input.conceptId).eq("project_id", projectId).maybeSingle()
    if (!data) throw new Error("El concepto no es de este proyecto.")
  }
  if (input.briefId) {
    const { data } = await db().from("creative_briefs").select("id, concept_id, concept:creative_concepts(project_id)").eq("id", input.briefId).maybeSingle()
    const briefProject = (data?.concept as unknown as { project_id: string } | null)?.project_id
    if (!data || briefProject !== projectId || (input.conceptId && data.concept_id !== input.conceptId)) throw new Error("El brief no es de este concepto.")
  }
  if (input.revisesAssetId) {
    const { data } = await db().from("creative_assets").select("id").eq("id", input.revisesAssetId).eq("project_id", projectId).maybeSingle()
    if (!data) throw new Error("El asset que se revisa no es de este proyecto.")
  }
  if (input.cycleId) {
    const { data } = await db().from("paid_media_cycles").select("id").eq("id", input.cycleId).eq("project_id", projectId).maybeSingle()
    if (!data) throw new Error("El ciclo no es de este proyecto.")
  }

  const isVideo = file.kind === "video"
  const { data, error } = await db().from("creative_assets").insert({
    project_id:         projectId,
    cycle_id:           input.cycleId ?? null,
    concept_id:         input.conceptId ?? null,
    brief_id:           input.briefId ?? null,
    platform:           input.platform || null,
    revises_asset_id:   input.revisesAssetId ?? null,
    file_type:          isVideo ? "video" : "image",
    format:             isVideo ? "Video" : "Imagen",
    // Igual que createAsset: nace oculto al cliente.
    client_visible:     false,
    source_kind:        "drive",
    drive_file_id:      file.id,
    drive_resource_key: file.resourceKey,
    drive_file_name:    file.name,
    import_status:      "pending",
  }).select("id").single()
  if (error) {
    if (/import_status|drive_file_id|source_kind/.test(error.message)) throw new Error("Falta correr la migración 141 (importar desde Drive).")
    throw new Error(error.message)
  }
  return data.id as string
}

// Volver a intentar una importación que falló.
export async function retryDriveImportRow(projectId: string, assetId: string, profileId: string): Promise<void> {
  await assertCanManageProjectAssets(projectId, profileId)
  const { data, error } = await db()
    .from("creative_assets")
    .update({ import_status: "pending", import_error: null, import_attempts: 0, import_started_at: null })
    .eq("id", assetId).eq("project_id", projectId).eq("import_status", "error")
    .select("id")
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error("Ese asset no tiene una importación fallida que reintentar.")
}

// ── Estado ────────────────────────────────────────────────────────────

export interface DriveImportState {
  id: string
  status: ImportStatus
  error: string | null
  fileName: string | null
  fileType: string | null
  filePath: string | null
  thumbnailPath: string | null
  bytesDone: number | null
  bytesTotal: number | null
}

export async function getDriveImportStatuses(projectId: string, assetIds: string[]): Promise<DriveImportState[]> {
  if (!assetIds.length) return []
  const { data } = await db()
    .from("creative_assets")
    .select("id, import_status, import_error, drive_file_name, file_type, file_path, thumbnail_path, import_bytes_done, import_bytes_total")
    .eq("project_id", projectId)
    .in("id", assetIds)
  return (data ?? []).map((r) => ({
    id: r.id as string,
    status: (r.import_status as ImportStatus) ?? null,
    error: (r.import_error as string | null) ?? null,
    fileName: (r.drive_file_name as string | null) ?? null,
    fileType: (r.file_type as string | null) ?? null,
    filePath: (r.file_path as string | null) ?? null,
    thumbnailPath: (r.thumbnail_path as string | null) ?? null,
    bytesDone: r.import_bytes_done != null ? Number(r.import_bytes_done) : null,
    bytesTotal: r.import_bytes_total != null ? Number(r.import_bytes_total) : null,
  }))
}

// ¿Hay trabajo en la cola sin nadie trabajando? (la cadena se cortó)
export async function driveQueueNeedsKick(): Promise<boolean> {
  const { data } = await db()
    .from("creative_assets")
    .select("import_status, import_started_at, created_at")
    .in("import_status", ["pending", "importing"])
    .limit(50)
  const rows = data ?? []
  const now = Date.now()
  const working = rows.some((r) => r.import_status === "importing" && r.import_started_at && now - new Date(r.import_started_at as string).getTime() < STALE_MS)
  return rows.length > 0 && !working
}

// ── Trabajador ────────────────────────────────────────────────────────

export async function processDriveImportQueue(): Promise<{ processed: number; remaining: number }> {
  const admin = db()
  const deadline = Date.now() + SLICE_MS

  // Vueltas que se quedaron colgadas (la función murió) → a la cola otra vez.
  // Conservan su avance: la siguiente vuelta continúa desde ahí.
  const staleBefore = new Date(Date.now() - STALE_MS).toISOString()
  await admin.from("creative_assets")
    .update({ import_status: "pending" })
    .eq("import_status", "importing")
    .lt("import_started_at", staleBefore)

  const { data: candidates } = await admin
    .from("creative_assets")
    .select("id, import_attempts")
    .eq("import_status", "pending")
    .order("created_at", { ascending: true })
    .limit(BATCH)

  const claimed: string[] = []
  for (const c of candidates ?? []) {
    // Reclamar con condición: si otro trabajador ya lo tomó, no se repite.
    const { data } = await admin.from("creative_assets")
      .update({ import_status: "importing", import_started_at: new Date().toISOString(), import_attempts: ((c.import_attempts as number) ?? 0) + 1 })
      .eq("id", c.id).eq("import_status", "pending")
      .select("id")
    if (data?.length) claimed.push(c.id as string)
  }

  await Promise.all(claimed.map((id) => runDriveImport(id, deadline)))

  const { count } = await admin.from("creative_assets").select("id", { count: "exact", head: true }).eq("import_status", "pending")
  return { processed: claimed.length, remaining: count ?? 0 }
}

class OutOfSlice extends Error {}

interface ImportRow {
  id: string
  project_id: string
  drive_file_id: string | null
  drive_resource_key: string | null
  import_attempts: number | null
  import_upload_url: string | null
  import_target_path: string | null
  import_bytes_done: number | null
}

async function runDriveImport(assetId: string, deadline: number): Promise<void> {
  const admin = db()
  const { data } = await admin
    .from("creative_assets")
    .select("id, project_id, drive_file_id, drive_resource_key, import_attempts, import_upload_url, import_target_path, import_bytes_done")
    .eq("id", assetId)
    .single()
  const row = data as ImportRow | null
  if (!row?.drive_file_id) {
    await admin.from("creative_assets").update({ import_status: "error", import_error: "El asset no tiene archivo de Drive." }).eq("id", assetId)
    return
  }
  const startedAt = Number(row.import_bytes_done ?? 0)

  try {
    const file = await getDriveFile(row.drive_file_id, row.drive_resource_key)
    const problem = importableProblem(file)
    if (problem) throw new DriveError(`${problem}.`)
    if (file.size == null || file.size <= 0) throw new DriveError("Drive no informa el tamaño de este archivo, así que no se puede copiar.")
    const kind = file.kind === "video" ? "video" : "image"
    const contentType = file.mimeType || (kind === "video" ? "video/mp4" : "image/jpeg")

    // ¿Hay una copia a medias que se pueda continuar?
    let uploadUrl = row.import_upload_url
    let path = row.import_target_path
    let offset = 0
    if (uploadUrl && path) {
      const o = await resumableOffset(uploadUrl).catch(() => null)
      if (o == null) uploadUrl = null
      else offset = o
    }
    if (!uploadUrl || !path) {
      path = `${row.project_id}/${crypto.randomUUID()}/${kind}.${extensionFor(file)}`
      uploadUrl = await createResumableUpload({ bucket: BUCKET, path, size: file.size, contentType })
      offset = 0
      await admin.from("creative_assets").update({
        import_upload_url: uploadUrl, import_target_path: path, import_bytes_done: 0, import_bytes_total: file.size,
      }).eq("id", assetId)
    }

    if (offset < file.size) offset = await copyFromDrive(assetId, file, uploadUrl, offset, deadline)

    // Completo: miniatura y dejar el asset como uno subido a mano.
    let thumbPath: string | null = kind === "image" ? path : null
    if (kind === "video") {
      const thumb = await downloadDriveThumbnail(file)
      if (thumb) {
        const tp = path.replace(/\/[^/]+$/, "/thumbnail.jpg")
        const { error: tErr } = await admin.storage.from(BUCKET).upload(tp, thumb, { contentType: "image/jpeg", upsert: true })
        if (!tErr) thumbPath = tp
      }
    }
    const { data: { publicUrl } } = admin.storage.from(BUCKET).getPublicUrl(path)
    await admin.from("creative_assets").update({
      file_path:          path,
      thumbnail_path:     thumbPath,
      asset_url:          publicUrl,
      file_type:          kind,
      drive_file_name:    file.name,
      import_status:      null,
      import_error:       null,
      import_started_at:  null,
      import_upload_url:  null,
      import_bytes_done:  file.size,
      import_bytes_total: file.size,
    }).eq("id", assetId)
  } catch (e) {
    const { data: now } = await admin.from("creative_assets").select("import_bytes_done").eq("id", assetId).single()
    const progressed = Number(now?.import_bytes_done ?? 0) > startedAt
    if (e instanceof OutOfSlice) {
      // Se acabó esta vuelta, no es un fallo: a la cola con su avance y sin
      // gastar intento.
      await admin.from("creative_assets").update({
        import_status: "pending", import_started_at: null, import_attempts: Math.max(0, (row.import_attempts ?? 1) - 1),
      }).eq("id", assetId)
      return
    }
    const message = e instanceof Error ? e.message : String(e)
    const transient = e instanceof DriveError || e instanceof StorageUploadError ? e.transient : true
    // Si avanzó algo antes de fallar, el intento no cuenta (videos largos
    // con un corte de red a la mitad).
    const attempts = progressed ? 0 : (row.import_attempts ?? 1)
    const retry = transient && attempts < MAX_ATTEMPTS
    console.error(`[drive-import] ${assetId} falló (intento ${attempts}${retry ? ", se reintenta" : ""}):`, message)
    await admin.from("creative_assets").update({
      import_status: retry ? "pending" : "error",
      import_error:  retry ? null : message.slice(0, 500),
      import_started_at: null,
      ...(progressed ? { import_attempts: 0 } : {}),
    }).eq("id", assetId)
  }
}

// Copia Drive → Storage por trozos de 6 MB desde `offset`. Regresa el offset
// final (= tamaño) o lanza OutOfSlice si se acabó el tiempo de esta vuelta
// (el avance queda guardado).
async function copyFromDrive(assetId: string, file: DriveFile, uploadUrl: string, offset: number, deadline: number): Promise<number> {
  const admin = db()
  const total = file.size!
  const reader = (await openDriveStream(file, offset)).getReader()
  const buf = new Uint8Array(TUS_CHUNK)
  let filled = 0
  let savedAt = offset

  const save = async () => {
    savedAt = offset
    await admin.from("creative_assets").update({ import_bytes_done: offset }).eq("id", assetId)
  }
  const flush = async () => {
    if (!filled) return
    offset = await patchChunk(uploadUrl, offset, buf.subarray(0, filled))
    filled = 0
    if (offset - savedAt >= PROGRESS_EVERY) await save()
  }

  try {
    while (true) {
      if (Date.now() > deadline) {
        await save()
        throw new OutOfSlice()
      }
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await reader.read()
      } catch (e) {
        await save()
        throw new DriveError(`La descarga desde Drive se cortó (${e instanceof Error ? e.message : String(e)}).`, 0, true)
      }
      if (chunk.done) break
      let data = chunk.value
      while (data.byteLength) {
        const n = Math.min(TUS_CHUNK - filled, data.byteLength)
        buf.set(data.subarray(0, n), filled)
        filled += n
        data = data.subarray(n)
        if (filled === TUS_CHUNK) {
          try { await flush() } catch (e) { await save(); throw e }
        }
      }
    }
    try { await flush() } catch (e) { await save(); throw e }
  } finally {
    reader.cancel().catch(() => {})
  }
  await save()
  if (offset !== total) throw new DriveError(`La copia quedó incompleta (${offset} de ${total} bytes).`, 0, true)
  return offset
}

// Despierta al trabajador (responde al instante y procesa en su propia
// función de hasta 300 s). Sin CRON_SECRET procesa aquí mismo una tanda.
export async function kickDriveImportWorker(origin: string): Promise<void> {
  const secret = process.env.CRON_SECRET
  if (secret) {
    try {
      const res = await fetch(`${origin}/api/drive-import-worker`, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(15_000),
      })
      if (res.ok) return
      console.error("[drive-import] kick respondió", res.status)
    } catch (e) {
      console.error("[drive-import] kick falló", e instanceof Error ? e.message : e)
    }
  }
  await processDriveImportQueue()
}

// Origen de la petición actual (para despertar al trabajador desde una
// server action o desde /api/mcp).
export async function requestOrigin(): Promise<string> {
  const h = await headers()
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000"
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")
  return `${proto}://${host}`
}
