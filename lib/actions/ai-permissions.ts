"use server"

import { requireRole } from "@/lib/auth/guards"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { can } from "@/lib/permissions"
import type { Profile } from "@/lib/types"
import { revalidatePath } from "next/cache"

// Conexión MCP de Meta por proyecto (tabla project_ai_permissions, migraciones
// 145-146) + desglose de quién puede qué. Lo ven admin y subadmin; solo admin
// lo cambia. La regla real se aplica en requireMetaAccess (lib/mcp/meta-tools.ts);
// esto la replica para mostrarla.

export type McpAccessLevel = "edita" | "lee" | "nada"

export type McpPersonAccess = {
  id: string
  name: string
  role: "admin" | "subadmin" | "employee"
  /** Lo que de verdad puede hacer hoy en este proyecto. */
  level: McpAccessLevel
  /** Lo máximo que se le puede dar aquí sin tocar su perfil ni los interruptores. */
  cap: McpAccessLevel
  /** Por qué el tope es ese (vacío si nada lo limita). */
  capReason: string
  /** Nivel elegido por admin para este proyecto; null = sin restricción extra. */
  setting: McpAccessLevel | null
}

const RANK: Record<McpAccessLevel, number> = { nada: 0, lee: 1, edita: 2 }
const minLevel = (a: McpAccessLevel, b: McpAccessLevel) => (RANK[a] <= RANK[b] ? a : b)

export type ProjectAiPermissions = {
  metaRead: boolean
  metaWrite: boolean
  updatedAt: string | null
  updatedBy: string | null
  people: McpPersonAccess[]
}

function accessFor(
  p: Pick<Profile, "role" | "permissions">,
  isMember: boolean,
  projRead: boolean,
  projWrite: boolean,
): { cap: McpAccessLevel; capReason: string } {
  if (p.role === "admin") return { cap: "edita", capReason: "" }
  if (!can(p, "mcp_meta_read")) return { cap: "nada", capReason: "Su perfil no tiene permiso de Meta por MCP" }
  if (p.role !== "subadmin" && !isMember) return { cap: "nada", capReason: "No es miembro del proyecto" }
  if (!projRead) return { cap: "nada", capReason: "\"Leer campañas\" está apagado" }
  if (!can(p, "mcp_meta_write")) return { cap: "lee", capReason: "Su perfil solo permite ver" }
  if (!projWrite) return { cap: "lee", capReason: "\"Editar campañas\" está apagado" }
  return { cap: "edita", capReason: "" }
}

export async function getProjectAiPermissions(projectId: string): Promise<ProjectAiPermissions> {
  await requireRole(["admin", "subadmin"])
  const db = createAdminClient()
  const [{ data: perm }, { data: members }, { data: staff }, { data: settings }] = await Promise.all([
    db.from("project_ai_permissions").select("meta_read, meta_write, updated_at, updated_by").eq("project_id", projectId).maybeSingle(),
    db.from("project_members").select("profile_id").eq("project_id", projectId),
    db.from("profiles").select("id, full_name, role, permissions").in("role", ["admin", "subadmin"]),
    db.from("project_mcp_meta_access").select("profile_id, level").eq("project_id", projectId),
  ])
  const settingOf = new Map((settings ?? []).map((r) => [r.profile_id as string, r.level as McpAccessLevel]))
  const memberIds = new Set((members ?? []).map((m) => m.profile_id as string))
  const { data: memberProfiles } = memberIds.size
    ? await db.from("profiles").select("id, full_name, role, permissions").in("id", [...memberIds])
    : { data: [] }

  const projRead = perm ? perm.meta_read !== false : true
  const projWrite = projRead && perm?.meta_write === true

  const byId = new Map<string, { id: string; full_name: string | null; role: string; permissions: unknown }>()
  for (const p of [...(staff ?? []), ...(memberProfiles ?? [])]) byId.set(p.id, p)
  const order = { admin: 0, subadmin: 1, employee: 2 } as const
  const people = [...byId.values()]
    .map((p) => {
      const role = (p.role === "admin" || p.role === "subadmin" ? p.role : "employee") as McpPersonAccess["role"]
      const { cap, capReason } = accessFor({ role, permissions: p.permissions } as Pick<Profile, "role" | "permissions">, memberIds.has(p.id), projRead, projWrite)
      const setting = role === "admin" ? null : settingOf.get(p.id) ?? null
      const level = setting ? minLevel(cap, setting) : cap
      return { id: p.id, name: p.full_name ?? "Sin nombre", role, level, cap, capReason, setting }
    })
    .sort((x, y) => order[x.role] - order[y.role] || x.name.localeCompare(y.name, "es"))

  const updatedBy = perm?.updated_by ? byId.get(perm.updated_by as string)?.full_name ?? null : null
  return { metaRead: projRead, metaWrite: projWrite, updatedAt: perm?.updated_at ?? null, updatedBy, people }
}

export async function setProjectMcpMeta(projectId: string, value: { read: boolean; write: boolean }): Promise<ProjectAiPermissions> {
  const userId = await requireRole(["admin"])
  if (typeof projectId !== "string" || !projectId) throw new Error("Proyecto inválido")
  const read = !!value?.read
  const write = read && !!value?.write // editar sin leer no existe
  const supabase = await createClient()
  const { error } = await supabase
    .from("project_ai_permissions")
    .upsert({ project_id: projectId, meta_read: read, meta_write: write, updated_at: new Date().toISOString(), updated_by: userId }, { onConflict: "project_id" })
  if (error) throw new Error(error.message)
  revalidatePath(`/projects/${projectId}`)
  return getProjectAiPermissions(projectId)
}

export async function setProjectMcpMetaPerson(projectId: string, profileId: string, level: McpAccessLevel): Promise<ProjectAiPermissions> {
  const userId = await requireRole(["admin"])
  if (typeof projectId !== "string" || !projectId || typeof profileId !== "string" || !profileId) throw new Error("Datos inválidos")
  if (level !== "nada" && level !== "lee" && level !== "edita") throw new Error("Nivel inválido")
  const supabase = await createClient()
  const { error } = await supabase
    .from("project_mcp_meta_access")
    .upsert({ project_id: projectId, profile_id: profileId, level, updated_at: new Date().toISOString(), updated_by: userId }, { onConflict: "project_id,profile_id" })
  if (error) throw new Error(error.message)
  revalidatePath(`/projects/${projectId}`)
  return getProjectAiPermissions(projectId)
}
