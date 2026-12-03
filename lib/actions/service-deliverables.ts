"use server"

import { requireSessionOrTrusted } from "@/lib/auth/guards"
import { assertActingProfile } from "@/lib/trusted-context"
import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { can } from "@/lib/permissions"
import { computePeriods, todayIso, CADENCE_EVERY, type ScopePeriod, type ScopePeriodRule } from "@/lib/utils/scope-periods"
import type { ServiceOffer, ProjectServiceOffer, ProjectDeliverablePeriod, ProjectCustomDeliverable, DeliverableCadence } from "@/lib/types"

// Tracks contracted scope per project — what the client is owed vs. what's
// actually shipped, per service offer attached to the project. Deliberately
// separate from the internal task/deliverable system (tasks.requires_deliverable,
// the `deliverables` table, task_set_tasks): this is about what the client
// tangibly receives (a finished video, a delivered report, a meeting held),
// not internal work artifacts. Purely internal tooling — nothing here is
// ever exposed to a client; there is no portal/share page involved.
//
// Permission model (see docs/agent-guides/entregables-de-servicio.md):
//  - Attach/detach an offer, edit a period's expected quantity: admin/subadmin only
//    — a scope/contract decision, not day-to-day operations.
//  - Mark units as fulfilled: admin/subadmin, or an employee with manage_tasks
//    — the same people who already touch day-to-day task progress.
//  - View the card at all: gated by the view_service_deliverables permission
//    (defaults to true for everyone, but is a real per-person override an
//    admin can turn off — see lib/permissions.ts).

// actingProfileId is set only by the MCP server (no cookies/session there)
// — same pattern as tasks.ts/projects.ts/services.ts.
async function requireProfile(actingProfileId?: string) {
  if (actingProfileId) {
    const admin = createAdminClient()
    const { data: profile } = await admin.from("profiles").select("id, role, permissions").eq("id", actingProfileId).single()
    if (!profile) throw new Error("Profile not found")
    return profile
  }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const { data: profile } = await supabase
    .from("profiles")
    .select("id, role, permissions")
    .eq("id", user.id)
    .single()
  if (!profile) throw new Error("Profile not found")
  return profile
}

function isAdminOrSubadmin(role: string) {
  return role === "admin" || role === "subadmin"
}

function revalidateProject(projectId: string) {
  revalidatePath(`/projects/${projectId}`)
}

// ============================================================
// OFFERS ATTACHED TO A PROJECT
// ============================================================

export async function getAvailableServiceOffers(): Promise<Pick<ServiceOffer, "id" | "category" | "name" | "deliverables">[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("service_offers")
    .select("id, category, name, deliverables")
    .eq("status", "active")
    .order("category")
    .order("name")
  if (error) throw error
  return data ?? []
}

export async function getProjectServiceOffers(projectId: string): Promise<ProjectServiceOffer[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("project_service_offers")
    .select("*, service_offer:service_offers(*)")
    .eq("project_id", projectId)
    .order("created_at")
  if (error) throw error
  return (data ?? []) as ProjectServiceOffer[]
}

export async function attachServiceOfferToProject(projectId: string, offerId: string, actingProfileId?: string): Promise<void> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")

  const admin = createAdminClient()
  // Si la oferta ya estuvo en el proyecto (se quitó por error y se vuelve a
  // agregar), sigue contando desde su primer periodo: así no se pierden los
  // periodos pasados. El historial de una oferta quitada se conserva.
  const { data: prev } = await admin.from("project_deliverable_periods")
    .select("period_start").eq("project_id", projectId).eq("service_offer_id", offerId)
    .neq("period_label", "Único").order("period_start").limit(1)
  const startsOn = (prev?.[0]?.period_start as string | undefined) ?? null
  const row: Record<string, unknown> = { project_id: projectId, service_offer_id: offerId, added_by: profile.id }
  let { error } = await admin.from("project_service_offers").insert(startsOn ? { ...row, starts_on: startsOn } : row)
  // Sin la migración 133 todavía: se adjunta igual, contando desde hoy.
  if (error && startsOn && /starts_on/.test(error.message)) ({ error } = await admin.from("project_service_offers").insert(row))
  if (error) throw error
  revalidateProject(projectId)
}

export async function detachServiceOfferFromProject(projectId: string, offerId: string, actingProfileId?: string): Promise<void> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")

  const admin = createAdminClient()
  // Existing project_deliverable_periods rows are left in place (historical
  // record of what was tracked while the offer was attached) — only the
  // attachment itself is removed, and no new periods get generated for it
  // going forward.
  const { error } = await admin
    .from("project_service_offers")
    .delete()
    .eq("project_id", projectId)
    .eq("service_offer_id", offerId)
  if (error) throw error
  revalidateProject(projectId)
}

// ============================================================
// CUSTOM DELIVERABLES — a one-off entregable for a project whose scope
// isn't common enough to formalize as a reusable Servicios offer. Not tied
// to any catalog offer; otherwise generates periods the exact same way.
// ============================================================

export async function getProjectCustomDeliverables(projectId: string): Promise<ProjectCustomDeliverable[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("project_custom_deliverables")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at")
  if (error) throw error
  return (data ?? []) as ProjectCustomDeliverable[]
}

export async function addCustomDeliverable(
  projectId: string,
  text: string,
  cadence: DeliverableCadence,
  quantity: number | null,
  actingProfileId?: string,
): Promise<ProjectCustomDeliverable> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")
  const trimmed = text.trim()
  if (!trimmed) throw new Error("El entregable necesita un texto")

  const admin = createAdminClient()
  const { data, error } = await admin
    .from("project_custom_deliverables")
    .insert({ project_id: projectId, text: trimmed, cadence, quantity, created_by: profile.id })
    .select()
    .single()
  if (error) throw error
  revalidateProject(projectId)
  return data as ProjectCustomDeliverable
}

export async function deleteCustomDeliverable(customDeliverableId: string, projectId: string, actingProfileId?: string, purgeUnfulfilled = false): Promise<void> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")

  const admin = createAdminClient()
  // Its already-generated periods are left in place as history, same as
  // detaching a catalog offer — only the definition (and future
  // generation) stops.
  const { error } = await admin
    .from("project_custom_deliverables")
    .delete()
    .eq("id", customDeliverableId)
    .eq("project_id", projectId)
  if (error) throw error
  // Duplicados / cargados por error: también se borran sus filas sin avance
  // (lo que sí se entregó se queda como historial).
  if (purgeUnfulfilled) {
    await admin.from("project_deliverable_periods").delete()
      .eq("project_id", projectId).eq("deliverable_key", customDeliverableId).eq("fulfilled_quantity", 0)
  }
  revalidateProject(projectId)
}

// Borra del historial una línea que ya no está en ninguna oferta ni es propia
// del proyecto (p. ej. una versión vieja que duplica a la vigente). Solo
// filas de esa línea en este proyecto; nunca las de una línea vigente.
export async function deleteRemovedLineHistory(projectId: string, deliverableKey: string, actingProfileId?: string): Promise<void> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")
  const admin = createAdminClient()
  const [{ data: attached }, { data: custom }] = await Promise.all([
    admin.from("project_service_offers").select("service_offer:service_offers(deliverables)").eq("project_id", projectId),
    admin.from("project_custom_deliverables").select("id").eq("project_id", projectId),
  ])
  const liveKeys = new Set<string>([
    ...((custom ?? []) as { id: string }[]).map((c) => c.id),
    ...((attached ?? []) as unknown as { service_offer: { deliverables: { id: string }[] } | null }[])
      .flatMap((a) => a.service_offer?.deliverables ?? []).map((d) => d.id),
  ])
  if (liveKeys.has(deliverableKey)) throw new Error("Ese entregable sigue en el alcance del proyecto; no se borra del historial.")
  const { error } = await admin.from("project_deliverable_periods").delete().eq("project_id", projectId).eq("deliverable_key", deliverableKey)
  if (error) throw error
  revalidateProject(projectId)
}

// ============================================================
// PERIODS — por proyecto (no calendario), con historial
// ============================================================

export interface ScopeLine {
  key: string
  offerId: string | null
  offerName: string | null
  customId: string | null
  // La línea ya no está en la oferta: solo se muestra en periodos pasados.
  removed?: boolean
  // Texto de control (corto) y el de venta completo (solo para hover).
  text: string
  fullText: string
  cadence: DeliverableCadence
  quantity: number | null
}

export interface ScopeOverview {
  rule: ScopePeriodRule
  ruleIsDefault: boolean
  hasCycles: boolean
  // Periodos desde que hay alcance, del más viejo al actual (máx. 12).
  periods: (ScopePeriod & { isCurrent: boolean })[]
  lines: ScopeLine[]
  // Filas de todos los periodos listados + hitos únicos.
  rows: ProjectDeliverablePeriod[]
  // Inicio del periodo enfocado (opts.focusDate), si se pidió uno.
  focusStart: string | null
}

const MAX_PERIODS = 12

// Regla efectiva: la guardada, o automática (ciclos si el proyecto los
// tiene; si no, mensual desde su fecha de inicio).
function resolveRule(
  project: { scope_period_mode: string | null; scope_period_anchor: string | null; scope_period_weeks: number | null; start_date: string | null; created_at: string },
  hasCycles: boolean,
): { rule: ScopePeriodRule; isDefault: boolean } {
  const fallbackAnchor = project.start_date ?? project.created_at.slice(0, 10)
  if (project.scope_period_mode) {
    return {
      isDefault: false,
      rule: {
        mode: project.scope_period_mode as ScopePeriodRule["mode"],
        anchor: project.scope_period_anchor ?? fallbackAnchor,
        weeks: project.scope_period_weeks,
      },
    }
  }
  return { isDefault: true, rule: hasCycles ? { mode: "cycles", anchor: null, weeks: null } : { mode: "monthly", anchor: fallbackAnchor, weeks: null } }
}

// Genera (perezosamente) las filas de cada periodo desde que cada línea
// entró al proyecto hasta el periodo actual, y regresa todo para el
// historial. Filas en 0 que ya no caen en la cuadrícula de periodos (ej.
// se cambió la regla) se borran; las que tienen algo marcado se conservan.
// opts.focusDate: ver el periodo que contiene esa fecha (p. ej. el ciclo
// elegido en el historial), aunque sea anterior a los 12 visibles.
// opts.backfill: registrar en ese periodo los entregables que no tenía porque
// su oferta/entregable se agregó después (solo admin/subadmin).
export async function getScopeOverview(projectId: string, actingProfileId?: string, opts?: { focusDate?: string; backfill?: boolean }): Promise<ScopeOverview> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!can(profile, "view_service_deliverables")) throw new Error("Permission denied")
  const focusDate = opts?.focusDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.focusDate) ? opts.focusDate : null
  const backfill = !!opts?.backfill && !!focusDate
  if (backfill && !isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")

  // MCP (sin sesión): cliente admin, ya validado el permiso arriba.
  const supabase = actingProfileId ? createAdminClient() : await createClient()
  const { data: projectRow } = await supabase.from("projects").select("*").eq("id", projectId).single()
  if (!projectRow) throw new Error("Project not found")
  const project = projectRow as { scope_period_mode: string | null; scope_period_anchor: string | null; scope_period_weeks: number | null; start_date: string | null; created_at: string }

  // Con el mismo cliente de arriba: getProjectServiceOffers/
  // getProjectCustomDeliverables usan la sesión del navegador, que en el MCP
  // no existe — ahí regresaban vacío y el proyecto parecía no tener alcance.
  const [{ data: attachedData, error: attachedErr }, { data: customData, error: customErr }, { data: cycles }, { data: attachRows }] = await Promise.all([
    supabase.from("project_service_offers").select("*, service_offer:service_offers(*)").eq("project_id", projectId).order("created_at"),
    supabase.from("project_custom_deliverables").select("*").eq("project_id", projectId).order("created_at"),
    supabase.from("paid_media_cycles").select("start_date, end_date").eq("project_id", projectId),
    // "*": incluye starts_on si ya corrió la migración 133, sin romper si no.
    supabase.from("project_service_offers").select("*").eq("project_id", projectId),
  ])
  // Primer periodo que ya tiene cada línea: si ya hay historial anterior (se
  // registró a mano, o la oferta se quitó y se volvió a agregar), la línea
  // sigue contando desde ahí y esos periodos no se pierden.
  const { data: existingStarts } = await supabase.from("project_deliverable_periods")
    .select("deliverable_key, period_start").eq("project_id", projectId).neq("period_label", "Único")
  const earliestRow = new Map<string, string>()
  for (const r of (existingStarts ?? []) as { deliverable_key: string; period_start: string }[]) {
    const prev = earliestRow.get(r.deliverable_key)
    if (!prev || r.period_start < prev) earliestRow.set(r.deliverable_key, r.period_start)
  }
  const minDate = (...ds: (string | null | undefined)[]) => ds.filter((d): d is string => !!d).reduce((a, b) => (a < b ? a : b))
  if (attachedErr) throw attachedErr
  if (customErr) throw customErr
  const attached = (attachedData ?? []) as ProjectServiceOffer[]
  const customDeliverables = (customData ?? []) as ProjectCustomDeliverable[]
  const hasCycles = (cycles ?? []).length > 0
  const { rule, isDefault } = resolveRule(project, hasCycles)

  const lines: ScopeLine[] = []
  const since = new Map<string, string>() // desde cuándo cuenta cada línea
  // Desde cuándo cuenta cada oferta: starts_on (migración 133; se fija solo al
  // volver a adjuntar una oferta que ya estuvo) o, si no, el día en que se adjuntó.
  const attachedAt = new Map((attachRows ?? []).map((r) => [
    r.service_offer_id as string,
    ((r as { starts_on?: string | null }).starts_on ?? (r.created_at as string)).slice(0, 10),
  ]))
  for (const row of attached) {
    const offer = row.service_offer
    if (!offer) continue
    for (const d of offer.deliverables) {
      lines.push({
        key: d.id, offerId: offer.id, offerName: offer.name, customId: null,
        text: d.control_text?.trim() || d.text, fullText: d.text, cadence: d.cadence, quantity: d.quantity,
      })
      // Desde que se adjuntó la oferta o desde que se agregó la línea (lo
      // más reciente): una línea nueva no aparece en periodos pasados.
      const attached = attachedAt.get(offer.id) ?? todayIso()
      since.set(d.id, minDate(d.added_at && d.added_at > attached ? d.added_at : attached, earliestRow.get(d.id), backfill && d.cadence === "monthly" ? focusDate : null))
    }
  }
  for (const d of customDeliverables) {
    lines.push({ key: d.id, offerId: null, offerName: null, customId: d.id, text: d.text, fullText: d.text, cadence: d.cadence, quantity: d.quantity })
    since.set(d.id, minDate(d.created_at.slice(0, 10), earliestRow.get(d.id), backfill && d.cadence === "monthly" ? focusDate : null))
  }
  if (lines.length === 0) return { rule, ruleIsDefault: isDefault, hasCycles, periods: [], lines, rows: [], focusStart: null }

  const today = todayIso()
  const earliest = minDate(...since.values(), focusDate)
  const allPeriods = computePeriods(rule, cycles ?? [], earliest, today, 6)
  const currentIdx = Math.max(0, allPeriods.findIndex((p) => p.start <= today && today <= p.end))
  const lastIdx = allPeriods.findIndex((p) => p.start <= today && today <= p.end) >= 0 ? currentIdx : allPeriods.length - 1
  const focusIdx = focusDate ? allPeriods.findIndex((p) => p.start <= focusDate && focusDate <= p.end) : -1
  const focusStart = focusIdx >= 0 ? allPeriods[focusIdx].start : null
  const windowStart = Math.max(0, lastIdx - MAX_PERIODS + 1)
  const visible = allPeriods.slice(focusIdx >= 0 ? Math.min(windowStart, focusIdx) : windowStart, lastIdx + 1)

  const toUpsert: Record<string, unknown>[] = []
  const validStarts = new Map<string, Set<string>>()
  for (const line of lines) {
    if (line.cadence === "continuous") continue
    const base = {
      project_id: projectId,
      service_offer_id: line.offerId,
      deliverable_key: line.key,
      deliverable_text: line.text,
      expected_quantity: line.quantity ?? 1,
    }
    if (line.cadence === "once") {
      toUpsert.push({ ...base, period_start: project.created_at.slice(0, 10), period_label: "Único" })
      continue
    }
    // Cada N periodos: bloques contados desde el periodo en que entró la línea.
    const every = CADENCE_EVERY[line.cadence] ?? 1
    const firstIdx = allPeriods.findIndex((p) => p.end >= since.get(line.key)!)
    if (firstIdx < 0) continue
    const starts = new Set<string>()
    for (let i = firstIdx; i <= lastIdx; i += every) {
      const block = allPeriods.slice(i, i + every)
      const start = block[0].start
      const end = block.length === every ? block[block.length - 1].end : null
      starts.add(start)
      if (!visible.some((p) => p.start === start)) continue
      toUpsert.push({
        ...base, period_start: start, period_end: end,
        period_label: every === 1 ? block[0].label : `${block[0].label.split(" – ")[0]} · ${every} periodos`,
      })
    }
    validStarts.set(line.key, starts)
  }

  const admin = createAdminClient()
  if (toUpsert.length) {
    const upsert = (rows: Record<string, unknown>[]) => admin.from("project_deliverable_periods")
      .upsert(rows, { onConflict: "project_id,deliverable_key,period_start", ignoreDuplicates: true })
    let { error } = await upsert(toUpsert)
    // Sin la migración 102 todavía: sin period_end.
    if (error && /period_end/.test(error.message)) {
      ;({ error } = await upsert(toUpsert.map(({ period_end: _omit, ...r }) => { void _omit; return r })))
    }
    if (error) throw error
  }

  // Todas las filas del proyecto: las de líneas que ya no están en la oferta
  // se conservan en los periodos pasados (el historial no "olvida" lo que sí
  // se entregó), pero no se generan más.
  const { data } = await supabase.from("project_deliverable_periods").select("*").eq("project_id", projectId)
  const currentStart = allPeriods[lastIdx]?.start ?? today
  // Versiones viejas de una línea (la oferta se editó y la línea cambió de id):
  // no se muestran como "ya no está en la oferta", porque duplican a la vigente.
  // - Hitos únicos de una oferta que está adjunta: la oferta como está hoy
  //   define el arranque; sus hitos anteriores son versiones viejas.
  // - Cualquier fila con el mismo texto que una línea vigente que ya tiene
  //   fila en ese mismo periodo.
  const norm = (t: string | null | undefined) => (t ?? "").trim().toLowerCase().replace(/\s+/g, " ")
  const attachedIds = new Set(attached.map((a) => a.service_offer_id))
  const liveTexts = new Set(lines.flatMap((l) => [norm(l.text), norm(l.fullText)]))
  const liveRowAt = new Set(((data ?? []) as ProjectDeliverablePeriod[])
    .filter((r) => lines.some((l) => l.key === r.deliverable_key))
    .flatMap((r) => { const l = lines.find((x) => x.key === r.deliverable_key)!; return [`${norm(l.text)}|${r.period_start}`, `${norm(l.fullText)}|${r.period_start}`] }))
  const superseded = (r: ProjectDeliverablePeriod) => r.period_label === "Único"
    ? (!!r.service_offer_id && attachedIds.has(r.service_offer_id)) || liveTexts.has(norm(r.deliverable_text))
    : liveRowAt.has(`${norm(r.deliverable_text)}|${r.period_start}`)
  for (const r of (data ?? []) as ProjectDeliverablePeriod[]) {
    if (lines.some((l) => l.key === r.deliverable_key)) continue
    if (superseded(r)) continue
    const isOnce = r.period_label === "Único"
    // Solo historial: periodos pasados, y hitos únicos que sí se entregaron.
    if (isOnce ? r.fulfilled_quantity === 0 : r.period_start >= currentStart) continue
    if (!lines.some((l) => l.key === r.deliverable_key && l.removed)) {
      lines.push({ key: r.deliverable_key, offerId: r.service_offer_id, offerName: null, customId: null, removed: true,
        text: r.deliverable_text, fullText: r.deliverable_text, cadence: isOnce ? "once" : "monthly", quantity: r.expected_quantity })
    }
  }
  const rows: ProjectDeliverablePeriod[] = []
  const stale: string[] = []
  for (const r of (data ?? []) as ProjectDeliverablePeriod[]) {
    const line = lines.find((l) => l.key === r.deliverable_key)
    if (!line) continue
    if (line.removed) {
      if (superseded(r)) continue
      const isOnce = r.period_label === "Único"
      if (isOnce ? r.fulfilled_quantity > 0 : r.period_start < currentStart) rows.push(r)
      continue
    }
    if (line.cadence === "once") { rows.push(r); continue }
    if (validStarts.get(r.deliverable_key)?.has(r.period_start)) rows.push(r)
    else if (r.fulfilled_quantity === 0) stale.push(r.id)
  }
  if (stale.length) await admin.from("project_deliverable_periods").delete().in("id", stale)

  // El periodo en curso (y los hitos únicos) siguen a la oferta mientras no
  // se haya entregado nada ni se haya editado a mano: si cambia la cantidad
  // en la oferta, se actualiza aquí. Los periodos pasados no se tocan.
  for (const r of rows) {
    const line = lines.find((l) => l.key === r.deliverable_key)
    if (!line || line.removed) continue
    const isCurrent = line.cadence === "once" || r.period_start >= currentStart
    const target = line.quantity ?? 1
    const manual = (r as { quantity_overridden?: boolean }).quantity_overridden
    if (isCurrent && !manual && r.fulfilled_quantity === 0 && r.expected_quantity !== target) {
      await admin.from("project_deliverable_periods").update({ expected_quantity: target }).eq("id", r.id)
      r.expected_quantity = target
    }
  }

  return {
    rule,
    ruleIsDefault: isDefault,
    hasCycles,
    periods: visible.map((p) => ({ ...p, isCurrent: p.start <= today && today <= p.end })),
    lines,
    rows,
    focusStart,
  }
}

export async function setScopePeriodRule(projectId: string, rule: { mode: ScopePeriodRule["mode"] | null; anchor: string | null; weeks: number | null }): Promise<void> {
  const profile = await requireProfile()
  if (!isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")
  if (rule.mode === "weeks" && !(rule.weeks && rule.weeks > 0)) throw new Error("Indica cada cuántas semanas")
  const admin = createAdminClient()
  const { error } = await admin.from("projects").update({
    scope_period_mode: rule.mode,
    scope_period_anchor: rule.mode === "monthly" || rule.mode === "weeks" ? rule.anchor : null,
    scope_period_weeks: rule.mode === "weeks" ? rule.weeks : null,
  }).eq("id", projectId)
  if (error) throw new Error(error.message)
  revalidateProject(projectId)
}

// Sin tope: si tocaban 3 y se entregaron 4, se registra 4 (sobre-entrega
// visible). Marcar un periodo ya terminado queda como "marcado después".
export async function updateDeliverableFulfilled(periodId: string, fulfilledQuantity: number, projectId: string, actingProfileId?: string): Promise<void> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!isAdminOrSubadmin(profile.role) && !can(profile, "manage_tasks")) throw new Error("Permission denied")

  const admin = createAdminClient()
  const { data: period } = await admin
    .from("project_deliverable_periods")
    .select("period_end")
    .eq("id", periodId)
    .maybeSingle()

  const late = !!period?.period_end && period.period_end < todayIso()
  const base = { fulfilled_quantity: Math.max(0, Math.floor(fulfilledQuantity)), updated_at: new Date().toISOString() }
  let { error } = await admin
    .from("project_deliverable_periods")
    .update({ ...base, fulfilled_at: new Date().toISOString(), ...(late ? { marked_late: true } : {}) })
    .eq("id", periodId)
  // Sin la migración 102 todavía.
  if (error && /fulfilled_at|marked_late/.test(error.message)) {
    ;({ error } = await admin.from("project_deliverable_periods").update(base).eq("id", periodId))
  }
  if (error) throw error
  revalidateProject(projectId)
}

// Option A from the design discussion: editing a period's text only affects
// THIS period, same as expected_quantity already did — it does NOT create a
// persistent override that future periods inherit. The next time this
// deliverable's period regenerates, it pulls the text fresh from its source
// (the offer's deliverable line, or the custom deliverable definition)
// again. Kept deliberately consistent with how expected_quantity already
// behaved, rather than introducing a second, different override model.
export async function updatePeriodText(periodId: string, text: string, projectId: string, actingProfileId?: string): Promise<void> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")
  const trimmed = text.trim()
  if (!trimmed) throw new Error("El texto no puede quedar vacío")

  const admin = createAdminClient()
  let { error } = await admin
    .from("project_deliverable_periods")
    .update({ deliverable_text: trimmed, text_overridden: true, updated_at: new Date().toISOString() })
    .eq("id", periodId)
  // Sin la migración 109 todavía.
  if (error && /text_overridden/.test(error.message)) ({ error } = await admin.from("project_deliverable_periods").update({ deliverable_text: trimmed, updated_at: new Date().toISOString() }).eq("id", periodId))
  if (error) throw error
  revalidateProject(projectId)
}

export async function updatePeriodExpectedQuantity(periodId: string, expectedQuantity: number, projectId: string, actingProfileId?: string): Promise<void> {
  assertActingProfile(actingProfileId)
  const profile = await requireProfile(actingProfileId)
  if (!isAdminOrSubadmin(profile.role)) throw new Error("Permission denied")
  if (expectedQuantity < 0) throw new Error("La cantidad no puede ser negativa")

  const admin = createAdminClient()
  let { error } = await admin
    .from("project_deliverable_periods")
    .update({ expected_quantity: expectedQuantity, quantity_overridden: true, updated_at: new Date().toISOString() })
    .eq("id", periodId)
  // Sin la migración 109 todavía.
  if (error && /quantity_overridden/.test(error.message)) ({ error } = await admin.from("project_deliverable_periods").update({ expected_quantity: expectedQuantity, updated_at: new Date().toISOString() }).eq("id", periodId))
  if (error) throw error
  revalidateProject(projectId)
}
