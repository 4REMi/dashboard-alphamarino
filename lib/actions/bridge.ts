"use server"

import { revalidatePath } from "next/cache"
import { createAdminClient } from "@/lib/supabase/admin"
import { requireRole } from "@/lib/auth/guards"
import { BRIDGE_BASE_LEVELS, FULL_MAX_DAYS, FULL_MIN_VERSION, type BridgeBaseLevel, notifyBridgeAdmins, supportsFull, versionGreater } from "@/lib/bridge/core"
import { bridgeSign, releaseMessage, sha256Hex } from "@/lib/bridge/crypto"

// Acciones del apartado privado /bridge. Solo role = 'admin' (no subadmin):
// la compuerta del WP Bridge es del dueño. Guía: docs/agent-guides/wp-bridge.md

const db = () => createAdminClient()
const UUID = /^[0-9a-f-]{36}$/i
const done = () => revalidatePath("/bridge")

function checkLevel(level: unknown): BridgeBaseLevel {
  if (!BRIDGE_BASE_LEVELS.includes(level as BridgeBaseLevel)) throw new Error("Nivel inválido")
  return level as BridgeBaseLevel
}
function checkDays(days: unknown): number {
  const n = Number(days)
  if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error("Días entre 1 y 365")
  return n
}
function checkId(id: unknown): string {
  if (typeof id !== "string" || !UUID.test(id)) throw new Error("Id inválido")
  return id
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Abre la compuerta: da acceso a uno o varios empleados (o a todo el equipo).
 * `wpEmail` (opcional, solo con UNA persona): el correo del usuario de WordPress
 * con el que esa persona va a entrar, si no es el de su perfil. Así puede usar
 * un usuario que ya existe en el sitio sin crear otro.
 */
export async function openBridgeGate(input: { siteId: string; profileIds: string[] | "all"; level: BridgeBaseLevel; days: number; wpEmail?: string | null }) {
  const me = await requireRole(["admin"])
  const siteId = checkId(input.siteId)
  const level = checkLevel(input.level)
  const days = checkDays(input.days)

  // Solo personas del equipo (profiles); los admins del cliente en WordPress nunca están aquí.
  const { data: team } = await db().from("profiles").select("id, role, email").in("role", ["admin", "subadmin", "employee"])
  const teamIds = new Set((team ?? []).map((p) => p.id))
  const ids = input.profileIds === "all" ? [...teamIds] : [...new Set(input.profileIds.map(checkId))].filter((id) => teamIds.has(id))
  if (!ids.length) throw new Error("Elige al menos a una persona")

  let wpEmail: string | null = typeof input.wpEmail === "string" ? input.wpEmail.trim().toLowerCase() : ""
  if (wpEmail) {
    if (wpEmail.length > 200 || !EMAIL.test(wpEmail)) throw new Error("Correo de WordPress inválido")
    if (input.profileIds === "all" || ids.length !== 1) throw new Error("El correo de WordPress es para una sola persona")
    const owner = (team ?? []).find((p) => String(p.email ?? "").toLowerCase() === wpEmail)
    if (owner && owner.id !== ids[0]) throw new Error("Ese correo es de otra persona del equipo")
    if (owner) wpEmail = null // es su propio correo: no hace falta guardarlo
    else {
      // En un sitio, un correo de WordPress solo puede estar asignado a una persona a la vez.
      const { data: taken } = await db().from("bridge_grants").select("profile_id").eq("site_id", siteId).eq("wp_email", wpEmail)
        .is("revoked_at", null).gt("expires_at", new Date().toISOString()).neq("profile_id", ids[0]).limit(1)
      if (taken?.length) throw new Error("Ese correo de WordPress ya lo usa otra persona en este sitio. Quítale el acceso primero.")
    }
  } else wpEmail = null

  const expires = new Date(Date.now() + days * 86_400_000).toISOString()
  const now = new Date().toISOString()
  // Un acceso vigente por persona y sitio: el nuevo reemplaza al anterior.
  await db().from("bridge_grants").update({ revoked_at: now }).eq("site_id", siteId).in("profile_id", ids).is("revoked_at", null)
  const { error } = await db().from("bridge_grants").insert(ids.map((profile_id) => ({ site_id: siteId, profile_id, level, expires_at: expires, created_by: me, wp_email: wpEmail })))
  if (error) throw new Error("No se pudo abrir la compuerta")
  await db().from("bridge_sites").update({ status: "active" }).eq("id", siteId).eq("status", "pending")
  done()
  return { granted: ids.length }
}

/**
 * Control total: permiso temporal (máx. 7 días) encima de un acceso vigente.
 * Pide escribir el dominio para no dárselo al sitio equivocado.
 */
export async function grantBridgeFullControl(input: { grantId: string; days: number; confirmHost: string }) {
  const me = await requireRole(["admin"])
  const id = checkId(input.grantId)
  const days = Number(input.days)
  if (!Number.isInteger(days) || days < 1 || days > FULL_MAX_DAYS) throw new Error(`Control total dura entre 1 y ${FULL_MAX_DAYS} días`)
  const { data: grant } = await db().from("bridge_grants")
    .select("expires_at, person:profiles!bridge_grants_profile_id_fkey(full_name), site:bridge_sites(home_url, status, is_staging, allow_production, bridge_version)")
    .eq("id", id).is("revoked_at", null).gt("expires_at", new Date().toISOString()).maybeSingle()
  const site = grant?.site as unknown as { home_url: string; status: string; is_staging: boolean; allow_production: boolean; bridge_version: string | null } | null
  if (!grant || !site) throw new Error("Ese acceso ya no está vigente")
  if (String(input.confirmHost ?? "").trim().toLowerCase() !== new URL(site.home_url).host) throw new Error("El dominio que escribiste no es el de este sitio")
  if (site.status !== "active") throw new Error("El sitio está bloqueado")
  if (!site.is_staging && !site.allow_production) throw new Error("Primero permite producción en este sitio")
  if (!supportsFull(site.bridge_version)) throw new Error(`Este sitio tiene el plugin ${site.bridge_version ?? "sin versión conocida"}: necesita ${FULL_MIN_VERSION} o mayor`)

  // Nunca dura más que el acceso normal de esa persona.
  const until = new Date(Math.min(Date.now() + days * 86_400_000, Date.parse(grant.expires_at))).toISOString()
  const { data: saved, error } = await db().from("bridge_grants").update({ full_until: until }).eq("id", id).is("revoked_at", null).select("id")
  if (error || !saved?.length) throw new Error("No se pudo dar Control total")
  const { data: giver } = await db().from("profiles").select("full_name").eq("id", me).maybeSingle()
  await notifyBridgeAdmins("bridge_full_opened", {
    siteUrl: site.home_url, who: (grant.person as unknown as { full_name?: string } | null)?.full_name ?? "?", by: giver?.full_name ?? "?", until,
  })
  done()
}

/** Quita Control total; la persona conserva su nivel normal. */
export async function removeBridgeFullControl(grantId: string) {
  await requireRole(["admin"])
  const { error } = await db().from("bridge_grants").update({ full_until: null }).eq("id", checkId(grantId))
  if (error) throw new Error("No se pudo quitar")
  done()
}

/** Quita el acceso de una persona. */
export async function revokeBridgeGrant(grantId: string) {
  await requireRole(["admin"])
  await db().from("bridge_grants").update({ revoked_at: new Date().toISOString() }).eq("id", checkId(grantId)).is("revoked_at", null)
  done()
}

/** Cierra la compuerta: quita el acceso a todos en ese sitio. */
export async function closeBridgeGate(siteId: string) {
  await requireRole(["admin"])
  await db().from("bridge_grants").update({ revoked_at: new Date().toISOString() }).eq("site_id", checkId(siteId)).is("revoked_at", null)
  done()
}

/** Bloquear: el sitio no da acceso a nadie aunque haya accesos vigentes. */
export async function setBridgeSiteBlocked(siteId: string, blocked: boolean) {
  await requireRole(["admin"])
  await db().from("bridge_sites").update({ status: blocked ? "blocked" : "active" }).eq("id", checkId(siteId))
  done()
}

/** Excepción para trabajar un sitio fuera de staging. Los archivos piden, además, Control total. */
export async function setBridgeAllowProduction(siteId: string, allow: boolean) {
  await requireRole(["admin"])
  await db().from("bridge_sites").update({ allow_production: allow === true }).eq("id", checkId(siteId))
  done()
}

export async function linkBridgeSiteProject(siteId: string, projectId: string | null) {
  await requireRole(["admin"])
  await db().from("bridge_sites").update({ project_id: projectId ? checkId(projectId) : null }).eq("id", checkId(siteId))
  done()
}

export async function saveBridgeSiteNotes(siteId: string, notes: string) {
  await requireRole(["admin"])
  await db().from("bridge_sites").update({ notes: String(notes ?? "").slice(0, 1000) || null }).eq("id", checkId(siteId))
  done()
}

/** Borra el registro de un sitio (y sus accesos y bitácora). El plugin, si sigue instalado, queda sin acceso. */
export async function deleteBridgeSite(siteId: string) {
  await requireRole(["admin"])
  await db().from("bridge_sites").delete().eq("id", checkId(siteId))
  done()
}

/** Autoaprobar por empleado: al instalar ÉL el plugin, la compuerta se le abre sola. */
export async function setBridgeAutoApprove(input: { profileId: string; autoApprove: boolean; level: BridgeBaseLevel; days: number }) {
  await requireRole(["admin"])
  const { error } = await db().from("bridge_employee_settings").upsert({
    profile_id: checkId(input.profileId),
    auto_approve: input.autoApprove === true,
    auto_level: checkLevel(input.level),
    auto_days: checkDays(input.days),
    updated_at: new Date().toISOString(),
  })
  if (error) throw new Error("No se pudo guardar")
  done()
}

/** Publica una versión del plugin: la firma y la sube al bucket privado. Los sitios se actualizan solos. */
export async function publishBridgeRelease(form: FormData) {
  const me = await requireRole(["admin"])
  const version = String(form.get("version") ?? "").trim()
  const notes = String(form.get("notes") ?? "").slice(0, 2000)
  const file = form.get("zip")
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Versión inválida (ej. 2.0.1)")
  if (!(file instanceof File) || !file.name.endsWith(".zip") || file.size > 5 * 1024 * 1024) throw new Error("Sube el .zip del plugin (máx. 5 MB)")

  const { data: latest } = await db().from("bridge_releases").select("version").order("published_at", { ascending: false }).limit(1).maybeSingle()
  if (latest && !versionGreater(version, latest.version)) throw new Error(`La versión debe ser mayor que ${latest.version}`)

  const bytes = Buffer.from(await file.arrayBuffer())
  // El zip debe traer la cabecera "Version:" igual a la que se publica.
  if (!bytes.includes(Buffer.from(`Version: ${version}`))) throw new Error(`El zip no dice "Version: ${version}"`)
  const sha256 = sha256Hex(bytes)
  const path = `alphamarino-elementor-bridge-${version}.zip`
  const { error: upErr } = await db().storage.from("bridge-releases").upload(path, bytes, { contentType: "application/zip", upsert: false })
  if (upErr) throw new Error("No se pudo subir el zip")
  const { error } = await db().from("bridge_releases").insert({
    version, storage_path: path, sha256, signature: bridgeSign(releaseMessage(version, sha256)), notes: notes || null, published_by: me,
  })
  if (error) throw new Error("No se pudo registrar la versión")
  done()
  return { version, sha256 }
}

/** Retira una versión: deja de ofrecerse (los sitios ya actualizados no se tocan). */
export async function withdrawBridgeRelease(version: string) {
  await requireRole(["admin"])
  await db().from("bridge_releases").update({ withdrawn: true }).eq("version", String(version).slice(0, 20))
  done()
}

/** Bitácora central con filtros (la página la carga en servidor; esto es para "cargar más"). */
export async function listBridgeEvents(input: { siteId?: string; profileId?: string; onlyRejected?: boolean; before?: string }) {
  await requireRole(["admin"])
  let q = db().from("bridge_events")
    .select("id, site_id, created_at, kind, user_login, user_email, profile_id, method, route, target, status, is_write, summary, ip")
    .order("created_at", { ascending: false }).limit(200)
  if (input.siteId) q = q.eq("site_id", checkId(input.siteId))
  if (input.profileId) q = q.eq("profile_id", checkId(input.profileId))
  if (input.onlyRejected) q = q.gte("status", 400)
  if (input.before && !Number.isNaN(Date.parse(input.before))) q = q.lt("created_at", new Date(input.before).toISOString())
  const { data } = await q
  return data ?? []
}
