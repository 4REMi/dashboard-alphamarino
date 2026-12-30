import { randomBytes } from "crypto"
import { createAdminClient } from "@/lib/supabase/admin"
import { bridgeSign, sha256Hex } from "@/lib/bridge/crypto"
import { BRIDGE_LEVELS, effectiveLevel, normalizeUrl, type BridgeLevel } from "@/lib/bridge/core"

// Órdenes firmadas (Bridge 2.1): el Dashboard llama al sitio en nombre de una
// persona con la compuerta abierta, sin Application Password. SIN "use server":
// solo lo llama el MCP, con el perfil ya autenticado.
// Guía: docs/agent-guides/wp-bridge.md

const TIMEOUT_MS = 60_000
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const ROUTE = /^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/

export type OrderMethod = "GET" | "POST"
export type OrderTarget = { id: string; home_url: string; allow_production: boolean }
export type OrderPerson = { email: string; name: string; wpEmail: string | null; level: BridgeLevel; expiresAt: string; log: boolean }

/** Texto que se firma. El prefijo impide usar como orden otra cosa firmada por el Dashboard. */
export const orderMessage = (payload: string) => `amd-bridge-order:${payload}`

/** "status", "/status" o "/amd-bridge/v1/status" → "/amd-bridge/v1/status". */
export function orderRoute(route: string): string {
  const r = `/${route.trim().replace(/^\/+|\/+$/g, "").replace(/^(wp-json\/)?amd-bridge\/v1\/?/, "")}`
  if (!ROUTE.test(r) || r.length > 300) throw new Error("Ruta inválida. Ejemplo: /elementor-page/12 (los filtros van en `parametros`, no en la ruta)")
  // WordPress no distingue mayúsculas en las rutas; los permisos sí. Solo la forma exacta.
  if (!/^\/(files\/[a-z]+|(?!files(\/|$))[a-z-]+(\/.*)?)$/.test(r)) throw new Error("Ruta inválida: escríbela en minúsculas, ej. /files/read")
  return `/amd-bridge/v1${r}`
}

/** Nivel que pide una llamada (mismo criterio que el plugin, que es quien decide). */
export function requiredLevel(method: OrderMethod, route: string, homeUrl: string, root?: unknown): BridgeLevel {
  // Al restaurar, la carpeta la sabe el sitio (está en el respaldo): aquí se pide lo mínimo.
  if (/^\/amd-bridge\/v1\/files\/(write|delete|restore)/.test(route)) {
    const staging = new URL(homeUrl).hostname.includes("staging")
    return staging && (!root || root === "theme") ? "files" : "full"
  }
  if (/^\/amd-bridge\/v1\/files\/(list|read)/.test(route) && root === "plugins") return "full"
  return method === "GET" ? "read" : "write"
}

/** Petición firmada lista para enviar. Las lecturas van como POST para que ningún caché las guarde. */
export function buildOrder(site: OrderTarget, who: OrderPerson, method: OrderMethod, route: string, query: Record<string, string>, body: string) {
  const payload = JSON.stringify({
    v: 1,
    site_id: site.id,
    method,
    route,
    query,
    body_sha256: sha256Hex(body),
    user: { email: who.email, name: who.name },
    wp_email: who.wpEmail ?? "",
    level: who.level,
    expires_at: who.expiresAt,
    log: who.log,
    allow_production: site.allow_production,
    iat: Math.floor(Date.now() / 1000),
    nonce: randomBytes(24).toString("base64url"),
  })
  return {
    url: `${site.home_url}/wp-json${route}`,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Cache-Control": "no-store",
      "User-Agent": "AlphaMarinoDashboard/1.0",
      "X-HTTP-Method-Override": method,
      "X-AMD-Order": Buffer.from(payload, "utf8").toString("base64"),
      "X-AMD-Order-Sig": bridgeSign(orderMessage(payload)),
    },
    body,
  }
}

export type OrderResult = { status: number; text: string; bridgeVersion: string | null }

export async function sendOrder(order: ReturnType<typeof buildOrder>): Promise<OrderResult> {
  // Sin seguir redirecciones: la orden solo va a la dirección registrada.
  const res = await fetch(order.url, { method: "POST", headers: order.headers, body: order.body, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) })
  const chunks: Uint8Array[] = []
  let size = 0
  if (res.body) {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error("La respuesta del sitio es demasiado grande")
      }
      chunks.push(value)
    }
  }
  return { status: res.status, text: Buffer.concat(chunks).toString("utf8"), bridgeVersion: res.headers.get("x-amd-bridge") }
}

type SiteRow = OrderTarget & { status: string; bridge_version: string | null }

async function findSite(profileId: string, wanted: string) {
  const { data, error } = await createAdminClient().from("bridge_grants")
    .select("level, full_until, expires_at, wp_email, site:bridge_sites(id, home_url, status, allow_production, bridge_version)")
    .eq("profile_id", profileId).is("revoked_at", null).gt("expires_at", new Date().toISOString())
  if (error) throw new Error("No pude leer tus accesos")
  const open = (data ?? []).flatMap((g) => {
    const site = g.site as unknown as SiteRow | null
    return site?.status === "active" ? [{ site, level: effectiveLevel(g, site.bridge_version), expiresAt: g.expires_at as string, wpEmail: g.wp_email as string | null }] : []
  })
  const host = (u: string) => normalizeUrl(u).replace(/^https?:\/\//, "")
  const matches = open.filter((g) => host(g.site.home_url) === host(wanted))
  if (matches.length === 1) return matches[0]
  // Dos registros de la misma dirección (reinstalaron el plugin): no se adivina.
  if (matches.length > 1) throw new Error(`Hay ${matches.length} registros abiertos de ${host(wanted)}. Cierra la compuerta del viejo en Dashboard → WP Bridge.`)
  const list = open.map((g) => host(g.site.home_url)).join(", ")
  throw new Error(`No tienes la compuerta abierta en "${host(wanted)}". ${list ? `Sitios donde sí: ${list}.` : "No tienes ninguna abierta."} Se abre en Dashboard → WP Bridge.`)
}

/** Llama al Bridge de un sitio en nombre de `profileId`. El permiso se revisa aquí, en el momento. */
export async function callBridge(input: { profileId: string; site: string; method: OrderMethod; route: string; query?: Record<string, string>; body?: Record<string, unknown> }): Promise<OrderResult & { homeUrl: string }> {
  const db = createAdminClient()
  const route = orderRoute(input.route)
  const { data: me } = await db.from("profiles").select("email, full_name, role").eq("id", input.profileId).single()
  // Mismos roles a los que se les puede abrir la compuerta.
  if (!me?.email || !["admin", "subadmin", "employee"].includes(me.role)) throw new Error("Tu perfil no puede usar el WP Bridge")
  const { site, level, expiresAt, wpEmail } = await findSite(input.profileId, input.site)
  if (!site.home_url.startsWith("https://")) throw new Error("El sitio no usa https: no se mandan órdenes")
  const need = requiredLevel(input.method, route, site.home_url, input.method === "GET" ? input.query?.root : input.body?.root)
  if (BRIDGE_LEVELS.indexOf(level) < BRIDGE_LEVELS.indexOf(need)) throw new Error(`Tu acceso en este sitio es "${level}" y esta acción pide "${need}"${need === "full" ? " (Control total). Lo da el admin en Dashboard → WP Bridge, y el sitio necesita el plugin 2.5 o mayor" : ""}`)

  const order = buildOrder(site, { email: String(me.email).toLowerCase(), name: me.full_name ?? "", wpEmail, level, expiresAt, log: me.role === "admin" },
    input.method, route, input.query ?? {}, input.method === "GET" ? "" : JSON.stringify(input.body ?? {}))
  const res = await sendOrder(order)
  if (res.bridgeVersion && /^\d+\.\d+\.\d+$/.test(res.bridgeVersion)) {
    await db.from("bridge_sites").update({ last_seen_at: new Date().toISOString(), bridge_version: res.bridgeVersion }).eq("id", site.id)
  }
  return { ...res, homeUrl: site.home_url }
}
