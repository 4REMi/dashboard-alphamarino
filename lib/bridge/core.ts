import { suspendedProfileIds } from "@/lib/suspension"
import { createAdminClient } from "@/lib/supabase/admin"
import { notify } from "@/lib/notifications/notify"
import { MAX_CLOCK_SKEW_S, canonicalRequest, hmacHex, safeEqualHex, signedPayload } from "@/lib/bridge/crypto"

// Núcleo de la compuerta del WP Bridge (lado Dashboard). SIN "use server":
// lo llaman las rutas /api/bridge/* (que autentican al sitio con HMAC), las
// server actions de /bridge (que exigen role = 'admin') y el cron diario.
// Guía: docs/agent-guides/wp-bridge.md

/** Niveles que se guardan en un acceso. */
export type BridgeBaseLevel = "read" | "write" | "files"
/** "full" (Control total) no se guarda como nivel: sale de bridge_grants.full_until y siempre vence. */
export type BridgeLevel = BridgeBaseLevel | "full"
export const BRIDGE_BASE_LEVELS: BridgeBaseLevel[] = ["read", "write", "files"]
export const BRIDGE_LEVELS: BridgeLevel[] = [...BRIDGE_BASE_LEVELS, "full"]
export const FULL_MAX_DAYS = 7
export const FULL_MIN_VERSION = "2.5.0"

export const supportsFull = (version: string | null | undefined) => !!version && !versionGreater(FULL_MIN_VERSION, version)

/** Nivel de un acceso en este momento. Los plugins viejos no conocen "full": reciben el nivel normal. */
export function effectiveLevel(grant: { level: string; full_until?: string | null }, version: string | null | undefined): BridgeLevel {
  const full = !!grant.full_until && Date.parse(grant.full_until) > Date.now()
  return full && supportsFull(version) ? "full" : (grant.level as BridgeBaseLevel)
}
export const ACCESS_TTL_S = 300
const MAX_EVENTS_PER_BATCH = 200
const EVENT_RETENTION_MONTHS = 12
const ALERT_COOLDOWN_MS = 30 * 60_000

export type BridgeSite = {
  id: string
  home_url: string
  site_name: string | null
  status: "pending" | "active" | "blocked"
  allow_production: boolean
  is_staging: boolean
  secret: string
  installed_by_email: string | null
  installed_by_profile_id: string | null
  last_alert_at: string | null
  bridge_version: string | null
}

const db = () => createAdminClient()
const clip = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : typeof v === "number" ? String(v).slice(0, n) : "")
export const normalizeUrl = (u: string) => u.trim().toLowerCase().replace(/\/+$/, "")

async function profilesByEmail(): Promise<Map<string, { id: string; full_name: string }>> {
  const { data } = await db().from("profiles").select("id, email, full_name")
  const map = new Map<string, { id: string; full_name: string }>()
  for (const p of data ?? []) if (p.email) map.set(String(p.email).toLowerCase(), { id: p.id, full_name: p.full_name })
  return map
}

export async function notifyBridgeAdmins(
  event: "bridge_site_registered" | "bridge_rejected" | "bridge_deactivated" | "bridge_full_opened" | "bridge_files_changed",
  data: Record<string, unknown>,
): Promise<void> {
  const { data: admins } = await db().from("profiles").select("id").eq("role", "admin")
  await Promise.all((admins ?? []).map((a) => notify(a.id, event, data as never).catch(() => undefined)))
}

// ---------------------------------------------------------------------------
// Autenticación del sitio (HMAC). Cabeceras: X-AMD-Site, X-AMD-Ts, X-AMD-Nonce,
// X-AMD-Sig = HMAC-SHA256(secret, ts \n nonce \n MÉTODO \n ruta \n sha256(cuerpo)).
// ---------------------------------------------------------------------------

export async function authenticateSite(req: Request, rawBody: string): Promise<BridgeSite | null> {
  const siteId = req.headers.get("x-amd-site") ?? ""
  const ts = req.headers.get("x-amd-ts") ?? ""
  const nonce = req.headers.get("x-amd-nonce") ?? ""
  const sig = req.headers.get("x-amd-sig") ?? ""
  if (!/^[0-9a-f-]{36}$/i.test(siteId) || !/^\d{9,11}$/.test(ts) || !/^[A-Za-z0-9_-]{8,64}$/.test(nonce) || !/^[0-9a-f]{64}$/i.test(sig)) return null
  if (Math.abs(Date.now() / 1000 - Number(ts)) > MAX_CLOCK_SKEW_S) return null

  const { data: site } = await db().from("bridge_sites").select("*").eq("id", siteId).maybeSingle()
  if (!site) return null
  const path = new URL(req.url).pathname
  const expected = hmacHex(site.secret, canonicalRequest(ts, nonce, req.method, path, rawBody))
  return safeEqualHex(expected, sig.toLowerCase()) ? (site as BridgeSite) : null
}

// ---------------------------------------------------------------------------
// Registro: el plugin se reporta solo. Queda pendiente, salvo que lo haya
// instalado un empleado con "autoaprobar" encendido.
// ---------------------------------------------------------------------------

export type RegisterInput = {
  home_url?: unknown; site_name?: unknown; secret?: unknown; is_staging?: unknown
  installed_by_email?: unknown; installed_by_name?: unknown; wp_version?: unknown; bridge_version?: unknown
}

export async function registerSite(input: RegisterInput): Promise<{ site_id: string } | { error: string }> {
  const homeUrl = typeof input.home_url === "string" ? normalizeUrl(input.home_url) : ""
  if (!/^https?:\/\/[^\s/]+/.test(homeUrl) || homeUrl.length > 300) return { error: "home_url inválida" }
  const secret = typeof input.secret === "string" ? input.secret : ""
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(secret)) return { error: "secret inválido" }

  // El registro es público (el plugin aún no tiene llave): topes para que nadie
  // lo use para llenar la tabla o mandar avisos en masa.
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString()
  const [{ count: lastHour }, { count: sameUrl }] = await Promise.all([
    db().from("bridge_sites").select("id", { count: "exact", head: true }).gt("created_at", hourAgo),
    db().from("bridge_sites").select("id", { count: "exact", head: true }).eq("home_url", homeUrl).gt("created_at", dayAgo),
  ])
  if ((lastHour ?? 0) >= 30 || (sameUrl ?? 0) >= 5) return { error: "demasiados registros, intenta más tarde" }

  const email = clip(input.installed_by_email, 200).toLowerCase()
  const people = email ? await profilesByEmail() : new Map()
  const installer = email ? people.get(email) : undefined

  let autoLevel: BridgeBaseLevel | null = null
  let autoDays = 30
  if (installer) {
    const { data: s } = await db().from("bridge_employee_settings").select("*").eq("profile_id", installer.id).maybeSingle()
    if (s?.auto_approve) { autoLevel = s.auto_level as BridgeBaseLevel; autoDays = s.auto_days }
  }

  const { data: site, error } = await db().from("bridge_sites").insert({
    home_url: homeUrl,
    site_name: clip(input.site_name, 200) || null,
    secret,
    is_staging: input.is_staging === true,
    installed_by_email: email || null,
    installed_by_name: clip(input.installed_by_name, 200) || null,
    installed_by_profile_id: installer?.id ?? null,
    wp_version: clip(input.wp_version, 20) || null,
    bridge_version: clip(input.bridge_version, 20) || null,
    status: autoLevel ? "active" : "pending",
    last_seen_at: new Date().toISOString(),
  }).select("id").single()
  if (error || !site) return { error: "no se pudo registrar" }

  if (autoLevel && installer) {
    await db().from("bridge_grants").insert({
      site_id: site.id, profile_id: installer.id, level: autoLevel, auto: true,
      expires_at: new Date(Date.now() + autoDays * 86_400_000).toISOString(),
    })
  }
  await notifyBridgeAdmins("bridge_site_registered", {
    siteUrl: homeUrl,
    installedBy: installer?.full_name ?? (email || undefined),
    autoApproved: !!autoLevel,
  })
  return { site_id: site.id }
}

// ---------------------------------------------------------------------------
// Accesos firmados: quién puede usar el Bridge en este sitio, ahora mismo.
// ---------------------------------------------------------------------------

export async function accessFor(site: BridgeSite, nonce: string, versions: { wp?: string | null; bridge?: string | null }) {
  const now = new Date()
  // `log`: puede leer la bitácora LOCAL del sitio (incluye lecturas). Solo role = 'admin'.
  let users: { email: string; level: BridgeLevel; expires_at: string; log: boolean }[] = []
  if (site.status === "active") {
    // bridge_grants tiene dos FK a profiles (profile_id y created_by): hay que
    // nombrar cuál, o PostgREST responde error y nadie tendría acceso.
    const { data, error } = await db().from("bridge_grants")
      .select("profile_id, level, full_until, expires_at, wp_email, profile:profiles!bridge_grants_profile_id_fkey(email, role)")
      .eq("site_id", site.id).is("revoked_at", null).gt("expires_at", now.toISOString())
    if (error) throw new Error(`bridge accessFor: ${error.message}`)
    const suspended = await suspendedProfileIds()
    // wp_email (opcional): el correo del usuario de WordPress con el que entra
    // esa persona, si no es el de su perfil. Un correo, una fila: si dos accesos
    // caen en el mismo correo, gana el nivel más alto.
    const byEmail = new Map<string, (typeof users)[number]>()
    for (const g of data ?? []) {
      if (suspended.has(g.profile_id)) continue
      const p = g.profile as unknown as { email?: string; role?: string } | null
      const email = String(g.wp_email || p?.email || "").toLowerCase()
      if (!email) continue
      const u = { email, level: effectiveLevel(g, versions.bridge || site.bridge_version), expires_at: g.expires_at as string, log: p?.role === "admin" }
      const prev = byEmail.get(email)
      if (!prev || BRIDGE_LEVELS.indexOf(u.level) > BRIDGE_LEVELS.indexOf(prev.level)) byEmail.set(email, { ...u, log: u.log || !!prev?.log })
      else if (u.log) prev.log = true
    }
    users = [...byEmail.values()]
  }
  await db().from("bridge_sites").update({
    last_seen_at: now.toISOString(),
    deactivated_at: null,
    ...(versions.wp ? { wp_version: versions.wp.slice(0, 20) } : {}),
    ...(versions.bridge ? { bridge_version: versions.bridge.slice(0, 20) } : {}),
  }).eq("id", site.id)

  return signedPayload({
    v: 1,
    site_id: site.id,
    status: site.status,
    allow_production: site.allow_production,
    users,
    issued_at: now.toISOString(),
    nonce,
    ttl: ACCESS_TTL_S,
  })
}

// ---------------------------------------------------------------------------
// Bitácora: el plugin manda cambios, rechazos y eventos de ciclo de vida.
// Idempotente por (site_id, local_id).
// ---------------------------------------------------------------------------

type IncomingEvent = Record<string, unknown>

export async function ingestEvents(site: BridgeSite, events: unknown): Promise<{ accepted: number } | { error: string }> {
  if (!Array.isArray(events)) return { error: "events debe ser una lista" }
  if (events.length > MAX_EVENTS_PER_BATCH) return { error: `máximo ${MAX_EVENTS_PER_BATCH} eventos por envío` }
  const people = await profilesByEmail()
  // Correos de WordPress asignados a una persona en ESTE sitio (bridge_grants.wp_email):
  // lo que llegue con ese correo se atribuye a esa persona. Incluye accesos ya
  // vencidos o quitados, para que la bitácora vieja siga con nombre.
  const { data: aliases } = await db().from("bridge_grants").select("wp_email, profile_id")
    .eq("site_id", site.id).not("wp_email", "is", null).order("created_at", { ascending: true })
  const aliasOf = new Map((aliases ?? []).map((a) => [String(a.wp_email), a.profile_id as string]))
  const fullNames = new Map([...people.values()].map((p) => [p.id, p]))

  const rows = (events as IncomingEvent[]).flatMap((e) => {
    const localId = Number(e.local_id)
    const created = Date.parse(String(e.created_at ?? ""))
    if (!Number.isSafeInteger(localId) || localId <= 0 || Number.isNaN(created)) return []
    const kind = ["call", "auth_failed", "lifecycle"].includes(String(e.kind)) ? String(e.kind) : "call"
    const email = clip(e.user_email, 200).toLowerCase()
    return [{
      site_id: site.id,
      local_id: localId,
      created_at: new Date(created).toISOString(),
      kind,
      user_login: clip(e.user_login, 60),
      user_email: email,
      profile_id: email ? aliasOf.get(email) ?? people.get(email)?.id ?? null : null,
      app_password: clip(e.app_password, 100),
      ip: clip(e.ip, 45),
      method: clip(e.method, 8),
      route: clip(e.route, 191),
      target: clip(e.target, 191),
      status: Number.isInteger(Number(e.status)) ? Number(e.status) : 0,
      is_write: e.is_write === true || e.is_write === 1 || e.is_write === "1",
      summary: clip(e.summary, 500),
      hash_before: clip(e.hash_before, 12),
      hash_after: clip(e.hash_after, 12),
    }]
  })
  if (!rows.length) return { accepted: 0 }

  // Con ignoreDuplicates, `inserted` trae solo lo nuevo: un reenvío no repite avisos.
  const { data: inserted, error } = await db().from("bridge_events").upsert(rows, { onConflict: "site_id,local_id", ignoreDuplicates: true }).select("local_id")
  if (error) return { error: "no se pudo guardar la bitácora" }

  // Archivos cambiados en producción: aviso siempre, sin espera.
  if (!site.is_staging) {
    const fresh = new Set((inserted ?? []).map((r) => Number(r.local_id)))
    const broken = (r: (typeof rows)[number]) => r.summary.includes("rollback_failed")
    const files = rows.filter((r) => fresh.has(r.local_id) && /\/files\/(write|delete|restore)$/.test(r.route) && (r.status < 400 || broken(r)))
    if (files.length) {
      const names = [...new Set(files.map((r) => `${r.route.endsWith("delete") ? "borró " : r.route.endsWith("restore") ? "restauró " : ""}${r.target.replace(/^file:/, "")}`))]
      await notifyBridgeAdmins("bridge_files_changed", {
        siteUrl: site.home_url,
        who: [...new Set(files.map((r) => (r.profile_id && fullNames.get(r.profile_id)?.full_name) || r.user_email || r.user_login || "desconocido"))].join(", "),
        files: names.slice(0, 5).join(", ") + (names.length > 5 ? ` y ${names.length - 5} más` : ""),
        broken: files.some(broken),
      })
    }
  }

  // Ciclo de vida: desactivado / activado.
  const lifecycle = rows.filter((r) => r.kind === "lifecycle")
  const deactivated = lifecycle.find((r) => r.summary.startsWith("deactivated"))
  if (deactivated) {
    await db().from("bridge_sites").update({ deactivated_at: deactivated.created_at }).eq("id", site.id)
    await notifyBridgeAdmins("bridge_deactivated", { siteUrl: site.home_url, by: deactivated.user_email || deactivated.user_login || undefined })
  } else if (lifecycle.some((r) => r.summary.startsWith("activated"))) {
    await db().from("bridge_sites").update({ deactivated_at: null }).eq("id", site.id)
  }

  // Rechazos: un aviso agrupado cada 30 min por sitio, como máximo.
  const rejected = rows.filter((r) => r.kind !== "lifecycle" && r.status >= 400)
  if (rejected.length && (!site.last_alert_at || Date.now() - Date.parse(site.last_alert_at) > ALERT_COOLDOWN_MS)) {
    const who = [...new Set(rejected.map((r) => {
      const p = r.profile_id ? fullNames.get(r.profile_id) : undefined
      return p?.full_name ?? (r.user_email || r.user_login || "desconocido")
    }))].slice(0, 5).join(", ")
    await db().from("bridge_sites").update({ last_alert_at: new Date().toISOString() }).eq("id", site.id)
    await notifyBridgeAdmins("bridge_rejected", { siteUrl: site.home_url, count: rejected.length, who, pending: site.status === "pending" })
  }
  return { accepted: rows.length }
}

// ---------------------------------------------------------------------------
// Autoactualización: la versión más nueva publicada, con URL temporal y firma.
// ---------------------------------------------------------------------------

export function versionGreater(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0)
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  }
  return false
}

export async function releaseFor(current: string) {
  const { data: rel } = await db().from("bridge_releases").select("*").eq("withdrawn", false)
    .order("published_at", { ascending: false }).limit(1).maybeSingle()
  if (!rel || !versionGreater(rel.version, current || "0")) return { version: null }
  const { data: signed } = await db().storage.from("bridge-releases").createSignedUrl(rel.storage_path, 600)
  if (!signed?.signedUrl) return { version: null }
  return { version: rel.version, package: signed.signedUrl, sha256: rel.sha256, signature: rel.signature, notes: rel.notes ?? "" }
}

// ---------------------------------------------------------------------------
// Mantenimiento (cron diario): el detalle vive 12 meses; después queda solo el
// resumen por sitio, persona y día. Así la tabla nunca crece sin techo.
// ---------------------------------------------------------------------------

export async function runBridgeMaintenance(): Promise<{ summarized: number }> {
  const cutoff = new Date()
  cutoff.setMonth(cutoff.getMonth() - EVENT_RETENTION_MONTHS)
  let summarized = 0

  for (let round = 0; round < 10; round++) {
    const { data: old } = await db().from("bridge_events")
      .select("id, site_id, created_at, user_email, kind, status, is_write")
      .lt("created_at", cutoff.toISOString()).order("id").limit(2000)
    if (!old?.length) break

    const agg = new Map<string, { site_id: string; day: string; user_email: string; writes: number; rejections: number; lifecycle: number }>()
    for (const e of old) {
      const day = String(e.created_at).slice(0, 10)
      const key = `${e.site_id}|${day}|${e.user_email}`
      const a = agg.get(key) ?? { site_id: e.site_id, day, user_email: e.user_email, writes: 0, rejections: 0, lifecycle: 0 }
      if (e.kind === "lifecycle") a.lifecycle++
      else if (e.status >= 400) a.rejections++
      else if (e.is_write) a.writes++
      agg.set(key, a)
    }
    for (const a of agg.values()) {
      const { data: prev } = await db().from("bridge_daily_summary").select("writes, rejections, lifecycle")
        .eq("site_id", a.site_id).eq("day", a.day).eq("user_email", a.user_email).maybeSingle()
      await db().from("bridge_daily_summary").upsert({
        ...a,
        writes: a.writes + (prev?.writes ?? 0),
        rejections: a.rejections + (prev?.rejections ?? 0),
        lifecycle: a.lifecycle + (prev?.lifecycle ?? 0),
      }, { onConflict: "site_id,day,user_email" })
    }
    await db().from("bridge_events").delete().in("id", old.map((e) => e.id))
    summarized += old.length
  }
  return { summarized }
}
