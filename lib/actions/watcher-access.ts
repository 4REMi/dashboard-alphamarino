"use server"

import { revalidatePath } from "next/cache"
import { requireRole } from "@/lib/auth/guards"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { listAgentGroups } from "@/lib/inbox/agent-groups"
import type { UserPermissions } from "@/lib/permissions"

// Watcher de WhatsApp (Arturo): en qué grupos puede usarlo un subadmin
// (migración 149 + permisos `mcp_whatsapp` / `mcp_whatsapp_all_groups`).
// Solo admin lo ve y lo cambia; la regla real se aplica en requireWatcher
// (lib/mcp/watcher-tools.ts).

export type WatcherGroupOption = { id: string; name: string; projectName: string | null; allowed: boolean }
export type WatcherAccess = { all: boolean; groups: WatcherGroupOption[] }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function subadmin(profileId: string) {
  if (typeof profileId !== "string" || !UUID_RE.test(profileId)) throw new Error("Persona inválida")
  const { data } = await createAdminClient().from("profiles").select("role, permissions").eq("id", profileId).maybeSingle()
  if (!data) throw new Error("No existe esa persona")
  if (data.role !== "subadmin") throw new Error("El acceso por grupos solo aplica a subadmin")
  return (data.permissions ?? {}) as UserPermissions
}

export async function getWatcherAccess(profileId: string): Promise<WatcherAccess> {
  await requireRole(["admin"])
  const perms = await subadmin(profileId)
  const [groups, { data: rows }] = await Promise.all([
    listAgentGroups(),
    createAdminClient().from("whatsapp_chat_access").select("chat_id").eq("profile_id", profileId),
  ])
  const allowed = new Set((rows ?? []).map((r) => r.chat_id as string))
  return {
    all: perms.mcp_whatsapp_all_groups === true,
    groups: groups.map((g) => ({ id: g.id, name: g.name, projectName: g.projectName, allowed: allowed.has(g.id) })),
  }
}

export async function setWatcherAccess(profileId: string, value: { all: boolean; chatIds: string[] }): Promise<WatcherAccess> {
  const adminId = await requireRole(["admin"])
  const perms = await subadmin(profileId)
  const all = value?.all === true
  const chatIds = Array.isArray(value?.chatIds) ? value.chatIds.filter((id) => typeof id === "string" && UUID_RE.test(id)) : []
  const supabase = await createClient()

  if ((perms.mcp_whatsapp_all_groups === true) !== all) {
    const { error } = await supabase.from("profiles").update({ permissions: { ...perms, mcp_whatsapp_all_groups: all } }).eq("id", profileId)
    if (error) throw new Error(error.message)
  }

  const { data: current } = await supabase.from("whatsapp_chat_access").select("chat_id").eq("profile_id", profileId)
  const have = new Set((current ?? []).map((r) => r.chat_id as string))
  const want = new Set(chatIds)
  const remove = [...have].filter((id) => !want.has(id))
  const add = [...want].filter((id) => !have.has(id))
  if (remove.length) {
    const { error } = await supabase.from("whatsapp_chat_access").delete().eq("profile_id", profileId).in("chat_id", remove)
    if (error) throw new Error(error.message)
  }
  if (add.length) {
    const { error } = await supabase.from("whatsapp_chat_access").insert(add.map((chat_id) => ({ chat_id, profile_id: profileId, created_by: adminId })))
    if (error) throw new Error(error.message)
  }
  revalidatePath(`/employees/${profileId}`)
  return getWatcherAccess(profileId)
}
