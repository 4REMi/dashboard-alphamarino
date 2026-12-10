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
  DriveError, downloadDriveFile, downloadDriveThumbnail, extensionFor, getDriveFile, importableProblem,
  type DriveFile,
} from "@/lib/drive/client"

const BATCH = 2
const STALE_MS = 6 * 60_000     // una importación no pasa de ~5 min (límite de Vercel)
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
}

export async function getDriveImportStatuses(projectId: string, assetIds: string[]): Promise<DriveImportState[]> {
  if (!assetIds.length) return []
  const { data } = await db()
    .from("creative_assets")
    .select("id, import_status, import_error, drive_file_name, file_type, file_path, thumbnail_path")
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

  // Importaciones que se quedaron colgadas (la función murió) → a la cola otra vez.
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

  await Promise.all(claimed.map((id) => runDriveImport(id)))

  const { count } = await admin.from("creative_assets").select("id", { count: "exact", head: true }).eq("import_status", "pending")
  return { processed: claimed.length, remaining: count ?? 0 }
}

async function runDriveImport(assetId: string): Promise<void> {
  const admin = db()
  const { data: row } = await admin
    .from("creative_assets")
    .select("id, project_id, drive_file_id, drive_resource_key, import_attempts, file_type")
    .eq("id", assetId)
    .single()
  if (!row?.drive_file_id) {
    await admin.from("creative_assets").update({ import_status: "error", import_error: "El asset no tiene archivo de Drive." }).eq("id", assetId)
    return
  }

  try {
    const file = await getDriveFile(row.drive_file_id as string, (row.drive_resource_key as string | null) ?? null)
    const problem = importableProblem(file)
    if (problem) throw new DriveError(`${problem}.`)

    const { data, contentType } = await downloadDriveFile(file)
    const kind = file.kind === "video" ? "video" : "image"
    const base = `${row.project_id}/${crypto.randomUUID()}`
    const path = `${base}/${kind}.${extensionFor(file)}`
    const { error: upErr } = await admin.storage.from(BUCKET).upload(path, data, { contentType, upsert: false })
    if (upErr) throw new DriveError(`No se pudo guardar en Storage: ${upErr.message}`, 0, true)

    let thumbPath: string | null = kind === "image" ? path : null
    if (kind === "video") {
      const thumb = await downloadDriveThumbnail(file)
      if (thumb) {
        const tp = `${base}/thumbnail.jpg`
        const { error: tErr } = await admin.storage.from(BUCKET).upload(tp, thumb, { contentType: "image/jpeg", upsert: false })
        if (!tErr) thumbPath = tp
      }
    }

    const { data: { publicUrl } } = admin.storage.from(BUCKET).getPublicUrl(path)
    await admin.from("creative_assets").update({
      file_path:         path,
      thumbnail_path:    thumbPath,
      asset_url:         publicUrl,
      file_type:         kind,
      drive_file_name:   file.name,
      import_status:     null,
      import_error:      null,
      import_started_at: null,
    }).eq("id", assetId)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const transient = e instanceof DriveError ? e.transient : true
    const attempts = (row.import_attempts as number) ?? 1
    const retry = transient && attempts < MAX_ATTEMPTS
    console.error(`[drive-import] ${assetId} falló (intento ${attempts}${retry ? ", se reintenta" : ""}):`, message)
    await admin.from("creative_assets").update({
      import_status: retry ? "pending" : "error",
      import_error:  retry ? null : message.slice(0, 500),
      import_started_at: null,
    }).eq("id", assetId)
  }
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
