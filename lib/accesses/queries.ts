import { createAdminClient } from "@/lib/supabase/admin"
import type { AccessOverview, AccessPerson, TeamAccess } from "./core"

// SIN "use server" a propósito: usa el cliente admin. Quien llama verifica
// antes que sea admin (páginas /accesos y /employees/[id]).

const COLS = "id, profile_id, holder_name, kind, platform, account, level, customer_id, url, removed_by, notes, revoked_at"
const ROLE: Record<string, string> = { admin: "Administrador", subadmin: "Subadmin", employee: "Empleado" }

// La migración 157 todavía no se corre.
const missingTable = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205"

/** Accesos vigentes de una persona; null si falta la migración. */
export async function activeAccessesOf(profileId: string): Promise<TeamAccess[] | null> {
  const { data, error } = await createAdminClient().from("team_accesses").select(COLS)
    .eq("profile_id", profileId).is("revoked_at", null).order("platform")
  if (missingTable(error)) return null
  if (error) throw new Error(error.message)
  return data as TeamAccess[]
}

export async function getAccessOverview(): Promise<AccessOverview> {
  const db = createAdminClient()
  const now = new Date().toISOString()
  const [accesses, profiles, customers, keys, oauth, grants] = await Promise.all([
    db.from("team_accesses").select(COLS).order("platform").order("created_at"),
    db.from("profiles").select("id, full_name, role, suspended_at, telegram_chat_id").order("full_name"),
    db.from("customers").select("id, name").order("name"),
    db.from("mcp_api_keys").select("profile_id").is("revoked_at", null),
    db.from("mcp_oauth_grants").select("profile_id").is("revoked_at", null).gt("refresh_expires_at", now),
    db.from("bridge_grants").select("profile_id, site_id").is("revoked_at", null).gt("expires_at", now),
  ])
  // Un fallo aquí no se disimula: diría que alguien no tiene un acceso que sí tiene.
  for (const r of [profiles, customers, keys, oauth, grants]) if (r.error) throw new Error(r.error.message)
  const ready = !missingTable(accesses.error)
  if (ready && accesses.error) throw new Error(accesses.error.message)

  const people: AccessPerson[] = profiles.data!.map((p) => {
    const internal: string[] = []
    if (!p.suspended_at) {
      internal.push(`Dashboard: ${ROLE[p.role] ?? p.role}`)
      const ai = [...keys.data!, ...oauth.data!].filter((k) => k.profile_id === p.id).length
      if (ai) internal.push(`IA (MCP): ${ai} ${ai === 1 ? "conexión" : "conexiones"}`)
      // Un sitio puede tener más de un permiso vigente: se cuentan sitios.
      const sites = new Set(grants.data!.filter((g) => g.profile_id === p.id).map((g) => g.site_id)).size
      if (sites) internal.push(`WP Bridge: ${sites} ${sites === 1 ? "sitio" : "sitios"}`)
      if (p.telegram_chat_id) internal.push("Telegram")
    }
    return { id: p.id, full_name: p.full_name, suspended: !!p.suspended_at, internal }
  })
  return { ready, accesses: (accesses.data ?? []) as TeamAccess[], people, customers: customers.data! }
}
