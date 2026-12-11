import { z } from "zod"
import type { McpServer, AuthInfo } from "@modelcontextprotocol/server"
import { createAdminClient } from "@/lib/supabase/admin"

// WP Bridge desde el MCP: SOLO LECTURA y solo role = 'admin' (igual que /bridge).
// Abrir o cerrar la compuerta se hace en la página, a propósito: una IA no
// debe poder darse acceso a sí misma. Guía: docs/agent-guides/wp-bridge.md

interface ToolCtx { http?: { authInfo?: AuthInfo } }
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const db = () => createAdminClient()
const when = (d: string | null) => d ? new Date(d).toLocaleString("es-MX", { timeZone: "America/Mexico_City", dateStyle: "medium", timeStyle: "short" }) : "—"

async function requireOwner(ctx: ToolCtx) {
  const id = ctx.http?.authInfo?.extra?.profileId
  if (typeof id !== "string") throw new Error("No se pudo identificar quién está llamando esta herramienta")
  const { data } = await db().from("profiles").select("role").eq("id", id).single()
  if (data?.role !== "admin") throw new Error("Solo el admin puede ver el WP Bridge")
}

export function registerBridgeTools(server: McpServer) {
  server.registerTool("bridge_estado", {
    title: "WP Bridge: sitios y accesos",
    description: "Solo admin. Lista los sitios WordPress con el plugin Alpha Marino Bridge: estado de la compuerta (pendiente, abierta, cerrada, bloqueado), quién tiene acceso, nivel y vencimiento. Solo lectura: abrir o cerrar la compuerta se hace en Dashboard → WP Bridge.",
    inputSchema: z.object({ busqueda: z.string().optional() }),
  }, async ({ busqueda }, ctx: ToolCtx) => {
    await requireOwner(ctx)
    const now = new Date().toISOString()
    const [{ data: sites }, { data: grants, error: grantsError }] = await Promise.all([
      db().from("bridge_sites").select("id, home_url, site_name, status, is_staging, allow_production, installed_by_name, installed_by_email, bridge_version, last_seen_at, deactivated_at").order("created_at", { ascending: false }),
      db().from("bridge_grants").select("site_id, level, expires_at, auto, wp_email, profile:profiles!bridge_grants_profile_id_fkey(full_name)").is("revoked_at", null).gt("expires_at", now),
    ])
    if (grantsError) return text(`No pude leer los accesos: ${grantsError.message}`)
    const q = busqueda?.trim().toLowerCase()
    const list = (sites ?? []).filter((s) => !q || s.home_url.includes(q) || (s.site_name ?? "").toLowerCase().includes(q))
    if (!list.length) return text("No hay sitios con el Bridge que coincidan.")
    return text(list.map((s) => {
      const g = (grants ?? []).filter((x) => x.site_id === s.id)
      const state = s.status === "blocked" ? "BLOQUEADO" : s.status === "pending" ? "PENDIENTE" : g.length ? "ABIERTA" : "cerrada"
      const people = g.map((x) => `${(x.profile as unknown as { full_name?: string } | null)?.full_name ?? "?"} (${x.level}, vence ${when(x.expires_at)}${x.wp_email ? `, entra con ${x.wp_email}` : ""}${x.auto ? ", autoaprobado" : ""})`).join("; ")
      return `- ${s.site_name || s.home_url} — ${s.home_url}\n  compuerta: ${state} · ${s.is_staging ? "staging" : s.allow_production ? "producción permitida" : "producción (cerrado por regla)"} · Bridge ${s.bridge_version ?? "?"} · último contacto ${when(s.last_seen_at)}${s.deactivated_at ? ` · DESACTIVADO ${when(s.deactivated_at)}` : ""}\n  instaló: ${s.installed_by_name || s.installed_by_email || "—"}${people ? `\n  acceso: ${people}` : ""}`
    }).join("\n"))
  })

  server.registerTool("bridge_bitacora", {
    title: "WP Bridge: bitácora",
    description: "Solo admin. Cambios, rechazos y activaciones/desactivaciones del plugin en los sitios WordPress (las lecturas no llegan aquí). Filtros: sitio (texto de la URL), persona (nombre o correo), solo_rechazos, dias (por defecto 7).",
    inputSchema: z.object({ sitio: z.string().optional(), persona: z.string().optional(), solo_rechazos: z.boolean().optional(), dias: z.number().int().min(1).max(365).optional() }),
  }, async ({ sitio, persona, solo_rechazos, dias }, ctx: ToolCtx) => {
    await requireOwner(ctx)
    const since = new Date(Date.now() - (dias ?? 7) * 86_400_000).toISOString()
    let qy = db().from("bridge_events")
      .select("created_at, kind, user_login, user_email, method, route, target, status, summary, site:bridge_sites(home_url), person:profiles(full_name)")
      .gt("created_at", since).order("created_at", { ascending: false }).limit(300)
    if (solo_rechazos) qy = qy.gte("status", 400)
    const { data } = await qy
    const s = sitio?.trim().toLowerCase(), p = persona?.trim().toLowerCase()
    const rows = (data ?? []).filter((e) => {
      const url = (e.site as unknown as { home_url?: string } | null)?.home_url ?? ""
      const name = (e.person as unknown as { full_name?: string } | null)?.full_name ?? ""
      return (!s || url.includes(s)) && (!p || name.toLowerCase().includes(p) || e.user_email.includes(p) || e.user_login.toLowerCase().includes(p))
    })
    if (!rows.length) return text("Sin eventos en ese rango.")
    return text(rows.map((e) => {
      const who = (e.person as unknown as { full_name?: string } | null)?.full_name || e.user_email || e.user_login || "desconocido"
      const what = e.kind === "lifecycle" ? e.summary : e.kind === "auth_failed" ? "llave inválida" : `${e.method} ${e.route}${e.target ? ` → ${e.target}` : ""}${e.status >= 400 ? ` RECHAZADO ${e.status}` : ""}${e.summary ? ` (${e.summary})` : ""}`
      return `- ${when(e.created_at)} · ${(e.site as unknown as { home_url?: string } | null)?.home_url ?? "?"} · ${who}: ${what}`
    }).join("\n"))
  })
}
