// Suspender a una persona del equipo: paso intermedio y reversible antes de
// eliminarla. Guía: docs/agent-guides/equipo.md
//
// SIN "use server" a propósito: usa el cliente admin. Quien llama verifica
// antes que sea un admin (lib/actions/employees.ts, lib/mcp/team-tools.ts).
//
// La verdad es profiles.suspended_at (migración 152). Además se marca al
// usuario en Supabase Auth: el ban impide entrar y renovar la sesión, y
// app_metadata.suspended (solo editable por el servidor) viaja en
// auth.getUser(), así que el proxy y createClient() cortan las sesiones ya
// abiertas sin una consulta extra.

import type { User } from "@supabase/supabase-js"
import { createAdminClient } from "@/lib/supabase/admin"

const db = () => createAdminClient()
const BAN = "876000h" // 100 años; se quita al reactivar

export function isSuspendedUser(user: Pick<User, "app_metadata"> | null | undefined): boolean {
  return user?.app_metadata?.suspended === true
}

// La migración 152 todavía no se corre: nadie puede estar suspendido.
const missingColumn = (e: { code?: string } | null) => e?.code === "42703" || e?.code === "PGRST204"

// Para los accesos que no pasan por la sesión (MCP, extensión, bot). Si la
// consulta falla, lanza: ante la duda no se da acceso.
export async function isProfileSuspended(profileId: string): Promise<boolean> {
  const { data, error } = await db().from("profiles").select("suspended_at").eq("id", profileId).maybeSingle()
  if (missingColumn(error)) return false
  if (error) throw new Error(`No se pudo revisar la suspensión: ${error.message}`)
  return !!data?.suspended_at
}

export async function suspendedProfileIds(): Promise<Set<string>> {
  const { data, error } = await db().from("profiles").select("id").not("suspended_at", "is", null)
  if (missingColumn(error)) return new Set()
  if (error) throw new Error(`No se pudo revisar la suspensión: ${error.message}`)
  return new Set((data ?? []).map((p) => p.id as string))
}

export async function isTelegramUserSuspended(telegramId: number): Promise<boolean> {
  const { data, error } = await db().from("profiles").select("suspended_at").eq("telegram_chat_id", telegramId).maybeSingle()
  if (missingColumn(error)) return false
  if (error) throw new Error(`No se pudo revisar la suspensión: ${error.message}`)
  return !!data?.suspended_at
}

export async function suspendProfile(actorId: string, targetId: string, reason: string | null): Promise<void> {
  // Quien suspende es un admin activo, así que siempre queda al menos uno.
  if (actorId === targetId) throw new Error("No puedes suspenderte a ti mismo")
  const { data, error } = await db().from("profiles")
    .update({ suspended_at: new Date().toISOString(), suspended_reason: reason?.trim().slice(0, 500) || null, suspended_by: actorId })
    .eq("id", targetId).is("suspended_at", null).select("id")
  if (missingColumn(error)) throw new Error("Falta correr la migración 152 en Supabase")
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error("Esa persona no existe o ya está suspendida")

  const { error: authError } = await db().auth.admin.updateUserById(targetId, {
    ban_duration: BAN, app_metadata: { suspended: true },
  })
  if (authError) {
    // Sin el bloqueo de login la suspensión queda a medias: se deshace.
    const { error: undo } = await db().from("profiles")
      .update({ suspended_at: null, suspended_reason: null, suspended_by: null }).eq("id", targetId)
    throw new Error(`No se pudo bloquear el inicio de sesión: ${authError.message}. ${undo ? "La suspensión quedó a medias: reactiva a la persona y vuelve a intentar." : "No se suspendió."}`)
  }
}

export async function reactivateProfile(targetId: string): Promise<void> {
  if (!(await isProfileSuspended(targetId))) throw new Error("Esa persona no está suspendida")
  // Primero Auth: si algo falla sigue apareciendo suspendida y se puede reintentar.
  const { error: authError } = await db().auth.admin.updateUserById(targetId, {
    ban_duration: "none", app_metadata: { suspended: false },
  })
  if (authError) throw new Error(`No se pudo desbloquear el inicio de sesión: ${authError.message}`)
  const { error } = await db().from("profiles")
    .update({ suspended_at: null, suspended_reason: null, suspended_by: null }).eq("id", targetId)
  if (error) throw new Error(error.message)
}

export interface SuspensionImpact {
  openTasks: { id: string; title: string; due_date: string | null; project: { id: string; name: string } | null }[]
  salaryActive: boolean
}

// Lo que la suspensión NO resuelve sola: tareas por reasignar y salario.
export async function suspensionImpact(profileId: string): Promise<SuspensionImpact> {
  const [tasks, comp] = await Promise.all([
    db().from("tasks").select("id, title, due_date, project:projects(id, name)")
      .eq("assignee_id", profileId).neq("status", "Done").order("due_date", { nullsFirst: false }),
    db().from("compensation_profiles").select("active, base_salary").eq("profile_id", profileId).maybeSingle(),
  ])
  if (tasks.error) throw new Error(tasks.error.message)
  if (comp.error) throw new Error(comp.error.message)
  return {
    openTasks: (tasks.data ?? []) as unknown as SuspensionImpact["openTasks"],
    salaryActive: !!comp.data?.active && Number(comp.data.base_salary ?? 0) > 0,
  }
}
