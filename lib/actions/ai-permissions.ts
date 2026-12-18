"use server"

import { requireRole } from "@/lib/auth/guards"
import { createClient } from "@/lib/supabase/server"
import { revalidatePath } from "next/cache"

// Interruptor por proyecto "La IA puede editar campañas" (tabla
// project_ai_permissions, migración 145). Lo ven admin y subadmin; solo admin
// lo cambia. La regla se aplica en requireMetaWrite (lib/mcp/meta-tools.ts).

export type ProjectAiPermissions = {
  metaWrite: boolean
  updatedAt: string | null
  updatedBy: string | null
}

export async function getProjectAiPermissions(projectId: string): Promise<ProjectAiPermissions> {
  await requireRole(["admin", "subadmin"])
  const supabase = await createClient()
  const { data } = await supabase
    .from("project_ai_permissions")
    .select("meta_write, updated_at, editor:profiles!project_ai_permissions_updated_by_fkey(full_name)")
    .eq("project_id", projectId)
    .maybeSingle()
  const editor = data?.editor as { full_name?: string | null } | { full_name?: string | null }[] | null | undefined
  const name = Array.isArray(editor) ? editor[0]?.full_name : editor?.full_name
  return { metaWrite: !!data?.meta_write, updatedAt: data?.updated_at ?? null, updatedBy: name ?? null }
}

export async function setProjectMetaWrite(projectId: string, enabled: boolean): Promise<void> {
  const userId = await requireRole(["admin"])
  if (typeof projectId !== "string" || !projectId) throw new Error("Proyecto inválido")
  const supabase = await createClient()
  const { error } = await supabase
    .from("project_ai_permissions")
    .upsert({ project_id: projectId, meta_write: !!enabled, updated_at: new Date().toISOString(), updated_by: userId }, { onConflict: "project_id" })
  if (error) throw new Error(error.message)
  revalidatePath(`/projects/${projectId}`)
}
