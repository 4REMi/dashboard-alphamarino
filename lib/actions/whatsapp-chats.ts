"use server"

import { requireRole } from "@/lib/auth/guards"
import { createClient } from "@/lib/supabase/server"

export interface ProjectWhatsappChat {
  id: string
  name: string
  isGroup: boolean
  mode: "auto" | "bitacora" | "tareas"
  autoProcess: boolean
  autoCreate: boolean
  assigneeName: string | null
  pending: number         // pasos esperando aprobación
  updatedAt: string
}

// Chats de WhatsApp ligados a un proyecto por el piloto de la extensión
// (whatsapp_chats, migración 135). Solo admin/subadmin, igual que el piloto.
export async function getProjectWhatsappChats(projectId: string): Promise<ProjectWhatsappChat[]> {
  await requireRole(["admin", "subadmin"])
  const supabase = await createClient()
  const { data: chats, error } = await supabase
    .from("whatsapp_chats")
    .select("id, name, is_group, mode, auto_process, auto_create, updated_at, assignee:profiles!whatsapp_chats_default_assignee_id_fkey(full_name)")
    .eq("project_id", projectId)
    .order("name")
  if (error || !chats?.length) return []
  const { data: pending } = await supabase
    .from("whatsapp_items").select("chat_id").eq("status", "pending").in("chat_id", chats.map((c) => c.id))
  return chats.map((c) => ({
    id: c.id as string,
    name: c.name as string,
    isGroup: !!c.is_group,
    mode: c.mode as ProjectWhatsappChat["mode"],
    autoProcess: !!c.auto_process,
    autoCreate: !!c.auto_create,
    assigneeName: (c.assignee as unknown as { full_name: string } | null)?.full_name ?? null,
    pending: (pending ?? []).filter((p) => p.chat_id === c.id).length,
    updatedAt: c.updated_at as string,
  }))
}
