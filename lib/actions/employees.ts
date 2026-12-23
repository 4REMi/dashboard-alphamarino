"use server"

import { requireSessionOrTrusted, requireRole } from "@/lib/auth/guards"
import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isProfileSuspended, reactivateProfile, suspendProfile } from "@/lib/suspension"
import type { Role } from "@/lib/types"
import type { UserPermissions } from "@/lib/permissions"

export async function updateUserPermissions(userId: string, permissions: UserPermissions) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { error } = await supabase
    .from("profiles")
    .update({ permissions })
    .eq("id", userId)
  if (error) throw error
  revalidatePath(`/employees/${userId}`)
}

// Shared by every Telegram-notification action below: the profile's own
// owner can always manage their own link/preferences; anyone else needs
// to be an admin.
async function requireSelfOrAdmin(profileId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("No autenticado")

  if (user.id !== profileId) {
    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
    if (profile?.role !== "admin") throw new Error("Permission denied")
  }
}

const LINK_CODE_TTL_MINUTES = 15

// Generates a short-lived code the user pastes into a Telegram message to
// the bot — see lib/notifications/README.md for the full linking flow.
export async function generateTelegramLinkCode(profileId: string): Promise<string> {
  await requireSelfOrAdmin(profileId)

  const code = Array.from({ length: 6 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("")
  const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MINUTES * 60_000).toISOString()

  const admin = createAdminClient()
  const { error } = await admin
    .from("profiles")
    .update({ telegram_link_code: code, telegram_link_code_expires_at: expiresAt })
    .eq("id", profileId)
  if (error) throw error

  return code
}

// Breaks the link — either the person themselves (lost their phone, wants
// to relink from a new one) or an admin (offboarding, forcing a reset).
// Keeps telegram_linked_at as history of the last time it was linked;
// records telegram_unlinked_at as when this happened.
export async function unlinkTelegram(profileId: string) {
  await requireSelfOrAdmin(profileId)

  const admin = createAdminClient()
  const { error } = await admin
    .from("profiles")
    .update({
      telegram_chat_id: null,
      telegram_link_code: null,
      telegram_link_code_expires_at: null,
      telegram_unlinked_at: new Date().toISOString(),
    })
    .eq("id", profileId)
  if (error) throw error

  revalidatePath(`/employees/${profileId}`)
  revalidatePath("/settings")
}

export async function updateNotificationPreferences(profileId: string, preferences: Record<string, boolean>) {
  await requireSelfOrAdmin(profileId)

  const admin = createAdminClient()
  const { error } = await admin
    .from("profiles")
    .update({ notification_preferences: preferences })
    .eq("id", profileId)
  if (error) throw error

  revalidatePath(`/employees/${profileId}`)
  revalidatePath("/settings")
}

export async function getEmployees() {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("profiles")
    .select("*, position_obj:positions(id, name)")
    .order("full_name")
  if (error) {
    // positions table may not exist yet — fall back to base select
    const { data: fallback, error: e2 } = await supabase.from("profiles").select("*").order("full_name")
    if (e2) throw e2
    return fallback
  }
  return data
}

export async function getEmployee(id: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase.from("profiles").select("*").eq("id", id).single()
  if (error) throw error
  return { profile: data }
}

export async function createEmployee(formData: FormData) {
  await requireRole(["admin"])
  const supabase = await createClient()

  const email = formData.get("email") as string
  const fullName = formData.get("full_name") as string
  const position = (formData.get("position") as string) || null
  const positionIdRaw = formData.get("position_id") as string
  const phone = (formData.get("phone") as string) || null
  const role = (formData.get("role") as Role) ?? "employee"

  // Use Service Role admin client to invite — anon key doesn't have auth.admin privileges
  const adminClient = createAdminClient()
  const { data: invited, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
    data: { full_name: fullName, role },
    redirectTo: `${(process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/$/, '')}/auth/callback`,
  })

  if (inviteError) throw inviteError

  // Upsert profile (use regular client so RLS applies normally)
  if (invited?.user?.id) {
    const { error: profileError } = await supabase.from("profiles").upsert({
      id: invited.user.id,
      full_name: fullName,
      email,
      role,
      position,
      position_id: positionIdRaw && positionIdRaw !== "none" ? positionIdRaw : null,
      phone,
    }, { onConflict: "id" })

    if (profileError) throw profileError
  }

  revalidatePath("/employees")
}

export async function updateEmployee(id: string, formData: FormData) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const role = formData.get("role") as string
  const positionIdRaw = formData.get("position_id") as string
  const updates: Record<string, unknown> = {
    full_name: formData.get("full_name") as string,
    position: (formData.get("position") as string) || null,
    position_id: positionIdRaw && positionIdRaw !== "none" ? positionIdRaw : null,
    phone: (formData.get("phone") as string) || null,
  }
  if (role) updates.role = role
  const { error } = await supabase.from("profiles").update(updates).eq("id", id)
  if (error) throw error
  revalidatePath("/employees")
  revalidatePath(`/employees/${id}`)
}

export async function uploadAvatar(id: string, formData: FormData) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const file = formData.get("avatar") as File | null
  if (!file || file.size === 0) throw new Error("No se seleccionó archivo")
  if (file.size > 3 * 1024 * 1024) throw new Error("Máx 3 MB")
  if (!file.type.startsWith("image/")) throw new Error("Solo imágenes")

  // Se guarda ya chica (256px, webp): los avatares se muestran de 24–40px
  // en todas partes y la foto original del celular pesaba megas.
  const sharp = (await import("sharp")).default
  const small = await sharp(Buffer.from(await file.arrayBuffer()))
    .rotate()
    .resize(256, 256, { fit: "cover" })
    .webp({ quality: 80 })
    .toBuffer()
  const path = `avatars/${id}.webp`
  const { error: uploadError } = await supabase.storage
    .from("workspace-assets")
    .upload(path, small, { contentType: "image/webp", upsert: true })
  if (uploadError) throw new Error(uploadError.message)

  const { data: urlData } = supabase.storage.from("workspace-assets").getPublicUrl(path)
  const avatarUrl = `${urlData.publicUrl}?t=${Date.now()}`

  const { error } = await supabase.from("profiles").update({ avatar_url: avatarUrl }).eq("id", id)
  if (error) throw error

  revalidatePath("/employees")
  revalidatePath(`/employees/${id}`)
  return avatarUrl
}

export async function resendPasswordLink(email: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${(process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/$/, '')}/auth/callback`,
  })
  if (error) throw error
}

export async function updateOwnProfile(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")

  // Update base fields first (always exist)
  const { error } = await supabase.from("profiles").update({
    full_name: formData.get("full_name") as string,
    phone: (formData.get("phone") as string) || null,
  }).eq("id", user.id)

  if (error) throw error

  // Try to persist language — column may not exist yet (PGRST204), ignore if so
  const language = formData.get("language") as string | null
  if (language) {
    await supabase.from("profiles").update({ language } as Record<string, unknown>).eq("id", user.id)
    // error intentionally ignored — column added via migration 004
  }

  revalidatePath("/")
  revalidatePath("/employees")
  revalidatePath(`/employees/${user.id}`)
}

export async function setLanguagePreference(locale: string) {
  "use server"
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return

  // Try to persist to profile — column may not exist yet (PGRST204), ignore if so
  await supabase.from("profiles").update({ language: locale } as Record<string, unknown>).eq("id", user.id)

  // Always set cookie — this is what drives the UI immediately
  const { cookies } = await import("next/headers")
  const cookieStore = await cookies()
  cookieStore.set("NEXT_LOCALE", locale, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  })

  revalidatePath("/")
}

export async function uploadOwnAvatar(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  return uploadAvatar(user.id, formData)
}

// Paso intermedio y reversible antes de eliminar — ver lib/suspension.ts
export async function suspendEmployee(id: string, reason: string) {
  const actorId = await requireRole(["admin"])
  await suspendProfile(actorId, id, reason)
  revalidatePath("/employees")
  revalidatePath(`/employees/${id}`)
}

export async function reactivateEmployee(id: string) {
  await requireRole(["admin"])
  await reactivateProfile(id)
  revalidatePath("/employees")
  revalidatePath(`/employees/${id}`)
}

export async function deleteEmployee(id: string) {
  await requireRole(["admin"])
  if (!(await isProfileSuspended(id))) throw new Error("Primero suspende a esta persona; después la puedes eliminar.")
  // Delete from auth.users via admin client (profiles will cascade)
  const adminClient = createAdminClient()
  const { error } = await adminClient.auth.admin.deleteUser(id)
  if (error) throw error
  revalidatePath("/employees")
}
