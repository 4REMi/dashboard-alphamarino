import { z } from "zod"
import { after } from "next/server"
import { revalidatePath } from "next/cache"
import type { McpServer, AuthInfo } from "@modelcontextprotocol/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { resolveProject } from "@/lib/mcp/resolve-project"
import { importProgressLabel } from "@/lib/utils/import-progress"
import { findBrief, findConcept } from "@/lib/mcp/script-tools"
import {
  driveConfigProblem, driveFileUrl, driveServiceAccountEmail, getDriveFile, importableProblem, listDriveFolder, parseDriveUrl,
  type DriveFile,
} from "@/lib/drive/client"
import {
  assertCanManageProjectAssets, enqueueDriveImport, findDriveDuplicates, getDriveImportStatuses, kickDriveImportWorker,
  requestOrigin, type DriveDuplicate,
} from "@/lib/drive/import-jobs"

// Importar creativos desde Google Drive al Creative Tracker por MCP, igual
// que «Desde Google Drive» del modal de asset y del clasificador
// («Crear desde asset existente»). Mismo permiso que subir un asset a mano: admin/subadmin
// o miembro del proyecto. La descarga corre en segundo plano
// (lib/drive/import-jobs.ts): las herramientas de importar regresan al
// instante con el asset_id en estado "importando"; estado_importacion_drive
// dice cuándo terminó. Ver docs/agent-guides/creative-tracker.md.

interface ToolCtx { http?: { authInfo?: AuthInfo } }
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const db = () => createAdminClient()
const PLATFORMS = ["Meta Ads", "Google Ads", "TikTok Ads", "LinkedIn Ads", "Pinterest Ads"] as const
const MAX_FOLDER_IMPORT = 30

function profileOf(ctx: ToolCtx): string {
  const id = ctx.http?.authInfo?.extra?.profileId
  if (typeof id !== "string") throw new Error("No se pudo identificar quién está llamando esta herramienta")
  return id
}

function requireConfigured() {
  const problem = driveConfigProblem()
  if (problem) throw new Error(problem)
}

function fmtFile(f: DriveFile, dup?: DriveDuplicate) {
  const bits = [
    f.kind === "video" ? "video" : f.kind === "image" ? "imagen" : f.kind,
    f.size != null ? `${Math.round((f.size / 1024 / 1024) * 10) / 10} MB` : null,
    f.durationMs != null ? `${Math.round(f.durationMs / 1000)} s` : null,
  ].filter(Boolean).join(", ")
  const problem = importableProblem(f)
  return `"${f.name}" (${bits})${problem ? ` · ❌ ${problem}` : ""}${dup ? ` · ⚠️ ya importado (asset_id ${dup.assetId}${dup.conceptName ? `, concepto "${dup.conceptName}"` : ", sin concepto"})` : ""}`
}

async function activeCycleId(projectId: string): Promise<string | null> {
  const { data } = await db().from("paid_media_cycles").select("id").eq("project_id", projectId).eq("is_active", true).order("start_date", { ascending: false }).limit(1).maybeSingle()
  return (data?.id as string | undefined) ?? null
}

async function scheduleWorker() {
  const origin = await requestOrigin()
  after(() => kickDriveImportWorker(origin))
}

function pickByName(files: DriveFile[], q: string): DriveFile {
  const s = q.trim().toLowerCase()
  const exact = files.filter((f) => f.name.toLowerCase() === s || f.id === q.trim())
  const hits = exact.length ? exact : files.filter((f) => f.name.toLowerCase().includes(s))
  if (!hits.length) throw new Error(`No hay un archivo "${q}" en esa carpeta.`)
  if (hits.length > 1) throw new Error(`"${q}" coincide con varios archivos: ${hits.map((f) => f.name).join(", ")}. Sé más específico.`)
  return hits[0]
}

export function registerDriveTools(server: McpServer) {
  server.registerTool(
    "drive_ver_link",
    {
      title: "Google Drive: ver link",
      description: "Solo lectura. Lee un link de Google Drive (archivo o carpeta) sin importar nada: nombre, tipo, peso y duración de cada video/imagen, si se puede importar (máx. 2 GB por video —ajustable con DRIVE_MAX_VIDEO_MB—, 20 MB por imagen) y si ya se importó antes a ese proyecto. Para carpetas lista sus videos e imágenes (no entra a subcarpetas). Úsala antes de importar_creativo_drive / importar_carpeta_drive.",
      inputSchema: z.object({
        proyecto: z.string().describe("Proyecto al que se importaría (para avisar duplicados)"),
        link: z.string().min(5).describe("Link de Drive de un archivo o carpeta"),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = profileOf(ctx)
      requireConfigured()
      const p = await resolveProject(a.proyecto)
      await assertCanManageProjectAssets(p.id, profileId)
      const link = parseDriveUrl(a.link)
      if (!link) throw new Error("Eso no parece un link de Google Drive.")
      const first = link.hint === "folder" ? null : await getDriveFile(link.id, link.resourceKey)
      if (first && first.kind !== "folder") {
        const dup = await findDriveDuplicates(p.id, [first.id])
        return text(`Archivo: ${fmtFile(first, dup.get(first.id))}\n\nPara importarlo: importar_creativo_drive con este link.`)
      }
      const l = await listDriveFolder(link.id, link.resourceKey)
      const dup = await findDriveDuplicates(p.id, l.files.map((f) => f.id))
      const lines = [
        `Carpeta "${l.folder.name}": ${l.files.length} video(s)/imagen(es)${l.skipped ? `, ${l.skipped} archivo(s) de otro tipo (se ignoran)` : ""}${l.truncated ? " (se muestran los primeros 500)" : ""}.`,
        ...l.files.map((f) => `- ${fmtFile(f, dup.get(f.id))}`),
      ]
      if (l.subfolders.length) lines.push(`Subcarpetas (no se recorren; pásame su link): ${l.subfolders.map((f) => `"${f.name}"`).join(", ")}`)
      lines.push("", "Para importar: importar_carpeta_drive (varios) o importar_creativo_drive con link de la carpeta + archivo (uno).")
      return text(lines.join("\n"))
    },
  )

  server.registerTool(
    "importar_creativo_drive",
    {
      title: "Importar creativo desde Google Drive",
      description: "Importa UN video o imagen de Google Drive como asset del Creative Tracker de un proyecto, igual que «Subir asset → Desde Google Drive»: el servidor copia el archivo al Dashboard en segundo plano (queda «importando» y luego listo; consulta con estado_importacion_drive). Nace como borrador, oculto al cliente, en el ciclo activo. Con concepto (y opcional brief) queda ligado; sin concepto queda como borrador sin concepto (sección «Sin concepto» del Creative Tracker; se mueve con asignar_concepto_assets). nueva_version_de = asset_id del que esta es una nueva versión. Si el link es de una carpeta, indica `archivo` (nombre o parte). El archivo debe estar compartido con la cuenta de servicio del Dashboard o como «cualquiera con el enlace». Dos pasos (confirmar).",
      inputSchema: z.object({
        proyecto: z.string(),
        link: z.string().min(5).describe("Link de Drive del archivo (o de su carpeta + `archivo`)"),
        archivo: z.string().optional().describe("Si el link es de carpeta: nombre (o parte) del archivo"),
        concepto: z.string().optional().describe("Nombre (o parte) del concepto. Sin concepto = borrador sin concepto"),
        brief: z.string().optional().describe("Título (o parte) o brief_id del brief del concepto del que sale el video"),
        plataforma: z.enum(PLATFORMS).optional(),
        nueva_version_de: z.string().uuid().optional().describe("asset_id de la versión anterior (de briefs_concepto o creativos_listos)"),
        confirmar: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = profileOf(ctx)
      requireConfigured()
      const p = await resolveProject(a.proyecto)
      await assertCanManageProjectAssets(p.id, profileId)

      const link = parseDriveUrl(a.link)
      if (!link) throw new Error("Eso no parece un link de Google Drive.")
      let file = link.hint === "folder" ? null : await getDriveFile(link.id, link.resourceKey)
      if (!file || file.kind === "folder") {
        const l = await listDriveFolder(link.id, link.resourceKey)
        if (!a.archivo?.trim()) {
          throw new Error(`Ese link es de la carpeta "${l.folder.name}" (${l.files.length} archivos). Indica cuál con \`archivo\`, o usa importar_carpeta_drive para varios.`)
        }
        file = pickByName(l.files, a.archivo)
      }
      const problem = importableProblem(file)
      if (problem) throw new Error(`"${file.name}": ${problem}.`)

      const concept = a.concepto?.trim() ? await findConcept(p.id, p.name, a.concepto) : null
      if (a.brief?.trim() && !concept) throw new Error("Para indicar el brief también indica el concepto.")
      const brief = concept && a.brief?.trim() ? await findBrief(concept, a.brief) : null
      if (a.nueva_version_de) {
        const { data } = await db().from("creative_assets").select("id, concept_id").eq("id", a.nueva_version_de).eq("project_id", p.id).maybeSingle()
        if (!data) throw new Error("nueva_version_de no es un asset de este proyecto.")
        if (concept && data.concept_id && data.concept_id !== concept.id) throw new Error("La versión anterior es de otro concepto.")
      }
      const cycleId = await activeCycleId(p.id)
      const dup = (await findDriveDuplicates(p.id, [file.id])).get(file.id)

      const desc = [
        `${p.name} · importar ${fmtFile(file)}`,
        `Concepto: ${concept?.name ?? "ninguno (borrador sin concepto)"}${brief ? ` · Brief: ${brief.title ?? brief.id}` : ""}`,
        `Plataforma: ${a.plataforma ?? "—"}${a.nueva_version_de ? ` · Nueva versión de asset ${a.nueva_version_de}` : ""} · Ciclo: ${cycleId ? "activo" : "sin ciclo activo"}`,
        `Queda como borrador oculto al cliente.`,
        dup ? `⚠️ Este archivo ya se importó a este proyecto (asset_id ${dup.assetId}${dup.conceptName ? `, concepto "${dup.conceptName}"` : ""}). Se crearía otro asset.` : null,
      ].filter(Boolean).join("\n")
      if (!a.confirmar) return text(`Importaría:\n${desc}\n\nNo se importó nada. Si es correcto, vuelve a llamar con confirmar: true.`)

      const assetId = await enqueueDriveImport({
        projectId: p.id, profileId, file,
        conceptId: concept?.id ?? null, briefId: brief?.id ?? null, platform: a.plataforma ?? null,
        revisesAssetId: a.nueva_version_de ?? null, cycleId,
      })
      await scheduleWorker()
      revalidatePath(`/projects/${p.id}`)
      return text(`⏳ Importando (asset_id ${assetId}).\n${desc}\n\nTarda de segundos a varios minutos según el peso (un video de 1-2 GB puede tardar 5-10 min). Revisa con estado_importacion_drive (proyecto "${p.name}").`)
    },
  )

  server.registerTool(
    "importar_carpeta_drive",
    {
      title: "Importar carpeta de Google Drive",
      description: `Importa varios videos/imágenes de una carpeta de Google Drive al Creative Tracker (máx. ${MAX_FOLDER_IMPORT} por llamada), cada uno como asset borrador oculto al cliente, en el ciclo activo. Sin \`archivos\` importa todos los que se puedan, saltando los que ya se importaron a este proyecto (salvo incluir_duplicados). Con concepto todos quedan ligados a ese concepto; sin concepto quedan como borradores sin concepto (se ven en la sección «Sin concepto» del Creative Tracker; muévelos con asignar_concepto_assets). No entra a subcarpetas. La copia corre en segundo plano: consulta con estado_importacion_drive. Dos pasos (confirmar).`,
      inputSchema: z.object({
        proyecto: z.string(),
        link: z.string().min(5).describe("Link de la carpeta de Drive"),
        archivos: z.array(z.string()).optional().describe("Nombres (o partes) de los archivos a importar. Sin esto: todos"),
        concepto: z.string().optional().describe("Concepto al que van todos. Sin concepto = borradores sin concepto"),
        plataforma: z.enum(PLATFORMS).optional(),
        incluir_duplicados: z.boolean().default(false).describe("true = importar también los que ya se importaron antes"),
        confirmar: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = profileOf(ctx)
      requireConfigured()
      const p = await resolveProject(a.proyecto)
      await assertCanManageProjectAssets(p.id, profileId)
      const link = parseDriveUrl(a.link)
      if (!link) throw new Error("Eso no parece un link de Google Drive.")
      const l = await listDriveFolder(link.id, link.resourceKey)
      const dups = await findDriveDuplicates(p.id, l.files.map((f) => f.id))

      const chosen = a.archivos?.length ? [...new Map(a.archivos.map((q) => { const f = pickByName(l.files, q); return [f.id, f] as const })).values()] : l.files
      const skipped: string[] = []
      const toImport = chosen.filter((f) => {
        const problem = importableProblem(f)
        if (problem) { skipped.push(`"${f.name}": ${problem}`); return false }
        if (dups.has(f.id) && !a.incluir_duplicados) { skipped.push(`"${f.name}": ya importado (asset_id ${dups.get(f.id)!.assetId})`); return false }
        return true
      })
      if (toImport.length > MAX_FOLDER_IMPORT) throw new Error(`Son ${toImport.length} archivos; el máximo por llamada es ${MAX_FOLDER_IMPORT}. Indica \`archivos\` para importar por partes.`)

      const concept = a.concepto?.trim() ? await findConcept(p.id, p.name, a.concepto) : null
      const cycleId = await activeCycleId(p.id)
      const desc = [
        `${p.name} · carpeta "${l.folder.name}" → ${toImport.length} archivo(s)`,
        ...toImport.map((f) => `- ${fmtFile(f)}`),
        `Concepto: ${concept?.name ?? "ninguno (borradores sin concepto)"} · Plataforma: ${a.plataforma ?? "—"} · Ciclo: ${cycleId ? "activo" : "sin ciclo activo"}`,
        skipped.length ? `Se saltan:\n${skipped.map((s) => `  · ${s}`).join("\n")}` : null,
        l.subfolders.length ? `Subcarpetas no incluidas: ${l.subfolders.map((f) => `"${f.name}"`).join(", ")}` : null,
      ].filter(Boolean).join("\n")
      if (!toImport.length) return text(`No hay nada que importar.\n${desc}`)
      if (!a.confirmar) return text(`Importaría:\n${desc}\n\nNo se importó nada. Si es correcto, vuelve a llamar con confirmar: true.`)

      const results: string[] = []
      let ok = 0
      for (const f of toImport) {
        try {
          const id = await enqueueDriveImport({ projectId: p.id, profileId, file: f, conceptId: concept?.id ?? null, platform: a.plataforma ?? null, cycleId })
          results.push(`- "${f.name}" → asset_id ${id}`)
          ok++
        } catch (e) {
          results.push(`- "${f.name}" → ❌ ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if (ok) await scheduleWorker()
      revalidatePath(`/projects/${p.id}`)
      return text(`⏳ ${ok} importación(es) en cola:\n${results.join("\n")}\n\nSe copian de dos en dos en segundo plano. Revisa con estado_importacion_drive (proyecto "${p.name}").${concept ? "" : " Sin concepto: quedan en la sección «Sin concepto» del Creative Tracker; agrúpalos con asignar_concepto_assets."}`)
    },
  )

  server.registerTool(
    "estado_importacion_drive",
    {
      title: "Estado de importaciones desde Drive",
      description: "Solo lectura. Estado de los creativos importados desde Google Drive a un proyecto: en cola, importando, listo o falló (con el motivo). Sin asset_ids muestra los que siguen en curso o fallaron, más los terminados en las últimas 24 h. Si uno falló por permisos, el archivo debe compartirse con la cuenta de servicio del Dashboard o ponerse como «cualquiera con el enlace»; se reintenta desde el Creative Tracker (botón Reintentar).",
      inputSchema: z.object({
        proyecto: z.string(),
        asset_ids: z.array(z.string().uuid()).optional(),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = profileOf(ctx)
      const p = await resolveProject(a.proyecto)
      await assertCanManageProjectAssets(p.id, profileId)
      let ids = a.asset_ids ?? []
      if (!ids.length) {
        const since = new Date(Date.now() - 24 * 3600_000).toISOString()
        const [{ data: open }, { data: recent }] = await Promise.all([
          db().from("creative_assets").select("id").eq("project_id", p.id).not("import_status", "is", null).limit(100),
          db().from("creative_assets").select("id").eq("project_id", p.id).eq("source_kind", "drive").is("import_status", null).gte("created_at", since).limit(100),
        ])
        ids = [...(open ?? []), ...(recent ?? [])].map((r) => r.id as string)
      }
      if (!ids.length) return text(`${p.name} no tiene importaciones desde Drive en curso ni recientes.`)
      const states = await getDriveImportStatuses(p.id, ids)
      const label = (s: (typeof states)[number]) =>
        s.status === "pending" ? `⏳ en cola${s.bytesDone ? ` (lleva ${importProgressLabel(s.bytesDone, s.bytesTotal)})` : ""}` : s.status === "importing" ? `⏳ importando${importProgressLabel(s.bytesDone, s.bytesTotal) ? ` ${importProgressLabel(s.bytesDone, s.bytesTotal)}` : ""}` : s.status === "error" ? `❌ falló: ${s.error ?? "sin detalle"}` : "✅ listo"
      const { data: concepts } = await db().from("creative_assets").select("id, drive_file_id, concept:creative_concepts!concept_id(name)").in("id", states.map((s) => s.id))
      const extra = new Map((concepts ?? []).map((r) => [r.id as string, { concept: (r.concept as unknown as { name: string } | null)?.name ?? null, fileId: r.drive_file_id as string | null }]))
      const lines = states.map((s) => {
        const x = extra.get(s.id)
        return `- [asset_id ${s.id}] "${s.fileName ?? "?"}" · ${x?.concept ? `concepto "${x.concept}"` : "sin concepto"} · ${label(s)}${x?.fileId ? ` · ${driveFileUrl(x.fileId)}` : ""}`
      })
      const pending = states.filter((s) => s.status === "pending" || s.status === "importing").length
      const email = driveServiceAccountEmail()
      const failedAccess = states.some((s) => s.status === "error" && /acceso/i.test(s.error ?? ""))
      return text([
        `${p.name} · importaciones desde Drive:`,
        ...lines,
        pending ? `\n${pending} siguen en curso; vuelve a consultar en un minuto.` : "",
        failedAccess && email ? `\nPara los que fallaron por acceso: comparte el archivo o la carpeta con ${email} (lector) y dale Reintentar en el Creative Tracker.` : "",
      ].filter(Boolean).join("\n"))
    },
  )

  server.registerTool(
    "asignar_concepto_assets",
    {
      title: "Asignar concepto a creativos",
      description: "Mueve creativos ya importados (asset_id) a un concepto del Creative Tracker, p. ej. los borradores sin concepto que dejó importar_carpeta_drive. Sin asset_ids lista los creativos SIN concepto del proyecto (con su asset_id y nombre de archivo) para elegir. Se mueven también sus versiones; si tenían brief de otro concepto, quedan sin brief. No vuelve a subir archivos ni cambia lo que ve el cliente. Dos pasos (confirmar).",
      inputSchema: z.object({
        proyecto: z.string(),
        asset_ids: z.array(z.string()).max(100).optional().describe("Creativos a mover. Omítelo para listar los que no tienen concepto"),
        concepto: z.string().optional().describe("Nombre (o parte) del concepto destino"),
        confirmar: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = profileOf(ctx)
      const p = await resolveProject(a.proyecto)
      await assertCanManageProjectAssets(p.id, profileId)
      if (!a.asset_ids?.length) {
        const { data } = await db().from("creative_assets").select("id, drive_file_name, file_type, format, import_status, created_at").eq("project_id", p.id).is("concept_id", null).order("created_at", { ascending: true }).limit(200)
        const rows = data ?? []
        if (!rows.length) return text(`${p.name} no tiene creativos sin concepto.`)
        return text(`${p.name} · ${rows.length} creativo(s) sin concepto:\n${rows.map((r) => `- [asset_id ${r.id}] "${r.drive_file_name ?? r.format ?? "sin nombre"}" · ${r.file_type ?? "?"}${r.import_status ? ` · ${r.import_status === "error" ? "importación falló" : "importando"}` : ""}`).join("\n")}\n\nPara moverlos: asset_ids + concepto.`)
      }
      if (!a.concepto?.trim()) throw new Error("Indica el concepto destino.")
      const concept = await findConcept(p.id, p.name, a.concepto)
      const { data: picked } = await db().from("creative_assets").select("id, project_id, brief_id, drive_file_name, format").in("id", a.asset_ids)
      const own = (picked ?? []).filter((x) => x.project_id === p.id)
      const missing = a.asset_ids.filter((id) => !own.some((x) => x.id === id))
      if (missing.length) throw new Error(`No son creativos de ${p.name}: ${missing.join(", ")}`)
      // Versiones de esos creativos (revises_asset_id) van con ellos.
      const { data: versions } = await db().from("creative_assets").select("id, project_id, brief_id, drive_file_name, format").eq("project_id", p.id).in("revises_asset_id", a.asset_ids)
      const all = [...own, ...(versions ?? []).filter((v) => !own.some((x) => x.id === v.id))]
      const desc = `${p.name} · ${all.length} creativo(s) → concepto "${concept.name}":\n${all.map((x) => `- "${x.drive_file_name ?? x.format ?? x.id}" [${x.id}]`).join("\n")}`
      if (!a.confirmar) return text(`Movería:\n${desc}\n\nNo se movió nada. Si es correcto, vuelve a llamar con confirmar: true.`)
      const briefIds = [...new Set(all.map((x) => x.brief_id).filter(Boolean))] as string[]
      const { data: briefs } = briefIds.length ? await db().from("creative_briefs").select("id, concept_id").in("id", briefIds) : { data: [] }
      const keep = new Set((briefs ?? []).filter((b) => b.concept_id === concept.id).map((b) => b.id))
      for (const x of all) {
        const { error } = await db().from("creative_assets").update({ concept_id: concept.id, brief_id: x.brief_id && keep.has(x.brief_id) ? x.brief_id : null }).eq("id", x.id).eq("project_id", p.id)
        if (error) throw new Error(`No se pudo mover ${x.id}: ${error.message}`)
      }
      revalidatePath(`/projects/${p.id}`)
      return text(`✅ Movidos al concepto "${concept.name}".\n${desc}`)
    },
  )
}
