"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { requireRole } from "@/lib/auth/guards"
import { createAdminClient } from "@/lib/supabase/admin"
import type { AccessInput } from "@/lib/accesses/core"

// Accesos y activos del equipo (solo admin). Guía: docs/agent-guides/accesos.md
// Los errores esperados se devuelven ({ error }): en producción Next oculta el
// mensaje de los que se lanzan.

const optional = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null)
const schema = z.object({
  profile_id: z.union([z.uuid(), z.literal("")], "Elige a la persona"),
  kind: z.enum(["usuario", "compartida", "dueno", "equipo"]),
  platform: z.string().trim().min(1, "Escribe la plataforma o el equipo").max(120),
  account: optional(200),
  level: optional(120),
  customer_id: z.uuid().nullable(),
  // Solo http(s): se muestra como enlace.
  url: optional(500).refine((v) => !v || /^https?:\/\/\S+$/i.test(v), "El enlace debe empezar con https://"),
  removed_by: optional(120),
  notes: optional(2000),
})

type Result = { error?: string }

function refresh() {
  revalidatePath("/accesos")
  revalidatePath("/employees/[id]", "page")
}

export async function saveAccess(id: string | null, input: AccessInput): Promise<Result> {
  const actor = await requireRole(["admin"])
  const parsed = schema.safeParse(input)
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const db = createAdminClient()
  const { profile_id, ...fields } = parsed.data
  let holder: { profile_id?: string; holder_name?: string } = {}
  if (profile_id) {
    const { data: person, error } = await db.from("profiles").select("full_name").eq("id", profile_id).maybeSingle()
    if (error) return { error: error.message }
    if (!person) return { error: "Esa persona ya no existe" }
    holder = { profile_id, holder_name: person.full_name as string }
  } else if (!id) {
    return { error: "Elige a la persona" }
  } // Sin persona al editar: era de alguien ya eliminado; se queda como estaba.
  const row = { ...fields, ...holder }
  const { data, error } = id
    ? await db.from("team_accesses").update({ ...row, updated_at: new Date().toISOString() }).eq("id", id).select("id")
    : await db.from("team_accesses").insert({ ...row, created_by: actor }).select("id")
  if (error) return { error: error.message }
  if (!data?.length) return { error: "Ese acceso ya no existe" }
  refresh()
  return {}
}

/** Solo deja registro: el acceso se quita a mano en la plataforma. */
export async function setAccessRevoked(id: string, revoked: boolean): Promise<Result> {
  const actor = await requireRole(["admin"])
  const now = new Date().toISOString()
  const { data, error } = await createAdminClient().from("team_accesses")
    .update({ revoked_at: revoked ? now : null, revoked_by: revoked ? actor : null, updated_at: now }).eq("id", id).select("id")
  if (error) return { error: error.message }
  if (!data?.length) return { error: "Ese acceso ya no existe" }
  refresh()
  return {}
}

/** Para errores de captura. Lo que ya se quitó se marca como quitado, no se borra. */
export async function deleteAccess(id: string): Promise<Result> {
  await requireRole(["admin"])
  const { error } = await createAdminClient().from("team_accesses").delete().eq("id", id)
  if (error) return { error: error.message }
  refresh()
  return {}
}
