"use server"

import { WRITING_RULES } from "@/lib/ai/writing-tics"
import { resolveSavedAdMedia } from "@/lib/ad-lab/saved-ad-media"
import { normalizeScriptMap, nextScriptKey, patchSetScriptLines, patchRemoveReference, patchScriptTitle, patchApproveScripts, SCRIPT_VARIANT_SEEDS, type BriefScriptsRow } from "@/lib/briefs/scripts-core"
import { requireSessionOrTrusted, requireRole } from "@/lib/auth/guards"
import { CONCEPT_NAME_RULE } from "@/lib/ai/concept-naming"

import { getProjectContext, contextBlock } from "@/lib/project-context"
import { parseAiJson } from "@/lib/utils/ai-json"
import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import type {
  CreativeConcept, CreativeAsset, CreativeBrief, BriefContent,
  ConceptStatus, ProductionStatus, AssetVerdict, BrandBrain, AdCloneLine,
  AssetCopy,
} from "@/lib/types"
import { adaptWithClaude, aaiPost, aaiGet, writeScriptFromConcept } from "@/lib/actions/ad-clone"
import type { ScriptStructureKey } from "@/lib/constants/creatives"
import { formatCycleRange } from "@/lib/utils"

// ── helpers ──────────────────────────────────────────────────

async function touchProjectActivity(projectId: string) {
  const supabase = await createClient()
  await supabase.from("projects").update({ last_activity_at: new Date().toISOString() }).eq("id", projectId).then(() => {})
}

function revalidateProject(projectId: string) {
  touchProjectActivity(projectId).catch(() => {})
  revalidatePath(`/projects/${projectId}`)
}

async function getRole() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const { data } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  return { userId: user.id, role: data?.role ?? "employee" }
}

function isAdminOrSubadmin(role: string) {
  return role === "admin" || role === "subadmin"
}

// Assets (the finished creative — video/image) can be produced and uploaded
// by anyone assigned to the project, not just admin/subadmin — mirrors the
// RLS on creative_assets (042_creative_assets_project_member_write.sql).
// Concepts/briefs stay admin-only; this check is only for asset mutations.
async function assertCanManageAssets(projectId: string, role: string, userId: string) {
  if (isAdminOrSubadmin(role)) return
  const supabase = await createClient()
  const { data } = await supabase
    .from("project_members")
    .select("project_id")
    .eq("project_id", projectId)
    .eq("profile_id", userId)
    .maybeSingle()
  if (!data) throw new Error("Permission denied")
}

// ── CONCEPTS (Ad Lab lookup) ─────────────────────────────────

export async function getConceptsByBrandBrain(
  brandBrainId: string,
  brandLineId?: string | null,
): Promise<Pick<CreativeConcept, "id" | "name" | "angle_type" | "target_persona" | "pain_point" | "transformation" | "why_it_works" | "funnel_stage" | "status" | "brand_line_id">[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()

  const { data: project } = await supabase
    .from("projects")
    .select("id")
    .eq("brand_brain_id", brandBrainId)
    .limit(1)
    .maybeSingle()
  if (!project) return []

  let query = supabase
    .from("creative_concepts")
    .select("id, name, angle_type, target_persona, pain_point, transformation, why_it_works, funnel_stage, status, brand_line_id")
    .eq("project_id", project.id)
    .in("status", ["Active", "Evergreen"])
    .order("created_at", { ascending: false })

  if (brandLineId) {
    query = query.eq("brand_line_id", brandLineId)
  }

  const { data } = await query
  return data ?? []
}

// ── CONCEPTS ─────────────────────────────────────────────────

// Lightweight list for pickers (e.g. "guardar como asset" from Historial de
// Meta) — every non-archived concept in the project, regardless of cycle.
export async function getProjectConceptOptions(projectId: string): Promise<{ id: string; name: string | null; angle_type: string | null }[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("creative_concepts")
    .select("id, name, angle_type")
    .eq("project_id", projectId)
    .neq("status", "Archived")
    .order("created_at", { ascending: false })
  if (error) return []
  return data ?? []
}

// Ids de conceptos/assets que pertenecen a un ciclo (tablas de membresía de
// la migración 098). null = las tablas todavía no existen (código ya
// desplegado, migración aún sin correr) → el que llama cae a la lógica
// anterior por cycle_id en vez de dejar el tracker vacío.
export async function cycleMemberIds(kind: "concept" | "asset", cycleId: string): Promise<string[] | null> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = kind === "concept"
    ? await supabase.from("creative_concept_cycles").select("concept_id").eq("cycle_id", cycleId)
    : await supabase.from("creative_asset_cycles").select("asset_id").eq("cycle_id", cycleId)
  if (error) return null
  return (data ?? []).map((r) => ("concept_id" in r ? r.concept_id : r.asset_id) as string)
}

export async function getCreativeConcepts(
  projectId: string,
  cycleId?: string | null
): Promise<CreativeConcept[]> {
  const supabase = await createClient()
  const { role } = await getRole()

  let query = supabase
    .from("creative_concepts")
    .select(`
      *,
      parent:creative_concepts!parent_concept_id(id, angle_type, status, insight),
      creator:profiles!created_by(id, full_name),
      brand_line:brand_lines!brand_line_id(id, name, color)
    `)
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })

  if (cycleId) {
    const memberIds = await cycleMemberIds("concept", cycleId)
    query = memberIds
      ? query.in("id", memberIds.length ? memberIds : ["00000000-0000-0000-0000-000000000000"])
      : query.or(`cycle_id.eq.${cycleId},and(cycle_id.is.null,status.eq.Evergreen)`)
  } else {
    // No cycle specified: show only Evergreen
    query = query.is("cycle_id", null).eq("status", "Evergreen")
  }

  const { data, error } = await query
  if (error) throw error

  // Strip insight from non-admins
  return (data ?? []).map((c) => ({
    ...c,
    insight: isAdminOrSubadmin(role) ? c.insight : null,
  })) as CreativeConcept[]
}

export async function createConcept(projectId: string, formData: FormData): Promise<void> {
  const supabase = await createClient()
  const { userId, role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const cycleId = formData.get("cycle_id") as string | null

  const { error } = await supabase.from("creative_concepts").insert({
    project_id:           projectId,
    cycle_id:             cycleId || null,
    parent_concept_id:    (formData.get("parent_concept_id") as string) || null,
    name:                 (formData.get("name") as string) || null,
    organizing_principle: (formData.get("organizing_principle") as string) || null,
    product_service:      (formData.get("product_service") as string) || null,
    angle_type:           (formData.get("angle_type") as string) || null,
    target_persona:       (formData.get("target_persona") as string) ?? "",
    why_it_works:         (formData.get("why_it_works") as string) || null,
    pain_point:           (formData.get("pain_point") as string) || null,
    objection:            (formData.get("objection") as string) || null,
    transformation:       (formData.get("transformation") as string) || null,
    awareness_stage:      formData.get("awareness_stage") ? Number(formData.get("awareness_stage")) : null,
    funnel_stage:         (formData.get("funnel_stage") as string) || null,
    ref_links:            (formData.get("ref_links") as string) || null,
    insight:              (formData.get("insight") as string) || null,
    brand_line_id:        (formData.get("brand_line_id") as string) || null,
    status:               "Active",
    created_by:           userId,
  })
  if (error) throw error
  revalidateProject(projectId)
}

export async function updateConcept(
  id: string,
  projectId: string,
  formData: FormData
): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { error } = await supabase.from("creative_concepts").update({
    name:                 (formData.get("name") as string) || null,
    organizing_principle: (formData.get("organizing_principle") as string) || null,
    product_service:      (formData.get("product_service") as string) || null,
    angle_type:           (formData.get("angle_type") as string) || null,
    target_persona:       (formData.get("target_persona") as string) ?? "",
    why_it_works:         (formData.get("why_it_works") as string) || null,
    pain_point:           (formData.get("pain_point") as string) || null,
    objection:            (formData.get("objection") as string) || null,
    transformation:       (formData.get("transformation") as string) || null,
    awareness_stage:      formData.get("awareness_stage") ? Number(formData.get("awareness_stage")) : null,
    funnel_stage:         (formData.get("funnel_stage") as string) || null,
    ref_links:            (formData.get("ref_links") as string) || null,
    insight:              (formData.get("insight") as string) || null,
    brand_line_id:        (formData.get("brand_line_id") as string) || null,
    status:               (formData.get("status") as ConceptStatus) ?? "Active",
  }).eq("id", id)
  if (error) throw error
  revalidateProject(projectId)
}

export async function promoteConcept(id: string, projectId: string): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  // Evergreen es solo una etiqueta manual: ya no saca al concepto de su
  // ciclo (cycle_id = null). Que continúe a otro ciclo lo decide el repaso
  // de cierre (lib/actions/cycle-review.ts), vía creative_concept_cycles.
  const { error } = await supabase.from("creative_concepts").update({
    status: "Evergreen",
  }).eq("id", id)
  if (error) throw error
  revalidateProject(projectId)
}

export async function demoteConcept(id: string, projectId: string, cycleId?: string): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { error } = await supabase.from("creative_concepts").update({
    status: "Active",
    ...(cycleId ? { cycle_id: cycleId } : {}),
  }).eq("id", id)
  if (error) throw error
  revalidateProject(projectId)
}

export async function deleteConcept(id: string, projectId: string): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { error } = await supabase.from("creative_concepts").delete().eq("id", id)
  if (error) throw error
  revalidateProject(projectId)
}

export async function bulkDeleteConcepts(ids: string[], projectId: string): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { error } = await supabase.from("creative_concepts").delete().in("id", ids)
  if (error) throw error
  revalidateProject(projectId)
}

// ── ASSETS ───────────────────────────────────────────────────

export async function getCreativeAssets(
  projectId: string,
  cycleId?: string | null
): Promise<CreativeAsset[]> {
  const supabase = await createClient()
  const { role } = await getRole()

  let query = supabase
    .from("creative_assets")
    .select(`
      *,
      concept:creative_concepts!concept_id(id, name, angle_type, target_persona)
    `)
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })

  if (cycleId) {
    const memberIds = await cycleMemberIds("asset", cycleId)
    query = memberIds
      ? query.in("id", memberIds.length ? memberIds : ["00000000-0000-0000-0000-000000000000"])
      : query.eq("cycle_id", cycleId)
  }

  const { data, error } = await query
  if (error) throw error

  // Strip performance + verdict columns for employees
  return (data ?? []).map((a) => {
    if (isAdminOrSubadmin(role)) return a as CreativeAsset
    return {
      ...a,
      ctr: null, cpc: null, cpm: null, roas: null, cpa: null,
      spend: null, results: null, results_type: null,
      verdict: null, verdict_notes: null,
    } as CreativeAsset
  })
}

export async function createAsset(projectId: string, formData: FormData): Promise<void> {
  const supabase = await createClient()
  const { role, userId } = await getRole()
  await assertCanManageAssets(projectId, role, userId)

  const revisesAssetId = (formData.get("revises_asset_id") as string) || null
  // Carrusel: las imágenes en orden (asset_url = la primera). Solo se
  // manda la columna si aplica, para no romper sin la migración 103.
  const carouselJson = formData.get("carousel_urls_json") as string | null
  const carouselUrls = carouselJson ? (JSON.parse(carouselJson) as string[]) : null

  const { error } = await supabase.from("creative_assets").insert({
    ...(carouselUrls?.length ? { carousel_urls: carouselUrls } : {}),
    project_id:     projectId,
    cycle_id:       (formData.get("cycle_id") as string) || null,
    concept_id:     (formData.get("concept_id") as string) || null,
    brief_id:       (formData.get("brief_id") as string) || null,
    asset_url:      (formData.get("asset_url") as string) || null,
    file_path:      (formData.get("file_path") as string) || null,
    thumbnail_path: (formData.get("thumbnail_path") as string) || null,
    file_type:      (formData.get("file_type") as string) || null,
    format:         (formData.get("format") as string) || null,
    platform:       (formData.get("platform") as string) || null,
    revises_asset_id: revisesAssetId,
    // Every new asset starts hidden from the client, regardless of whatever
    // the column's default happens to be — a project manager has to
    // deliberately publish it (toggleClientVisible) before the client sees
    // it. This is the review gate between "editor uploaded" and "client can see."
    client_visible: false,
  })
  if (error) throw error

  // La versión anterior NO se oculta aquí: el cliente la sigue viendo
  // (con su comentario) mientras el equipo revisa la nueva, que nace
  // oculta. Se reemplaza en el panel del cliente hasta que se publica la
  // nueva — ver toggleClientVisible.

  revalidateProject(projectId)
}

// Enviar una imagen ya generada en otro lugar (ej. un Image Clone de Ad
// Lab) directamente a un concept de un proyecto, sin pasar por AssetModal
// — mismo camino que la rama "banco de creativos" de ese modal
// (asset_url únicamente, sin tocar Storage, ya que la imagen ya vive en
// el bucket de Ad Lab).
export async function sendGeneratedImageToProject(
  projectId: string,
  conceptId: string,
  imageUrl: string,
  platform: string,
): Promise<void> {
  const supabase = await createClient()
  // getCreativeAssets filtra por cycle_id cuando la vista del proyecto
  // está mirando un ciclo específico — sin heredar el cycle_id del propio
  // concept, el asset quedaría con cycle_id null y sería invisible ahí
  // aunque concept_id coincida.
  const { data: concept } = await supabase
    .from("creative_concepts")
    .select("cycle_id")
    .eq("id", conceptId)
    .maybeSingle()

  const fd = new FormData()
  fd.set("concept_id", conceptId)
  if (concept?.cycle_id) fd.set("cycle_id", concept.cycle_id)
  fd.set("asset_url", imageUrl)
  fd.set("file_type", "image")
  fd.set("format", "Imagen")
  if (platform) fd.set("platform", platform)
  await createAsset(projectId, fd)
}

// Carrusel generado (Clonar carrusel completo) → UN asset con todas sus
// imágenes en orden, no un asset por slide.
export async function sendGeneratedCarouselToProject(
  projectId: string,
  conceptId: string,
  imageUrls: string[],
  platform: string,
): Promise<void> {
  if (imageUrls.length === 0) throw new Error("El carrusel no tiene imágenes")
  const supabase = await createClient()
  const { data: concept } = await supabase.from("creative_concepts").select("cycle_id").eq("id", conceptId).maybeSingle()
  const fd = new FormData()
  fd.set("concept_id", conceptId)
  if (concept?.cycle_id) fd.set("cycle_id", concept.cycle_id)
  fd.set("asset_url", imageUrls[0])
  fd.set("file_type", "image")
  fd.set("format", `Carrusel · ${imageUrls.length} slides`)
  fd.set("carousel_urls_json", JSON.stringify(imageUrls))
  if (platform) fd.set("platform", platform)
  await createAsset(projectId, fd)
}

export async function updateAsset(
  id: string,
  projectId: string,
  formData: FormData
): Promise<void> {
  const supabase = await createClient()
  const { role, userId } = await getRole()
  await assertCanManageAssets(projectId, role, userId)

  const { error } = await supabase.from("creative_assets").update({
    concept_id:     (formData.get("concept_id") as string) || null,
    brief_id:       (formData.get("brief_id") as string) || null,
    asset_url:      (formData.get("asset_url") as string) || null,
    file_path:      (formData.get("file_path") as string) || null,
    thumbnail_path: (formData.get("thumbnail_path") as string) || null,
    file_type:      (formData.get("file_type") as string) || null,
    format:         (formData.get("format") as string) || null,
    platform:       (formData.get("platform") as string) || null,
  }).eq("id", id)
  if (error) throw error
  revalidateProject(projectId)
}

// Asignar/cambiar el brief de un asset ya subido — hasta ahora el
// formulario de subida nunca guardaba el brief, así que los assets
// existentes no tienen uno.
export async function setAssetBrief(assetId: string, projectId: string, briefId: string | null): Promise<void> {
  const supabase = await createClient()
  const { role, userId } = await getRole()
  await assertCanManageAssets(projectId, role, userId)
  const { error } = await supabase.from("creative_assets").update({ brief_id: briefId }).eq("id", assetId)
  if (error) throw error
  revalidateProject(projectId)
}

export async function deleteAsset(id: string, projectId: string): Promise<void> {
  const supabase = await createClient()
  const { role, userId } = await getRole()
  await assertCanManageAssets(projectId, role, userId)

  // project_id: el permiso se verificó para ESTE proyecto; no borrar de otro.
  const { error } = await supabase.from("creative_assets").delete().eq("id", id).eq("project_id", projectId)
  if (error) throw error
  revalidateProject(projectId)
}

// Borrado en bloque (sección «Sin concepto»). Solo del proyecto indicado.
export async function deleteAssets(ids: string[], projectId: string): Promise<number> {
  const supabase = await createClient()
  const { role, userId } = await getRole()
  await assertCanManageAssets(projectId, role, userId)
  if (!ids.length) return 0
  const { data, error } = await supabase.from("creative_assets").delete().in("id", ids.slice(0, 200)).eq("project_id", projectId).select("id")
  if (error) throw error
  revalidateProject(projectId)
  return data?.length ?? 0
}

export async function toggleClientVisible(
  assetId: string,
  projectId: string,
  visible: boolean
): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  // Un asset que se sigue importando desde Google Drive no tiene archivo
  // todavía: no se le puede enseñar al cliente.
  if (visible) {
    const { data: cur } = await supabase.from("creative_assets").select("import_status").eq("id", assetId).maybeSingle()
    if ((cur as { import_status?: string | null } | null)?.import_status) throw new Error("Este asset todavía se está importando desde Google Drive.")
  }

  const { data: updated, error } = await supabase.from("creative_assets").update({
    client_visible: visible,
    client_status:  visible ? "pending_review" : null,
    client_feedback: null,
  }).eq("id", assetId).select("revises_asset_id").single()
  if (error) throw error

  // Publicar una nueva versión la reemplaza en el panel del cliente: se
  // oculta la anterior, pero se conserva su estado y comentario como
  // historial.
  if (visible && updated?.revises_asset_id) {
    await supabase.from("creative_assets").update({ client_visible: false }).eq("id", updated.revises_asset_id)
  }
  revalidateProject(projectId)
}

// Aprobación interna (sin pasar por el panel del cliente): el equipo da por
// buena la pieza. No cambia la visibilidad; una pieza oculta y aprobada
// cuenta como "Aprobado por el equipo", no como borrador.
export async function setAssetInternalApproval(assetIds: string[], projectId: string, approved: boolean): Promise<void> {
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  if (!assetIds.length) return
  const supabase = await createClient()
  const { error } = await supabase.from("creative_assets")
    .update({ client_status: approved ? "approved" : null, client_feedback: null })
    .in("id", assetIds).eq("project_id", projectId)
  if (error) throw error
  revalidateProject(projectId)
}

// ── BRIEFS ──────────────────────────────────────────────────

export async function createBrief(
  projectId: string,
  conceptId: string,
  brandBrainId: string,
  attachedAdIds: string[] = [],
  attachedBoardIds: string[] = [],
  brandLineId?: string,
  title?: string,
  noTranscribeAdIds: string[] = [],
): Promise<CreativeBrief> {
  const supabase = await createClient()
  const { userId, role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { data, error } = await supabase.from("creative_briefs").insert({
    project_id: projectId,
    concept_id: conceptId,
    brand_brain_id: brandBrainId,
    brand_line_id: brandLineId || null,
    attached_ad_ids: attachedAdIds,
    // Only meaningful for ids that are actually video refs, but harmless to
    // store extra — generateBriefContent already filters to video ads first.
    no_transcribe_ad_ids: noTranscribeAdIds,
    attached_board_ids: attachedBoardIds,
    title: title?.trim() || null,
    created_by: userId,
  }).select("*").single()
  if (error) throw error
  revalidateProject(projectId)
  return data as CreativeBrief
}

export async function updateBriefTitle(briefId: string, projectId: string, title: string): Promise<void> {
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  const supabase = await createClient()
  const { data: brief, error } = await supabase
    .from("creative_briefs")
    .update({ title: title.trim() || null, updated_at: new Date().toISOString() })
    .eq("id", briefId)
    .select("share_token")
    .single()
  if (error) throw error
  revalidateProject(projectId)
  if (brief?.share_token) revalidatePath(`/share/brief/${brief.share_token}`)
}

// Names one script inside a brief's adapted_script (e.g. "Ana testimonial",
// "Bajada de precio") — briefs can hold several tropicalizations of the
// same concept, and they all read as the same generic "Guión #N" without
// this, everywhere the brief's scripts are listed.
export async function updateScriptTitle(briefId: string, projectId: string, scriptKey: string, title: string): Promise<void> {
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  const supabase = await createClient()

  const { data: existing, error: fetchError } = await supabase
    .from("creative_briefs")
    .select("script_titles")
    .eq("id", briefId)
    .single()
  if (fetchError) throw fetchError

  const { data: brief, error } = await supabase
    .from("creative_briefs")
    .update(patchScriptTitle({ adapted_script: null, script_titles: existing?.script_titles as Record<string, string> | null }, scriptKey, title))
    .eq("id", briefId)
    .select("share_token")
    .single()
  if (error) throw error
  revalidateProject(projectId)
  if (brief?.share_token) revalidatePath(`/share/brief/${brief.share_token}`)
}

// Removes one video/script reference from an already-created brief (e.g. 4
// videos were attached but only 1 is actually going to production, or one
// was picked by mistake). A reference is identified by a single key shared
// across every per-reference column — a real ad id for an attached video, or
// a synthetic key ("manual"/"gen_N") for a script written from scratch — so
// this strips that key from all of them together to avoid leaving orphaned
// entries that would still render as a phantom reference on the share page.
export async function deleteBriefReference(briefId: string, projectId: string, referenceKey: string): Promise<void> {
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  const supabase = await createClient()

  const { data: existing, error: fetchError } = await supabase
    .from("creative_briefs")
    .select("attached_ad_ids, adapted_script, script_reviews, script_titles, no_transcribe_ad_ids")
    .eq("id", briefId)
    .single()
  if (fetchError) throw fetchError

  const { data: brief, error } = await supabase
    .from("creative_briefs")
    .update(patchRemoveReference(existing as BriefScriptsRow, referenceKey))
    .eq("id", briefId)
    .select("share_token")
    .single()
  if (error) throw error
  revalidateProject(projectId)
  if (brief?.share_token) revalidatePath(`/share/brief/${brief.share_token}`)
}

// Marks every script in the brief as client-approved without a real client
// review — for projects that never get a client share link at all (so
// nothing would otherwise leave "pending_review"), letting the team still
// use the approval status as an internal control signal instead of it
// sitting stale forever. Only touches scripts that actually exist in
// adapted_script; doesn't invent entries for keys with no script.
export async function autoApproveBriefScripts(briefId: string, projectId: string, onlyKeys?: string[]): Promise<void> {
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  const supabase = await createClient()

  const { data: existing, error: fetchError } = await supabase
    .from("creative_briefs")
    .select("adapted_script, script_reviews")
    .eq("id", briefId)
    .single()
  if (fetchError) throw fetchError

  const { data: brief, error } = await supabase
    .from("creative_briefs")
    .update(patchApproveScripts(existing as BriefScriptsRow, onlyKeys))
    .eq("id", briefId)
    .select("share_token")
    .single()
  if (error) throw error
  revalidateProject(projectId)
  if (brief?.share_token) revalidatePath(`/share/brief/${brief.share_token}`)
}

export async function updateBriefNotes(briefId: string, projectId: string, notes: string): Promise<void> {
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  const supabase = await createClient()
  const { data: brief, error } = await supabase
    .from("creative_briefs")
    .update({ important_notes: notes.trim() || null, updated_at: new Date().toISOString() })
    .eq("id", briefId)
    .select("share_token")
    .single()
  if (error) throw error
  revalidateProject(projectId)
  if (brief?.share_token) revalidatePath(`/share/brief/${brief.share_token}`)
}

// Quick Create, step 1 — writes N script variants from scratch using only the
// concept's own strategy fields (no reference ad, no transcription, no
// brief_content). Pure generation: nothing is persisted here. The structure
// is always chosen explicitly by the user, never inferred from angle_type.
export async function generateScriptDrafts(
  conceptId: string,
  brandBrainId: string,
  structureKey: ScriptStructureKey,
  variantCount = 3,
): Promise<AdCloneLine[][]> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { data: concept } = await supabase
    .from("creative_concepts")
    .select("name, angle_type, target_persona, pain_point, why_it_works, objection, transformation, funnel_stage, brand_line_id")
    .eq("id", conceptId)
    .single()
  if (!concept) throw new Error("Concept not found")

  const { data: brain } = await supabase
    .from("brand_brains")
    .select("name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas")
    .eq("id", brandBrainId)
    .single()
  if (!brain) throw new Error("Brand Brain not found")

  const lineData = concept.brand_line_id
    ? (await supabase.from("brand_lines").select("name, description, usps, pain_points, keywords").eq("id", concept.brand_line_id).single()).data
    : null

  const variantSeeds = SCRIPT_VARIANT_SEEDS

  const results = await Promise.allSettled(
    Array.from({ length: Math.min(variantCount, variantSeeds.length) }, (_, i) =>
      writeScriptFromConcept(concept as any, brain as any, structureKey, lineData, variantSeeds[i])
    )
  )

  const drafts: AdCloneLine[][] = []
  results.forEach((r, i) => {
    if (r.status === "fulfilled") drafts.push(r.value)
    else console.error(`Quick Create variant ${i + 1} failed:`, r.reason)
  })

  if (drafts.length === 0) throw new Error("No se pudo generar ningún guión")
  return drafts
}

// Quick Create, step 2 — only called once the user reviews the drafts and
// decides which ones to keep. Creates the brief and persists the kept drafts.
export async function saveScriptDrafts(
  projectId: string,
  conceptId: string,
  brandBrainId: string,
  drafts: AdCloneLine[][],
): Promise<CreativeBrief> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  if (drafts.length === 0) throw new Error("No hay guiones para guardar")

  const { data: concept } = await supabase
    .from("creative_concepts")
    .select("brand_line_id")
    .eq("id", conceptId)
    .single()

  const brief = await createBrief(projectId, conceptId, brandBrainId, [], [], concept?.brand_line_id ?? undefined)

  const scripts: Record<string, unknown> = {}
  drafts.forEach((lines, i) => { scripts[`gen_${i + 1}`] = lines })

  await supabase.from("creative_briefs").update({
    adapted_script: scripts,
    updated_at: new Date().toISOString(),
  }).eq("id", brief.id)

  revalidateProject(projectId)
  const { data: fresh } = await supabase.from("creative_briefs").select("*, brand_brain:brand_brains!brand_brain_id(id, name, industry)").eq("id", brief.id).single()
  return fresh as CreativeBrief
}

// Manual script entry — no AI involved. The admin pastes/writes the full
// script as a single free-text block, stored as one AdCloneLine so it slots
// into the same adapted_script shape (and the same share-page / editable
// script UI) as AI-generated scripts.
export async function saveManualScript(
  projectId: string,
  conceptId: string,
  brandBrainId: string,
  scriptText: string,
): Promise<CreativeBrief> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  const text = scriptText.trim()
  if (!text) throw new Error("El guión no puede estar vacío")

  const { data: concept } = await supabase
    .from("creative_concepts")
    .select("brand_line_id")
    .eq("id", conceptId)
    .single()

  const brief = await createBrief(projectId, conceptId, brandBrainId, [], [], concept?.brand_line_id ?? undefined)

  const line: AdCloneLine = { speaker: null, original: "", adapted: text }
  await supabase.from("creative_briefs").update({
    adapted_script: { manual: [line] },
    updated_at: new Date().toISOString(),
  }).eq("id", brief.id)

  revalidateProject(projectId)
  const { data: fresh } = await supabase.from("creative_briefs").select("*, brand_brain:brand_brains!brand_brain_id(id, name, industry)").eq("id", brief.id).single()
  return fresh as CreativeBrief
}

// Appends one more manual script to a brief that already exists, instead of
// creating a new brief — lets an admin build up several script options
// (manual and/or AI) under a single share link over time.
export async function addManualScriptToBrief(
  briefId: string,
  projectId: string,
  scriptText: string,
): Promise<CreativeBrief> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  const text = scriptText.trim()
  if (!text) throw new Error("El guión no puede estar vacío")

  const { data: existing } = await supabase.from("creative_briefs").select("adapted_script").eq("id", briefId).single()
  if (!existing) throw new Error("Brief not found")
  const scripts = normalizeScriptMap(existing.adapted_script)
  const key = nextScriptKey(scripts, "manual")

  const line: AdCloneLine = { speaker: null, original: "", adapted: text }
  scripts[key] = [line]

  await supabase.from("creative_briefs").update({
    adapted_script: scripts,
    updated_at: new Date().toISOString(),
  }).eq("id", briefId)

  revalidateProject(projectId)
  const { data: fresh } = await supabase.from("creative_briefs").select("*, brand_brain:brand_brains!brand_brain_id(id, name, industry)").eq("id", briefId).single()
  return fresh as CreativeBrief
}

// Same idea as addManualScriptToBrief, but for one or more AI-generated
// drafts (Quick Create's kept variants) appended to an existing brief.
export async function addScriptDraftsToBrief(
  briefId: string,
  projectId: string,
  drafts: AdCloneLine[][],
): Promise<CreativeBrief> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  if (drafts.length === 0) throw new Error("No hay guiones para guardar")

  const { data: existing } = await supabase.from("creative_briefs").select("adapted_script").eq("id", briefId).single()
  if (!existing) throw new Error("Brief not found")
  const scripts = normalizeScriptMap(existing.adapted_script)

  drafts.forEach((lines) => { scripts[nextScriptKey(scripts, "gen")] = lines })

  await supabase.from("creative_briefs").update({
    adapted_script: scripts,
    updated_at: new Date().toISOString(),
  }).eq("id", briefId)

  revalidateProject(projectId)
  const { data: fresh } = await supabase.from("creative_briefs").select("*, brand_brain:brand_brains!brand_brain_id(id, name, industry)").eq("id", briefId).single()
  return fresh as CreativeBrief
}

// Next.js redacts the message of any error thrown out of a Server Action in
// production builds — the client only ever sees a generic
// "An error occurred in the Server Components render" + digest, no matter
// what the thrown Error says. So this never throws: every failure path is
// caught here and returned as { error } data instead, which reaches the
// client verbatim. The real error is still console.error'd for the platform's
// server logs (matched by the digest, if you ever need to cross-reference).
export async function generateBriefContent(briefId: string): Promise<BriefContent | { error: string }> {
  const supabase = await createClient()
  try {
    const { role } = await getRole()
    if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

    const { data: brief } = await supabase
      .from("creative_briefs")
      .select("*, concept:creative_concepts!concept_id(*)")
      .eq("id", briefId)
      .single()
    if (!brief) throw new Error("Brief not found")
    const lineId: string | null = brief.brand_line_id ?? (brief.concept as { brand_line_id?: string | null } | null)?.brand_line_id ?? null

    const { data: brain } = await supabase
      .from("brand_brains")
      .select("name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas, description")
      .eq("id", brief.brand_brain_id)
      .single()
    if (!brain) throw new Error("Brand Brain not found")

    let brandLineBlock = ""
    if (lineId) {
      const { data: line } = await supabase
        .from("brand_lines")
        .select("name, description, usps, pain_points, keywords")
        .eq("id", lineId)
        .single()
      if (line) {
        brandLineBlock = `\nLÍNEA DE PRODUCTO/SERVICIO — ${line.name}:
- Descripción: ${line.description ?? "—"}
- USPs específicos: ${(line.usps ?? []).join(", ") || "—"}
- Dolores específicos: ${(line.pain_points ?? []).join(", ") || "—"}
- Keywords: ${(line.keywords ?? []).join(", ") || "—"}
El brief debe enfocarse en este producto/servicio específico.`
      }
    }

    let referenceSummary = ""
    if (brief.attached_ad_ids?.length > 0) {
      const { data: ads } = await supabase
        .from("saved_ads")
        .select("page_name, body, format, hook")
        .in("id", brief.attached_ad_ids)
      if (ads?.length) {
        referenceSummary += "\nReferencias de ads guardados:\n" + ads.map((a, i) =>
          `${i + 1}. ${a.page_name ?? "Ad"}: ${a.body?.slice(0, 200) ?? "sin copy"}${a.format ? ` [${a.format}]` : ""}`
        ).join("\n")
      }
    }

    const c = brief.concept as Record<string, unknown>

    const Anthropic = (await import("@anthropic-ai/sdk")).default
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

    const usps = (brain.usps ?? []).join(", ") || "—"
    const benefits = (brain.key_benefits ?? []).join(", ") || "—"
    const pains = (brain.pain_points ?? []).join(", ") || "—"
    const ctas = (brain.ctas ?? []).join(", ") || "—"
    // Contexto fijo del proyecto (bitácora): acuerdos y restricciones vigentes.
    const projCtx = brief.project_id ? await getProjectContext(brief.project_id, { recentDays: 21, maxRecent: 5 }).catch(() => null) : null
    const projectBlock = projCtx ? contextBlock(projCtx) : ""

    const message = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 4096, // 2048 cortaba el JSON con Línea de producto + referencias
      system: `Eres un director creativo senior especializado en performance marketing. Tu trabajo es crear briefs creativos enriquecidos que un editor de video, diseñador gráfico o creator pueda usar directamente para producir un asset publicitario.

Responde ÚNICAMENTE con un JSON válido con estos campos exactos. Sin markdown ni texto extra:
{
  "summary": "Resumen del brief en 2-3 oraciones",
  "strategy_rationale": "Por qué esta combinación de concepto + marca funciona",
  "key_messages": ["3-5 mensajes clave que el asset debe comunicar"],
  "tone_direction": "Dirección de tono y voz específica para esta pieza",
  "visual_direction": "Dirección visual: estilo, colores, mood, referencias",
  "reference_insights": "Qué tomar de las referencias adjuntas (si las hay)",
  "do_list": ["3-5 cosas que SÍ hacer"],
  "dont_list": ["3-5 cosas que NO hacer"],
  "suggested_formats": ["Formatos de ad recomendados para este concepto"]
}`,
      messages: [{
        role: "user",
        content: `Genera un brief creativo enriquecido combinando este concepto con el Brand Brain.

CONCEPTO CREATIVO:
- Nombre: ${c.name ?? "—"}
- Ángulo: ${c.angle_type ?? "—"} (${c.organizing_principle ?? "—"})
- Persona objetivo: ${c.target_persona ?? "—"}
- Producto/Servicio: ${c.product_service ?? "—"}
- Pain Point: ${c.pain_point ?? "—"}
- Por qué funciona: ${c.why_it_works ?? "—"}
- Objeción a superar: ${c.objection ?? "—"}
- Transformación: ${c.transformation ?? "—"}
- Funnel Stage: ${c.funnel_stage ?? "—"}
- Awareness Stage: ${c.awareness_stage ?? "—"}/5

BRAND BRAIN:
- Marca: ${brain.name}
- Industria: ${brain.industry ?? "—"}
- Idioma: ${brain.language ?? "español"}
- Tono de voz: ${brain.tone_of_voice ?? "—"}
- USPs: ${usps}
- Beneficios clave: ${benefits}
- Dolores del cliente: ${pains}
- Audiencia objetivo: ${brain.target_audience ?? "—"}
- CTAs: ${ctas}
- Descripción: ${brain.description ?? "—"}
${brandLineBlock}${referenceSummary}${projectBlock ? `\n\n${projectBlock}\nRespeta las restricciones y acuerdos de este contexto.` : ""}

El brief debe ser accionable: un editor o diseñador que lo lea debe poder empezar a producir sin preguntar nada.`,
      }],
    })

    // Si el texto del brief falla, igual se tropicalizan los videos (antes
    // un fallo aquí cortaba todo) y se avisa al final.
    let parsed: BriefContent | null = null
    let briefError: string | null = null
    let adaptedCount = 0
    try {
      parsed = parseAiJson<BriefContent>(message, "generateBriefContent")
      await supabase.from("creative_briefs").update({
        brief_content: parsed,
        updated_at: new Date().toISOString(),
      }).eq("id", briefId)
    } catch (e) {
      briefError = e instanceof Error ? e.message : String(e)
    }

    // Tropicalize video scripts for each video reference. Videos are processed
    // IN PARALLEL (not sequentially) — with several references, sequential
    // transcription could push total runtime past the serverless function's
    // execution limit, silently killing the whole request mid-loop before the
    // final adapted_script write ever ran. Each video also gets its own polling
    // budget instead of an unbounded do/while, so one slow/stuck AssemblyAI job
    // can't stall — or starve — the rest.
    if (brief.attached_ad_ids?.length > 0) {
      try {
        const { data: ads } = await supabase
          .from("saved_ads")
          .select("id, video_url, cached_video_url, image_url, cached_image_url, format, ad_snapshot")
          .in("id", brief.attached_ad_ids)
        const skipIds = new Set<string>(brief.no_transcribe_ad_ids ?? [])
        // La URL del video sale de las columnas o, si vienen vacías, del
        // snapshot del anuncio (lib/ad-lab/saved-ad-media.ts): antes esos
        // anuncios no se transcribían aunque Boards sí los reproduce.
        const videoAds = (ads ?? [])
          .map((a: any) => ({ id: a.id as string, ...resolveSavedAdMedia(a) }))
          .filter((a) => a.isVideo && !skipIds.has(a.id))

        if (videoAds.length > 0) {
          const lineData = lineId
            ? (await supabase.from("brand_lines").select("name, description, usps, pain_points, keywords").eq("id", lineId).single()).data
            : null

          const POLL_INTERVAL_MS = 3000
          const MAX_POLL_ATTEMPTS = 40 // ~120s ceiling per video

          async function transcribeAndAdapt(videoAd: { id: string; videoUrl: string | null }) {
            const videoUrl = videoAd.videoUrl
            if (!videoUrl) return null

            try {
              const transcript = await aaiPost("/transcript", {
                audio_url: videoUrl,
                language_detection: true,
              })

              let result: { status: string; text?: string } = { status: "queued" }
              let attempts = 0
              while (result.status !== "completed" && result.status !== "error") {
                if (attempts >= MAX_POLL_ATTEMPTS) {
                  console.error(`Brief tropicalization timed out for ad ${videoAd.id} after ${MAX_POLL_ATTEMPTS * POLL_INTERVAL_MS / 1000}s (last status: ${result.status})`)
                  return null
                }
                await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
                result = await aaiGet(`/transcript/${transcript.id}`)
                attempts++
              }

              if (result.status === "error") {
                console.error(`Brief tropicalization: AssemblyAI returned an error for ad ${videoAd.id}`)
                return null
              }

              if (result.text?.trim()) {
                const lines = await adaptWithClaude(result.text, brain as any, lineData, c as any)
                return { id: videoAd.id, lines }
              }
              return null
            } catch (e) {
              console.error(`Brief tropicalization failed for ad ${videoAd.id}:`, e)
              return null
            }
          }

          const results = await Promise.allSettled(videoAds.map(transcribeAndAdapt))
          const scripts: Record<string, any[]> = {}
          for (const r of results) {
            if (r.status === "fulfilled" && r.value) scripts[r.value.id] = r.value.lines
          }

          adaptedCount = Object.keys(scripts).length
          if (Object.keys(scripts).length > 0) {
            await supabase.from("creative_briefs").update({
              adapted_script: scripts,
              updated_at: new Date().toISOString(),
            }).eq("id", briefId)
          }
        }
      } catch (e) {
        console.error("Brief tropicalization failed:", e)
      }
    }

    revalidateProject(brief.project_id)
    if (!parsed) return { error: adaptedCount ? `${briefError} Los guiones de ${adaptedCount} video${adaptedCount === 1 ? "" : "s"} sí se tropicalizaron.` : briefError! }
    return parsed
  } catch (e) {
    console.error("generateBriefContent failed:", e)
    const error = e instanceof Error ? e.message : "Error desconocido generando el contenido del brief"
    return { error }
  }
}

export async function getBrief(briefId: string): Promise<CreativeBrief | null> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data } = await supabase
    .from("creative_briefs")
    .select("*, brand_brain:brand_brains!brand_brain_id(id, name, industry)")
    .eq("id", briefId)
    .single()
  return (data as CreativeBrief) ?? null
}

export async function getBriefsForConcept(conceptId: string): Promise<CreativeBrief[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("creative_briefs")
    .select("*, brand_brain:brand_brains!brand_brain_id(id, name, industry)")
    .eq("concept_id", conceptId)
    .order("created_at", { ascending: false })
  if (error) throw error
  return (data ?? []) as CreativeBrief[]
}

export async function getBriefsForProject(projectId: string): Promise<CreativeBrief[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("creative_briefs")
    .select("*, concept:creative_concepts!concept_id(id, name, angle_type, target_persona), brand_brain:brand_brains!brand_brain_id(id, name, industry), brand_line:brand_lines!brand_line_id(id, name, color)")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
  if (error) throw error
  return (data ?? []) as CreativeBrief[]
}

// Client-portal-safe: only the fields a client is allowed to see (no brief_content,
// no attached_ad_ids/references — those stay editor-only in getBriefByToken).
export async function getClientScriptsForProject(
  projectId: string,
): Promise<Pick<CreativeBrief, "id" | "concept_id" | "adapted_script" | "script_reviews">[]> {
  await requireSessionOrTrusted()
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from("creative_briefs")
    .select("id, concept_id, adapted_script, script_reviews")
    .eq("project_id", projectId)
    .not("adapted_script", "is", null)
    .order("created_at", { ascending: true })
  if (error) throw error
  return (data ?? []) as any
}

export type BriefBrandLine = { id: string; name: string; color: string | null; description: string | null; usps: string[]; pain_points: string[]; keywords: string[] }

export async function getBriefByToken(token: string): Promise<(CreativeBrief & { attached_ads?: any[]; line?: BriefBrandLine | null }) | null> {
  const supabase = createAdminClient()
  const { data } = await supabase
    .from("creative_briefs")
    .select(`
      *,
      concept:creative_concepts!concept_id(id, name, angle_type, organizing_principle, target_persona, pain_point, why_it_works, objection, transformation, funnel_stage, awareness_stage, product_service, brand_line_id),
      brand_brain:brand_brains!brand_brain_id(id, name, industry, language, logo_url, logo_square_url, logo_horizontal_url, description, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas)
    `)
    .eq("share_token", token)
    .single()
  if (!data) return null

  const brief = data as CreativeBrief & { attached_ads?: any[]; line?: BriefBrandLine | null }

  // Línea de marca: la del brief y, si no la tiene (briefs viejos o creados
  // cuando el concepto aún no tenía línea), la de su concepto.
  const lineId = brief.brand_line_id ?? (brief.concept as { brand_line_id?: string | null } | null)?.brand_line_id ?? null
  if (lineId) {
    const { data: line } = await supabase
      .from("brand_lines")
      .select("id, name, color, description, usps, pain_points, keywords")
      .eq("id", lineId)
      .maybeSingle()
    brief.line = (line as BriefBrandLine | null) ?? null
  }

  if (brief.attached_ad_ids && brief.attached_ad_ids.length > 0) {
    const { data: ads } = await supabase
      .from("saved_ads")
      .select("id, page_name, cached_image_url, image_url, cached_video_url, video_url, format, body, ad_snapshot")
      .in("id", brief.attached_ad_ids)
    // Se resuelve aquí (columnas → snapshot) y el snapshot NO viaja a la
    // página pública: solo lo que se pinta.
    brief.attached_ads = (ads ?? []).map(({ ad_snapshot, ...rest }) => {
      const { videoUrl, thumbUrl, isVideo } = resolveSavedAdMedia({ ...rest, ad_snapshot })
      return { ...rest, video_url: rest.video_url || videoUrl, image_url: rest.image_url || thumbUrl, format: isVideo ? "video" : rest.format }
    })
  }

  return brief
}

export async function deleteBrief(id: string, projectId: string): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { error } = await supabase.from("creative_briefs").delete().eq("id", id)
  if (error) throw error
  revalidateProject(projectId)
}

export async function updateBriefScript(
  briefId: string,
  adId: string,
  lines: AdCloneLine[]
): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { data: brief } = await supabase
    .from("creative_briefs")
    .select("adapted_script, script_reviews, project_id, share_token")
    .eq("id", briefId)
    .single()
  if (!brief) throw new Error("Brief not found")

  // Editar las líneas invalida la revisión anterior: el cliente vuelve a
  // revisar (patchSetScriptLines, lib/briefs/scripts-core.ts).
  const { error } = await supabase
    .from("creative_briefs")
    .update(patchSetScriptLines(brief as BriefScriptsRow, adId, lines))
    .eq("id", briefId)
  if (error) throw error

  if (brief.project_id) revalidateProject(brief.project_id as string)
  revalidatePath(`/share/brief/${brief.share_token}`)
  if (brief.project_id) revalidatePath(`/share/concepts/${brief.project_id}`)
}

// ── AI GENERATION ────────────────────────────────────────────

export interface AIDraftConcept {
  organizing_principle: string
  angle_type: string
  name: string
  target_persona: string
  product_service: string
  pain_point: string
  why_it_works: string
  objection: string
  transformation: string
  awareness_stage: number
  funnel_stage: string
}

export async function generateCreativeConcepts(
  projectId: string,
  cycleId: string,
  brandBrainId?: string,
  brandLineId?: string,
): Promise<AIDraftConcept[]> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  // Fetch context: Brand Brain (preferred) + Brand Line + paid_media_context (fallback) + previous concepts + cycle
  const [brainRes, lineRes, contextRes, conceptsRes, cycleRes] = await Promise.all([
    brandBrainId
      ? supabase.from("brand_brains").select("name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas, description").eq("id", brandBrainId).single()
      : Promise.resolve({ data: null }),
    brandLineId
      ? supabase.from("brand_lines").select("name, description, usps, pain_points, keywords").eq("id", brandLineId).single()
      : Promise.resolve({ data: null }),
    supabase.from("paid_media_context").select("*").eq("project_id", projectId).maybeSingle(),
    supabase.from("creative_concepts")
      .select("angle_type, target_persona, pain_point, status, insight, awareness_stage")
      .eq("project_id", projectId)
      .order("created_at", { ascending: false })
      .limit(20),
    supabase.from("paid_media_cycles").select("*").eq("id", cycleId).single(),
  ])

  const brain    = brainRes.data as Record<string, any> | null
  const line     = lineRes.data as Record<string, any> | null
  const ctx      = contextRes.data
  const prevConcepts = conceptsRes.data ?? []
  const cycle    = cycleRes.data

  const systemPrompt = `Eres un estratega de publicidad digital especializado en Creative Strategy para performance marketing. Tu trabajo es generar hipótesis de conceptos creativos para anuncios basados en el contexto de la cuenta y el historial estratégico del cliente.

Debes devolver ÚNICAMENTE un array JSON válido con exactamente 5 objetos. Sin texto antes ni después. Sin markdown. Solo el JSON.

Cada objeto debe tener exactamente estos campos:
- organizing_principle: "Pain-First" o "Desire-First"
- angle_type: uno de los 10 ángulos disponibles
- name: ${CONCEPT_NAME_RULE}
- target_persona: descripción concisa del buyer persona objetivo
- product_service: el producto o servicio que se promueve en este concepto
- pain_point: el dolor o problema concreto que activa este anuncio
- why_it_works: por qué este ángulo resuena emocionalmente con esta persona
- objection: la objeción principal que el ad debe superar
- transformation: el cambio o resultado que el ad promete
- awareness_stage: número del 1 al 5
- funnel_stage: "TOF", "MOF" o "BOF"

Ángulos disponibles (usar EXACTAMENTE estos nombres): Desired Outcome, Objection, Feature / Benefit, Use Case, Consequence, Misconception, Education, Acceptance, Failed Solutions, Identity`

  const brandBlock = brain ? `BRAND BRAIN — ${brain.name}:
- Industria: ${brain.industry ?? "—"}
- Idioma: ${brain.language ?? "español"}
- Tono de voz: ${brain.tone_of_voice ?? "—"}
- USPs: ${(brain.usps ?? []).join(", ") || "—"}
- Beneficios clave: ${(brain.key_benefits ?? []).join(", ") || "—"}
- Dolores del cliente: ${(brain.pain_points ?? []).join(", ") || "—"}
- Audiencia objetivo: ${brain.target_audience ?? "—"}
- CTAs: ${(brain.ctas ?? []).join(", ") || "—"}
- Descripción: ${brain.description ?? "—"}` : null

  const contextBlock = ctx ? `Contexto de cuenta (Paid Media):
- Plataformas: ${ctx.platforms?.join(", ") ?? "No especificadas"}
- Objetivo principal: ${ctx.main_objective ?? "No especificado"}
- Presupuesto mensual de pauta: ${ctx.monthly_ad_budget ? `$${ctx.monthly_ad_budget}` : "No especificado"}
- ROAS objetivo: ${ctx.target_roas ?? "—"}
- CPA objetivo: ${ctx.target_cpa ?? "—"}
- CPL objetivo: ${ctx.target_cpl ?? "—"}
- Leads objetivo/mes: ${ctx.target_leads_per_month ?? "—"}
- Notas de cuenta: ${ctx.account_notes ?? "No especificadas"}` : null

  const lineBlock = line ? `\nLÍNEA DE PRODUCTO/SERVICIO — ${line.name}:
- Descripción: ${line.description ?? "—"}
- USPs específicos: ${(line.usps ?? []).join(", ") || "—"}
- Dolores específicos: ${(line.pain_points ?? []).join(", ") || "—"}
- Keywords: ${(line.keywords ?? []).join(", ") || "—"}

IMPORTANTE: Todos los conceptos deben enfocarse específicamente en "${line.name}". Los pain points, USPs y transformaciones deben ser relevantes para este producto/servicio en particular, no para la marca en general.` : ""

  const userPrompt = `${brandBlock ?? contextBlock ?? "Sin contexto de marca disponible."}
${brandBlock && contextBlock ? `\n${contextBlock}` : ""}${lineBlock}

Ciclo actual: ${cycle?.start_date && cycle?.end_date ? formatCycleRange(cycle.start_date, cycle.end_date) : "Activo"}

Historial de conceptos previos (${prevConcepts.length} conceptos):
${prevConcepts.length === 0 ? "Sin historial — cliente nuevo." : prevConcepts.map((c, i) =>
  `${i + 1}. Ángulo: ${c.angle_type ?? "—"} | Persona: ${c.target_persona} | Pain Point: ${c.pain_point} | Status: ${c.status}${c.insight ? ` | Insight: ${c.insight}` : ""}`
).join("\n")}

Genera 5 conceptos creativos nuevos. ${brandBlock ? "Usa el Brand Brain como fuente principal de contexto sobre la marca, su audiencia, sus dolores y su tono." : ""} Evita repetir combinaciones de ángulo+persona+dolor que ya existen en el historial. Si hay conceptos con status "Archived" y un insight negativo, aprende de ellos para no repetir el mismo error. Si hay conceptos "Winner" o "Evergreen", úsalos como referencia de qué tipo de mensaje resuena con este cliente.`

  const Anthropic = (await import("@anthropic-ai/sdk")).default
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

  const message = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 2048,
    messages: [{ role: "user", content: userPrompt }],
    system: systemPrompt,
  })

  const text = message.content[0].type === "text" ? message.content[0].text : ""

  try {
    const parsed = JSON.parse(text)
    if (!Array.isArray(parsed)) throw new Error("Not an array")
    return parsed as AIDraftConcept[]
  } catch {
    // Try to extract JSON array from text if it has extra content
    const match = text.match(/\[[\s\S]*\]/)
    if (match) return JSON.parse(match[0]) as AIDraftConcept[]
    throw new Error("AI returned invalid JSON")
  }
}

// ── Asset copy bank ──────────────────────────────────────────
//
// A per-asset bank of hook/copy/cta variants generated from the asset's
// concept strategy (not from the asset's image/video content — that was
// considered and dropped as unnecessary cost when the concept's strategic
// fields already fully determine the copy). Refining a variant (shorter/
// longer/richer) adds a new bank entry rather than overwriting, so the
// bank accumulates options to compare and reuse.

async function generateCopyText(prompt: string): Promise<{ hook: string; copy: string; cta: string }> {
  const Anthropic = (await import("@anthropic-ai/sdk")).default
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

  const message = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 1024,
    messages: [{ role: "user", content: prompt }],
    system: `Eres un copywriter de performance marketing experto en Meta Ads, TikTok Ads y Google Ads.
Responde ÚNICAMENTE con un JSON válido: {"hook": "...", "copy": "...", "cta": "..."}. Sin markdown, sin texto adicional.

${WRITING_RULES}`,
  })

  const parsed = parseAiJson<{ hook?: string; copy?: string; cta?: string }>(message, "generateCopyText")
  return { hook: parsed.hook ?? "", copy: parsed.copy ?? "", cta: parsed.cta ?? "" }
}

export async function getAssetCopies(assetId: string): Promise<AssetCopy[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("asset_copies")
    .select("*")
    .eq("asset_id", assetId)
    .order("created_at", { ascending: false })
  if (error) throw error
  return (data ?? []) as AssetCopy[]
}

// First generation for an asset — pulls the asset's own concept/format/
// platform, no extra input needed from the caller.
export async function generateCopyForAsset(assetId: string): Promise<AssetCopy> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { data: asset, error: assetError } = await supabase
    .from("creative_assets")
    .select("id, project_id, concept_id, format, platform")
    .eq("id", assetId)
    .single()
  if (assetError) throw assetError
  if (!asset.concept_id) throw new Error("Este asset no está ligado a ningún concepto")

  const { data: concept, error: conceptError } = await supabase
    .from("creative_concepts")
    .select("angle_type, organizing_principle, target_persona, pain_point, why_it_works, objection, transformation, awareness_stage, product_service")
    .eq("id", asset.concept_id)
    .single()
  if (conceptError) throw conceptError

  const prompt = `Escribe hook, copy y CTA para este asset publicitario, en español.

Ángulo estratégico: ${concept.angle_type ?? "—"} (${concept.organizing_principle ?? "—"})
Persona objetivo: ${concept.target_persona ?? "—"}
${concept.product_service ? `Producto / Servicio: ${concept.product_service}` : ""}
Pain Point: ${concept.pain_point ?? "—"}
${concept.why_it_works ? `Por qué funciona: ${concept.why_it_works}` : ""}
${concept.objection ? `Objeción a superar: ${concept.objection}` : ""}
${concept.transformation ? `Transformación prometida: ${concept.transformation}` : ""}
Awareness stage: ${concept.awareness_stage ?? "—"}/5
Plataforma: ${asset.platform ?? "No especificada"}
Formato: ${asset.format ?? "No especificado"}

hook: máx 15 palabras, gancho de alto impacto. copy: cuerpo del ad, 2-4 frases. cta: máx 6 palabras.
El copy debe sentirse auténtico y específico para la persona descrita — no genérico.`

  const generated = await generateCopyText(prompt)

  const { data: inserted, error: insertError } = await supabase
    .from("asset_copies")
    .insert({ asset_id: assetId, ...generated, source: "generated" })
    .select("*")
    .single()
  if (insertError) throw insertError
  revalidatePath(`/projects/${asset.project_id}`)
  return inserted as AssetCopy
}

const REFINEMENT_INSTRUCTIONS: Record<"shorter" | "longer" | "richer", string> = {
  shorter: "Reescribe esta versión de forma MÁS CORTA — reduce el copy a la mitad manteniendo el mensaje central, hook y cta también más concisos.",
  longer:  "Reescribe esta versión de forma MÁS LARGA — expande el copy con más detalle, contexto o prueba social, sin perder el ángulo original.",
  richer:  "Reescribe esta versión MÁS ENRIQUECIDA — con lenguaje más vívido, sensorial y persuasivo, manteniendo el mismo mensaje y CTA.",
}

export async function refineAssetCopy(
  copyId: string,
  refinement: "shorter" | "longer" | "richer",
): Promise<AssetCopy> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const { data: parent, error: parentError } = await supabase
    .from("asset_copies")
    .select("asset_id, hook, copy, cta")
    .eq("id", copyId)
    .single()
  if (parentError) throw parentError

  const { data: asset, error: assetError } = await supabase
    .from("creative_assets")
    .select("project_id")
    .eq("id", parent.asset_id)
    .single()
  if (assetError) throw assetError

  const prompt = `${REFINEMENT_INSTRUCTIONS[refinement]}

VERSIÓN ACTUAL:
hook: ${parent.hook ?? "—"}
copy: ${parent.copy ?? "—"}
cta: ${parent.cta ?? "—"}`

  const generated = await generateCopyText(prompt)

  const { data: inserted, error: insertError } = await supabase
    .from("asset_copies")
    .insert({ asset_id: parent.asset_id, ...generated, source: refinement, parent_copy_id: copyId })
    .select("*")
    .single()
  if (insertError) throw insertError
  revalidatePath(`/projects/${asset.project_id}`)
  return inserted as AssetCopy
}

export async function deleteAssetCopy(copyId: string, projectId: string): Promise<void> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  const { error } = await supabase.from("asset_copies").delete().eq("id", copyId)
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// Bulk insert confirmed AI draft concepts. cycleId is nullable — concepts
// reverse-engineered from Historial de Meta creatives aren't tied to any
// paid media cycle (they can come from a campaign that ran long before this
// project even started tracking cycles).
export async function confirmAIDrafts(
  projectId: string,
  cycleId: string | null,
  drafts: AIDraftConcept[],
  brandLineId?: string,
): Promise<void> {
  const supabase = await createClient()
  const { userId, role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const rows = drafts.map((d) => ({
    project_id:           projectId,
    cycle_id:             cycleId,
    organizing_principle: d.organizing_principle,
    angle_type:           d.angle_type,
    name:                 d.name || null,
    target_persona:       d.target_persona,
    product_service:      d.product_service || null,
    pain_point:           d.pain_point,
    why_it_works:         d.why_it_works || null,
    objection:            d.objection || null,
    transformation:       d.transformation || null,
    awareness_stage:      d.awareness_stage,
    funnel_stage:         d.funnel_stage || null,
    brand_line_id:        brandLineId || null,
    status:               "Active",
    created_by:           userId,
  }))

  const { error } = await supabase.from("creative_concepts").insert(rows)
  if (error) throw error
  revalidateProject(projectId)
}

// ── Historial de Meta — generar conceptos a partir de creativos reales ──
// A diferencia de generateCreativeConcepts (que parte de la estrategia de
// marca), esto parte de lo que la IA "ve" en un anuncio real ya importado
// (imagen/video + su transcripción si es video) — reconstruye el concepto
// hacia atrás. Devuelve un borrador por creativo, mismo shape AIDraftConcept
// para poder reusar exactamente la misma pantalla de revisión/confirmación.
const ANGULOS_DISPONIBLES = "Desired Outcome, Objection, Feature / Benefit, Use Case, Consequence, Misconception, Education, Acceptance, Failed Solutions, Identity"

async function transcribeVideo(videoUrl: string): Promise<string | null> {
  try {
    const transcript = await aaiPost("/transcript", { audio_url: videoUrl, language_detection: true })
    let result: { status: string; text?: string } = { status: "queued" }
    let attempts = 0
    const POLL_INTERVAL_MS = 3000
    const MAX_ATTEMPTS = 40 // ~120s
    while (result.status !== "completed" && result.status !== "error") {
      if (attempts >= MAX_ATTEMPTS) return null
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      result = await aaiGet(`/transcript/${transcript.id}`)
      attempts++
    }
    return result.status === "completed" ? (result.text ?? null) : null
  } catch {
    return null
  }
}

async function draftConceptFromCreative(creative: {
  image_url: string | null; thumbnail_url: string | null; video_url: string | null
  body: string | null; title: string | null; campaign_name: string | null
}): Promise<AIDraftConcept | null> {
  const visionImageUrl = creative.image_url ?? creative.thumbnail_url
  if (!visionImageUrl) return null

  const transcript = creative.video_url ? await transcribeVideo(creative.video_url) : null

  const Anthropic = (await import("@anthropic-ai/sdk")).default
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

  const systemPrompt = `Eres un estratega de publicidad digital experto en ingeniería inversa de creativos — dado un anuncio real, reconstruyes el concepto/estrategia detrás de él.

Responde ÚNICAMENTE con un JSON válido con exactamente estos campos (sin markdown, sin texto extra):
- organizing_principle: "Pain-First" o "Desire-First"
- angle_type: uno de: ${ANGULOS_DISPONIBLES}
- name: ${CONCEPT_NAME_RULE}
- target_persona: a quién le habla este anuncio, inferido de lo que ves/lees
- product_service: qué producto o servicio promueve
- pain_point: qué dolor o problema activa
- why_it_works: por qué este ángulo resuena con esa persona
- objection: qué objeción intenta superar
- transformation: qué transformación promete
- awareness_stage: número del 1 al 5
- funnel_stage: "TOF", "MOF" o "BOF"`

  const userText = `Analiza este anuncio real y reconstruye el concepto creativo detrás de él.
${creative.campaign_name ? `Campaña: ${creative.campaign_name}` : ""}
${creative.title ? `Título: ${creative.title}` : ""}
${creative.body ? `Copy: ${creative.body}` : ""}
${transcript ? `Transcripción del video:\n"""${transcript}"""` : ""}

Basa el concepto en lo que realmente ves en la imagen${transcript ? " y escuchas en la transcripción" : ""} — no inventes nada que no esté ahí.`

  const message = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 1024,
    system: systemPrompt,
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "url", url: visionImageUrl } },
        { type: "text", text: userText },
      ],
    }],
  })

  const text = message.content[0].type === "text" ? message.content[0].text : ""
  try {
    return JSON.parse(text) as AIDraftConcept
  } catch {
    const match = text.match(/\{[\s\S]*\}/)
    return match ? (JSON.parse(match[0]) as AIDraftConcept) : null
  }
}

export async function generateConceptsFromMetaCreatives(creativeIds: string[]): Promise<AIDraftConcept[]> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")
  if (creativeIds.length === 0) return []

  const { data: creatives, error } = await supabase
    .from("meta_campaign_creatives")
    .select("image_url, thumbnail_url, video_url, body, title, campaign_name")
    .in("id", creativeIds)
  if (error) throw error

  const results = await Promise.allSettled((creatives ?? []).map(draftConceptFromCreative))
  const drafts: AIDraftConcept[] = []
  results.forEach((r, i) => {
    if (r.status === "fulfilled" && r.value) drafts.push(r.value)
    else console.error(`generateConceptsFromMetaCreatives: creative ${i} failed`, r.status === "rejected" ? r.reason : "no result")
  })
  if (drafts.length === 0) throw new Error("No se pudo generar ningún concepto a partir de los creativos seleccionados")
  return drafts
}

// ── AI AUTOFILL ─────────────────────────────────────────────

export async function autofillConcept(
  idea: string,
  brandBrainId?: string,
  brandLineId?: string,
): Promise<Record<string, string>> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) throw new Error("Permission denied")

  const [brainRes, lineRes] = await Promise.all([
    brandBrainId
      ? supabase.from("brand_brains").select("name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, description").eq("id", brandBrainId).single()
      : Promise.resolve({ data: null }),
    brandLineId
      ? supabase.from("brand_lines").select("name, description, usps, pain_points, keywords").eq("id", brandLineId).single()
      : Promise.resolve({ data: null }),
  ])

  const brain = brainRes.data as Record<string, any> | null
  const line = lineRes.data as Record<string, any> | null

  const systemPrompt = `Eres un estratega de publicidad digital. A partir de una idea escrita en lenguaje natural, rellena los campos de un concepto creativo para performance marketing.

Devuelve ÚNICAMENTE un objeto JSON válido con estos campos (todos strings):
- name: ${CONCEPT_NAME_RULE}
- organizing_principle: "Pain-First" o "Desire-First"
- target_persona: descripción del buyer persona
- angle_type: EXACTAMENTE uno de: Desired Outcome, Objection, Feature / Benefit, Use Case, Consequence, Misconception, Education, Acceptance, Failed Solutions, Identity
- awareness_stage: número del 1 al 5 (como string)
- funnel_stage: "TOF", "MOF" o "BOF"
- pain_point: el dolor concreto
- objection: la objeción principal
- why_it_works: por qué resuena
- transformation: el cambio prometido

Sin markdown, sin texto extra. Solo el JSON.`

  let context = ""
  if (brain) {
    context += `MARCA: ${brain.name}
- Industria: ${brain.industry ?? "—"}
- Tono: ${brain.tone_of_voice ?? "—"}
- USPs: ${(brain.usps ?? []).join(", ") || "—"}
- Dolores: ${(brain.pain_points ?? []).join(", ") || "—"}
- Audiencia: ${brain.target_audience ?? "—"}
- Descripción: ${brain.description ?? "—"}\n`
  }
  if (line) {
    context += `LÍNEA DE PRODUCTO/SERVICIO: ${line.name}
- Descripción: ${line.description ?? "—"}
- USPs: ${(line.usps ?? []).join(", ") || "—"}
- Dolores: ${(line.pain_points ?? []).join(", ") || "—"}
- Keywords: ${(line.keywords ?? []).join(", ") || "—"}\n`
  }

  const userPrompt = `${context ? context + "\n" : ""}IDEA DEL USUARIO: "${idea}"

Genera el concepto creativo basado en esta idea.`

  const Anthropic = (await import("@anthropic-ai/sdk")).default
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

  const message = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 1024,
    messages: [{ role: "user", content: userPrompt }],
    system: systemPrompt,
  })

  const text = message.content[0].type === "text" ? message.content[0].text : ""

  try {
    const parsed = JSON.parse(text)
    return parsed as Record<string, string>
  } catch {
    const match = text.match(/\{[\s\S]*\}/)
    if (match) return JSON.parse(match[0]) as Record<string, string>
    throw new Error("AI returned invalid JSON")
  }
}

// Genera (transcribe + tropicaliza) el guion de UN video de referencia de un
// brief ya creado — para los que se marcaron "sin transcribir" o fallaron.
export async function generateReferenceScript(briefId: string, adId: string): Promise<{ error?: string }> {
  const supabase = await createClient()
  const { role } = await getRole()
  if (!isAdminOrSubadmin(role)) return { error: "Sin permiso" }
  const { data: brief } = await supabase.from("creative_briefs")
    .select("*, concept:creative_concepts!concept_id(*)").eq("id", briefId).single()
  if (!brief) return { error: "Brief no encontrado" }
  const { data: brain } = await supabase.from("brand_brains")
    .select("name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas, description")
    .eq("id", brief.brand_brain_id).single()
  if (!brain) return { error: "Brand Brain no encontrado" }
  const lineId: string | null = brief.brand_line_id ?? (brief.concept as { brand_line_id?: string | null } | null)?.brand_line_id ?? null
  const lineData = lineId
    ? (await supabase.from("brand_lines").select("name, description, usps, pain_points, keywords").eq("id", lineId).single()).data
    : null
  const { data: ad } = await supabase.from("saved_ads").select("id, video_url, cached_video_url, ad_snapshot").eq("id", adId).single()
  const videoUrl = ad ? resolveSavedAdMedia(ad).videoUrl : null
  if (!videoUrl) return { error: "El video no tiene URL disponible" }

  try {
    const t = await aaiPost("/transcript", { audio_url: videoUrl, language_detection: true })
    let result: { status: string; text?: string } = { status: "queued" }
    for (let n = 0; result.status !== "completed" && result.status !== "error"; n++) {
      if (n >= 60) return { error: "La transcripción tardó demasiado; intenta de nuevo." }
      await new Promise((r) => setTimeout(r, 3000))
      result = await aaiGet(`/transcript/${t.id}`)
    }
    if (result.status === "error" || !result.text?.trim()) return { error: "No se pudo transcribir el video (¿no tiene voz?)." }
    const lines = await adaptWithClaude(result.text, brain as any, lineData, brief.concept as any)

    // Releer para no pisar guiones generados en paralelo.
    const { data: fresh } = await supabase.from("creative_briefs").select("adapted_script, no_transcribe_ad_ids").eq("id", briefId).single()
    const { error } = await supabase.from("creative_briefs").update({
      adapted_script: { ...((fresh?.adapted_script as Record<string, unknown>) ?? {}), [adId]: lines },
      no_transcribe_ad_ids: ((fresh?.no_transcribe_ad_ids as string[] | null) ?? []).filter((id) => id !== adId),
      updated_at: new Date().toISOString(),
    }).eq("id", briefId)
    if (error) return { error: error.message }
    revalidateProject(brief.project_id)
    return {}
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

// Mover un creativo (con todas sus versiones) a otro concepto sin volver a
// subir el archivo. El brief se conserva solo si pertenece al concepto
// destino; si no, queda sin brief.
export async function moveAssetsToConcept(assetIds: string[], projectId: string, conceptId: string): Promise<void> {
  const supabase = await createClient()
  const { role, userId } = await getRole()
  await assertCanManageAssets(projectId, role, userId)
  const { data: concept } = await supabase.from("creative_concepts").select("id, project_id").eq("id", conceptId).single()
  if (!concept || concept.project_id !== projectId) throw new Error("Concepto no válido para este proyecto")
  const { data: assets } = await supabase.from("creative_assets").select("id, brief_id, project_id").in("id", assetIds)
  const briefIds = [...new Set((assets ?? []).map((a) => a.brief_id).filter(Boolean))] as string[]
  const { data: briefs } = briefIds.length ? await supabase.from("creative_briefs").select("id, concept_id").in("id", briefIds) : { data: [] }
  const keep = new Set((briefs ?? []).filter((b) => b.concept_id === conceptId).map((b) => b.id))
  for (const a of assets ?? []) {
    if (a.project_id !== projectId) continue
    const { error } = await supabase.from("creative_assets")
      .update({ concept_id: conceptId, brief_id: a.brief_id && keep.has(a.brief_id) ? a.brief_id : null }).eq("id", a.id)
    if (error) throw error
  }
  revalidateProject(projectId)
}

// ── Creativos nuevos del ciclo ───────────────────────────────────────────────
// Un creativo cuenta como nuevo en el ciclo donde nació su versión original
// (creative_assets.cycle_id). A veces se produce a fin de mes y se sube al
// inicio del siguiente: esto mueve su ciclo de origen a mano y lo registra
// también en ese ciclo (sin quitarlo de los ciclos donde ya aparece).
export async function setAssetOriginCycle(assetId: string, projectId: string, cycleId: string): Promise<{ error?: string }> {
  await requireRole(["admin", "subadmin"])
  const supabase = await createClient()
  const { data: cycle } = await supabase.from("paid_media_cycles").select("id").eq("id", cycleId).eq("project_id", projectId).maybeSingle()
  if (!cycle) return { error: "Ese ciclo no es de este proyecto." }
  const { error } = await supabase.from("creative_assets").update({ cycle_id: cycleId }).eq("id", assetId).eq("project_id", projectId)
  if (error) return { error: "No se pudo mover el creativo de ciclo." }
  await supabase.from("creative_asset_cycles")
    .upsert({ asset_id: assetId, cycle_id: cycleId, project_id: projectId }, { onConflict: "asset_id,cycle_id", ignoreDuplicates: true })
    .then(() => {}, () => {})
  revalidateProject(projectId)
  return {}
}

// Meta de creativos nuevos por ciclo del proyecto (migración 132). null = sin meta.
export async function setNewCreativesGoal(projectId: string, goal: number | null): Promise<{ error?: string }> {
  await requireRole(["admin", "subadmin"])
  const value = goal === null || !Number.isFinite(goal) ? null : Math.max(0, Math.round(goal))
  const supabase = await createClient()
  const { error } = await supabase.from("projects").update({ new_creatives_goal: value }).eq("id", projectId)
  if (error) return { error: error.message.includes("new_creatives_goal") ? "Falta correr la migración 132 en Supabase." : "No se pudo guardar la meta." }
  revalidateProject(projectId)
  return {}
}
