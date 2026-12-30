import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { redirect } from "next/navigation"
import { BridgeConsole, type BridgeData } from "@/components/bridge/bridge-console"

// WP Bridge (solo role = 'admin', ni subadmin): sitios con el plugin, quién
// tiene la compuerta abierta, bitácora central, autoaprobar y versiones.
// Guía: docs/agent-guides/wp-bridge.md
export default async function BridgePage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") redirect("/")

  const db = createAdminClient()
  const now = new Date().toISOString()
  const [sites, grants, team, members, projects, settings, releases, events] = await Promise.all([
    db.from("bridge_sites").select("id, home_url, site_name, status, allow_production, is_staging, installed_by_email, installed_by_name, installed_by_profile_id, project_id, wp_version, bridge_version, last_seen_at, deactivated_at, notes, created_at").order("created_at", { ascending: false }),
    db.from("bridge_grants").select("id, site_id, profile_id, level, full_until, expires_at, auto, created_at, wp_email").is("revoked_at", null).gt("expires_at", now),
    db.from("profiles").select("id, full_name, email, role").in("role", ["admin", "subadmin", "employee"]).order("full_name"),
    db.from("project_members").select("project_id, profile_id"),
    db.from("projects").select("id, name").order("name"),
    db.from("bridge_employee_settings").select("profile_id, auto_approve, auto_level, auto_days"),
    db.from("bridge_releases").select("version, sha256, notes, withdrawn, published_at").order("published_at", { ascending: false }).limit(20),
    db.from("bridge_events").select("id, site_id, created_at, kind, user_login, user_email, profile_id, method, route, target, status, is_write, summary, ip").order("created_at", { ascending: false }).limit(300),
  ])

  const data: BridgeData = {
    sites: (sites.data ?? []) as BridgeData["sites"],
    grants: (grants.data ?? []).map((g) => ({ ...g, full_active: !!g.full_until && Date.parse(g.full_until) > Date.parse(now) })) as BridgeData["grants"],
    team: (team.data ?? []) as BridgeData["team"],
    members: (members.data ?? []) as BridgeData["members"],
    projects: (projects.data ?? []) as BridgeData["projects"],
    settings: (settings.data ?? []) as BridgeData["settings"],
    releases: (releases.data ?? []) as BridgeData["releases"],
    events: (events.data ?? []) as BridgeData["events"],
    signingReady: !!process.env.BRIDGE_SIGNING_SEED,
  }

  return (
    <div className="p-6 space-y-4 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold">WP Bridge</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Sitios con el plugin, quién puede usar su IA en cada uno y qué hicieron. El plugin llega cerrado: nadie entra hasta que abras la compuerta. Solo lo ves tú.
        </p>
      </div>
      <BridgeConsole data={data} />
    </div>
  )
}
