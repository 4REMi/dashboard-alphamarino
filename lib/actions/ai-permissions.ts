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
  level: McpAccessLevel
  reason: string
}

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
): { level: McpAccessLevel; reason: string } {
  if (p.role === "admin") return { level: "edita", reason: "Admin: siempre" }
  if (!can(p, "mcp_meta_read")) return { level: "nada", reason: "Sin permiso personal" }
  if (p.role !== "subadmin" && !isMember) return { level: "nada", reason: "No es miembro" }
  if (!projRead) return { level: "nada", reason: "El proyecto no permite leer" }
  if (!can(p, "mcp_meta_write")) return { level: "lee", reason: "Su permiso es solo ver" }
  if (!projWrite) return { level: "lee", reason: "El proyecto solo permite leer" }
  return { level: "edita", reason: "Permiso personal y del proyecto" }
}

export async function getProjectAiPermissions(projectId: string): Promise<ProjectAiPermissions> {
  await requireRole(["admin", "subadmin"])
  const db = createAdminClient()
  const [{ data: perm }, { data: members }, { data: staff }] = await Promise.all([
    db.from("project_ai_permissions").select("meta_read, meta_write, updated_at, updated_by").eq("project_id", projectId).maybeSingle(),
    db.from("project_members").select("profile_id").eq("project_id", projectId),
    db.from("profiles").select("id, full_name, role, permissions").in("role", ["admin", "subadmin"]),
  ])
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
      const a = accessFor({ role, permissions: p.permissions } as Pick<Profile, "role" | "permissions">, memberIds.has(p.id), projRead, projWrite)
      return { id: p.id, name: p.full_name ?? "Sin nombre", role, ...a }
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
