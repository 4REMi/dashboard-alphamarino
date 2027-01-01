// Accesos y activos del equipo: tipos y textos compartidos entre servidor y
// navegador. Guía: docs/agent-guides/accesos.md

export type AccessKind = "usuario" | "compartida" | "dueno" | "equipo"

// `onRemove` es lo que hay que hacer AFUERA antes de marcarlo como quitado.
export const ACCESS_KINDS: { key: AccessKind; label: string; hint: string; onRemove: string }[] = [
  { key: "usuario", label: "Usuario propio", hint: "Entra con su propia cuenta", onRemove: "Quita su usuario en la plataforma." },
  { key: "compartida", label: "Contraseña compartida", hint: "Conoce una contraseña que usan varios", onRemove: "Cambia la contraseña, porque ya la conoce." },
  { key: "dueno", label: "Cuenta a su nombre", hint: "La cuenta está registrada con su correo", onRemove: "Transfiere la cuenta a la agencia antes de suspender a la persona." },
  { key: "equipo", label: "Equipo físico", hint: "Laptop, teléfono, tarjeta…", onRemove: "Confirma que ya lo devolvió." },
]
export const kindInfo = (k: AccessKind) => ACCESS_KINDS.find((x) => x.key === k) ?? ACCESS_KINDS[0]

export const PLATFORM_SUGGESTIONS = [
  "Google Drive", "Meta Business Manager", "WordPress", "Shopify", "WhatsApp (grupos)", "GoHighLevel",
  "Hosting / cPanel", "Cloudflare", "Make", "Stripe", "Canva", "Pastel", "GitHub", "Vercel", "Supabase", "Laptop",
]

export interface TeamAccess {
  id: string
  profile_id: string | null
  holder_name: string
  kind: AccessKind
  platform: string
  account: string | null
  level: string | null
  customer_id: string | null
  url: string | null
  removed_by: string | null
  notes: string | null
  revoked_at: string | null
}

export type AccessInput = Pick<TeamAccess,
  "kind" | "platform" | "account" | "level" | "customer_id" | "url" | "removed_by" | "notes"> & {
  /** "" solo al editar el acceso de alguien que ya se eliminó: se conserva su nombre. */
  profile_id: string
}

export interface AccessPerson {
  id: string
  full_name: string
  suspended: boolean
  /** Lo que tiene dentro del dashboard, leído en vivo. Vacío si está suspendida. */
  internal: string[]
}

export interface AccessOverview {
  /** false = falta correr la migración 157 */
  ready: boolean
  accesses: TeamAccess[]
  people: AccessPerson[]
  customers: { id: string; name: string }[]
}
