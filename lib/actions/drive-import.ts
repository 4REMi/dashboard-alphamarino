"use server"

// Importar creativos desde Google Drive al Creative Tracker (UI).
// La lógica vive en lib/drive/ (sin "use server"); aquí solo se verifica
// quién llama y se traduce para la interfaz. El MCP usa lib/drive/
// directamente (lib/mcp/drive-tools.ts) con su propio chequeo.

import { after } from "next/server"
import { revalidatePath } from "next/cache"
import { requireRole } from "@/lib/auth/guards"
import {
  driveConfigured, driveServiceAccountEmail, getDriveFile, importableProblem, listDriveFolder, parseDriveUrl,
  type DriveFile,
} from "@/lib/drive/client"
import {
  assertCanManageProjectAssets, driveQueueNeedsKick, enqueueDriveImport, findDriveDuplicates, getDriveImportStatuses,
  kickDriveImportWorker, requestOrigin, retryDriveImportRow, type DriveImportState,
} from "@/lib/drive/import-jobs"

const ANY_ROLE = ["admin", "subadmin", "employee"] as ("admin" | "subadmin" | "employee")[]

export interface DrivePreviewFile {
  id: string
  resourceKey: string | null
  name: string
  kind: "video" | "image" | "folder" | "other"
  sizeMb: number | null
  durationSec: number | null
  problem: string | null            // si no se puede importar, por qué
  duplicate: { assetId: string; conceptName: string | null } | null
}

export type DrivePreview =
  | { ok: true; kind: "file"; file: DrivePreviewFile }
  | { ok: true; kind: "folder"; name: string; files: DrivePreviewFile[]; subfolders: string[]; skipped: number; truncated: boolean }
  | { ok: false; error: string }

function toPreview(f: DriveFile, dup: Map<string, { assetId: string; conceptName: string | null }>): DrivePreviewFile {
  const d = dup.get(f.id)
  return {
    id: f.id,
    resourceKey: f.resourceKey,
    name: f.name,
    kind: f.kind,
    sizeMb: f.size != null ? Math.round((f.size / 1024 / 1024) * 10) / 10 : null,
    durationSec: f.durationMs != null ? Math.round(f.durationMs / 1000) : null,
    problem: importableProblem(f),
    duplicate: d ? { assetId: d.assetId, conceptName: d.conceptName } : null,
  }
}

// ¿Está configurada la importación? (para avisar en el modal antes de pegar nada)
export async function getDriveImportConfig(): Promise<{ configured: boolean; serviceAccountEmail: string | null }> {
  await requireRole(ANY_ROLE)
  return { configured: driveConfigured(), serviceAccountEmail: driveServiceAccountEmail() }
}

// Lee un link de Drive (archivo o carpeta) sin importar nada.
export async function previewDriveLink(projectId: string, url: string): Promise<DrivePreview> {
  const userId = await requireRole(ANY_ROLE)
  try {
    await assertCanManageProjectAssets(projectId, userId)
    const link = parseDriveUrl(url)
    if (!link) return { ok: false, error: "Eso no parece un link de Google Drive." }
    const first = link.hint === "folder" ? null : await getDriveFile(link.id, link.resourceKey)
    if (first && first.kind !== "folder") {
      const dup = await findDriveDuplicates(projectId, [first.id])
      return { ok: true, kind: "file", file: toPreview(first, dup) }
    }
    const listing = await listDriveFolder(link.id, link.resourceKey)
    const dup = await findDriveDuplicates(projectId, listing.files.map((f) => f.id))
    return {
      ok: true,
      kind: "folder",
      name: listing.folder.name,
      files: listing.files.map((f) => toPreview(f, dup)),
      subfolders: listing.subfolders.map((f) => f.name),
      skipped: listing.skipped,
      truncated: listing.truncated,
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export interface DriveImportOptions {
  conceptId?: string | null
  briefId?: string | null
  platform?: string | null
  revisesAssetId?: string | null
  cycleId?: string | null
}

async function scheduleWorker() {
  const origin = await requestOrigin()
  after(() => kickDriveImportWorker(origin))
}

// Un archivo (del modal de asset). Regresa el id del asset, que nace en
// estado "importando".
export async function importAssetFromDrive(
  projectId: string,
  file: { id: string; resourceKey: string | null },
  opts: DriveImportOptions,
): Promise<string> {
  const userId = await requireRole(ANY_ROLE)
  const meta = await getDriveFile(file.id, file.resourceKey)
  const assetId = await enqueueDriveImport({ projectId, profileId: userId, file: meta, ...opts })
  await scheduleWorker()
  revalidatePath(`/projects/${projectId}`)
  return assetId
}

// Varios archivos de una carpeta como borradores sin concepto (clasificador).
export async function importDriveFilesAsDrafts(
  projectId: string,
  cycleId: string | null,
  files: { id: string; resourceKey: string | null }[],
): Promise<{ fileId: string; assetId: string | null; error: string | null }[]> {
  const userId = await requireRole(ANY_ROLE)
  await assertCanManageProjectAssets(projectId, userId)
  if (files.length > 50) throw new Error("Máximo 50 archivos por importación.")
  const out: { fileId: string; assetId: string | null; error: string | null }[] = []
  for (const f of files) {
    try {
      const meta = await getDriveFile(f.id, f.resourceKey)
      out.push({ fileId: f.id, assetId: await enqueueDriveImport({ projectId, profileId: userId, file: meta, cycleId }), error: null })
    } catch (e) {
      out.push({ fileId: f.id, assetId: null, error: e instanceof Error ? e.message : String(e) })
    }
  }
  if (out.some((o) => o.assetId)) await scheduleWorker()
  revalidatePath(`/projects/${projectId}`)
  return out
}

// Estado de importaciones en curso (la UI pregunta cada pocos segundos).
// Si la cola se quedó sin trabajador, lo despierta.
export async function getDriveImportStatus(projectId: string, assetIds: string[]): Promise<DriveImportState[]> {
  const userId = await requireRole(ANY_ROLE)
  await assertCanManageProjectAssets(projectId, userId)
  const states = await getDriveImportStatuses(projectId, assetIds.slice(0, 100))
  if (states.some((s) => s.status === "pending" || s.status === "importing") && (await driveQueueNeedsKick())) {
    await scheduleWorker()
  }
  return states
}

export async function retryDriveImport(projectId: string, assetId: string): Promise<void> {
  const userId = await requireRole(ANY_ROLE)
  await retryDriveImportRow(projectId, assetId, userId)
  await scheduleWorker()
  revalidatePath(`/projects/${projectId}`)
}
