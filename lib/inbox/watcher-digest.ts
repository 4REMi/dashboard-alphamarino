// Resumen de la mañana del Watcher (Arturo por WhatsApp directo).
//
// Una vez al día (cron /api/cron/watcher-digest, 8:30 CDMX): revisa los
// grupos del número de los agentes con mensajes nuevos (el mismo análisis de
// revisar_grupos: todo queda por aprobar, nada se crea solo) y le manda a
// cada admin que activó «Arturo por WhatsApp» en su ficha un mensaje directo
// con lo nuevo por grupo, cuántos pasos esperan aprobación y qué cliente
// espera respuesta, más lo que toca hoy en Ventas. El envío va por agent_wa_outbox.to_profile_id; el gateway
// vuelve a revisar el permiso antes de mandarlo.
//
// Costo: una revisión por grupo con mensajes nuevos (watcher.interpretar,
// watcher.transcribir, watcher.ver_imagen), a nombre del primer destinatario.
// El texto del resumen no usa IA extra.
//
// SIN "use server": lo llaman el cron (con CRON_SECRET) y la tool
// resumen_matutino (solo admin).

import { createAdminClient } from "@/lib/supabase/admin"
import { setTrustedProfile } from "@/lib/trusted-context"
import { suspendedProfileIds } from "@/lib/suspension"
import { salesToday } from "@/lib/sales/today"
import { todayMx } from "@/lib/sales/close"
import { groupStatus, listAgentGroups, reviewAgentGroup, type ReviewOutcome } from "@/lib/inbox/agent-groups"

const db = () => createAdminClient()
const MAX_GROUPS = 8          // revisiones en paralelo (la función corta a los 300 s)
const MAX_BODY = 3800         // WhatsApp admite más, pero un resumen largo no se lee
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export interface DigestRecipient { id: string; name: string }

// Admins que aceptaron que Arturo les escriba y tienen teléfono.
export async function digestRecipients(): Promise<DigestRecipient[]> {
  const { data } = await db().from("profiles").select("id, full_name, phone")
    .eq("role", "admin").eq("arturo_whatsapp", true).not("phone", "is", null)
  const suspended = await suspendedProfileIds()
  return (data ?? []).filter((p) => !suspended.has(p.id) && String(p.phone ?? "").trim()).map((p) => ({ id: p.id as string, name: (p.full_name as string | null) ?? "" }))
}

export interface Digest {
  outcomes: (ReviewOutcome & { error?: string })[]
  pendingByGroup: Map<string, number>
  totalPending: number
  leftGroups: number
  sales: string | null
}

// Revisa lo nuevo de todos los grupos y junta lo que hace falta para el texto.
export async function buildDigest(profileId: string): Promise<Digest> {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const groups = await listAgentGroups(null)
  const statuses = (await Promise.all(groups.map((g) => groupStatus(g, since))))
    .filter((s) => s.unreviewed > 0 && s.group.kind !== "otro")
    .sort((a, b) => (b.last?.sentAt ?? "").localeCompare(a.last?.sentAt ?? ""))
  const targets = statuses.slice(0, MAX_GROUPS).map((s) => s.group)
  const outcomes = await Promise.all(targets.map((g) => reviewAgentGroup(profileId, g).catch((e) => ({
    group: g, reviewed: 0, left: 0, skipped: null, transcribeErrors: [] as string[], result: null,
    error: e instanceof Error ? e.message : String(e),
  }))))

  const pendingByGroup = new Map<string, number>()
  const chatIds = groups.map((g) => g.id)
  if (chatIds.length) {
    const { data } = await db().from("whatsapp_items").select("chat_id").eq("status", "pending").in("chat_id", chatIds)
    for (const r of data ?? []) pendingByGroup.set(r.chat_id as string, (pendingByGroup.get(r.chat_id as string) ?? 0) + 1)
  }
  // Los destinatarios son admin. Si Ventas falla, el resumen sale igual.
  const sales = await salesToday(db(), todayMx(), 4).catch((e) => { console.error("[resumen] ventas:", e); return null })
  const totalPending = [...pendingByGroup.values()].reduce((a, b) => a + b, 0)
  return { outcomes, pendingByGroup, totalPending, leftGroups: statuses.length - targets.length, sales }
}

// Texto del mensaje (formato de WhatsApp: *negritas*).
export function digestText(d: Digest, firstName: string): string {
  const hello = `☀️ *Buenos días${firstName ? `, ${firstName}` : ""}.*`
  const lines: string[] = []
  for (const o of d.outcomes) {
    const title = `*${o.group.projectName ?? o.group.name}*`
    if (o.error) { lines.push(`${title}\n⚠️ No pude revisarlo: ${clip(o.error, 160)}`); continue }
    if (o.skipped || !o.result) continue
    const r = o.result
    const bits = [`${title} (${o.reviewed} mensajes)`, clip(r.resumen || "Sin resumen.", 500)]
    const pend = d.pendingByGroup.get(o.group.id) ?? 0
    if (pend) bits.push(`• ${pend} ${pend === 1 ? "paso" : "pasos"} por aprobar`)
    if (r.respuestaSugerida) bits.push("• 💬 Alguien espera respuesta del equipo")
    lines.push(bits.join("\n"))
  }
  const parts = [hello]
  if (d.sales) parts.push(`📈 *Ventas hoy*\n${clip(d.sales, 1500)}`)
  parts.push(lines.length ? `Esto es lo nuevo en los grupos:\n\n${lines.join("\n\n")}` : "Sin mensajes nuevos en los grupos desde la última revisión.")
  if (d.leftGroups) parts.push(`(Hay ${d.leftGroups} grupos más con mensajes nuevos; quedan para la siguiente revisión.)`)
  parts.push(d.totalPending
    ? `Por aprobar en total: *${d.totalPending}*. Para verlos, pídele a Claude: «pasos pendientes».`
    : "No hay pasos por aprobar.")
  parts.push("— Arturo")
  return clip(parts.join("\n\n"), MAX_BODY)
}

// Encola el mensaje directo para una persona (el gateway lo manda).
export async function queueDirect(profileId: string, body: string): Promise<string> {
  const { data, error } = await db().from("agent_wa_outbox").insert({ to_profile_id: profileId, body }).select("id").single()
  if (error) throw new Error(error.message)
  return data.id as string
}

// El cron: un solo análisis, un mensaje por destinatario.
export async function runWatcherDigest(): Promise<{ recipients: number; groups?: number; pending?: number; skipped?: string }> {
  const recipients = await digestRecipients()
  if (!recipients.length) return { recipients: 0, skipped: "nadie tiene activado «Arturo por WhatsApp»" }
  setTrustedProfile(recipients[0].id) // costos de la revisión a nombre del primero
  const digest = await buildDigest(recipients[0].id)
  for (const r of recipients) await queueDirect(r.id, digestText(digest, r.name.split(" ")[0] ?? ""))
  return { recipients: recipients.length, groups: digest.outcomes.length, pending: digest.totalPending }
}
