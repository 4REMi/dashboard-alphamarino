"use server"

import { requireSessionOrTrusted, requireRole } from "@/lib/auth/guards"
import { assertActingProfile } from "@/lib/trusted-context"
import { revalidatePath } from "next/cache"
import { assertNoCycleOverlap } from "@/lib/utils/cycle-overlap"
import type { ProjectSignals } from "@/lib/utils/project-signals"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { fetchAllRows } from "@/lib/supabase/fetch-all"
import { feeRow, isMissingFeeColumns, type FeeCurrency } from "@/lib/finance/project-fee"
import { notify } from "@/lib/notifications/notify"
import { can } from "@/lib/permissions"
import { attachServiceOfferToProject, addCustomDeliverable } from "@/lib/actions/service-deliverables"
import type { ProjectStatus, PhaseStatus, CampaignStatus, Profile, ProjectLogCategory, CycleChannelRow, DeliverableCadence } from "@/lib/types"
import type { SupabaseClient } from "@supabase/supabase-js"
import { suspendedProfileIds } from "@/lib/suspension"

const feeCurrencyFrom = (fd: FormData): FeeCurrency => (fd.get("monthly_fee_currency") === "MXN" ? "MXN" : "USD")

// Builds position_id → [profile_ids] from a project's current members, so
// template tasks/re-assignment can resolve default_position_id → assignee.
async function buildPositionToMembers(supabase: SupabaseClient, projectId: string) {
  const { data } = await supabase
    .from("project_members")
    .select("profile_id, profile:profiles(position_id)")
    .eq("project_id", projectId)
  const suspended = await suspendedProfileIds()

  const positionToMembers = new Map<string, string[]>()
  for (const m of data ?? []) {
    if (suspended.has(m.profile_id)) continue // nada nuevo para quien no puede entrar
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const posId = (m.profile as any)?.position_id as string | null
    if (posId) {
      const list = positionToMembers.get(posId) ?? []
      list.push(m.profile_id)
      positionToMembers.set(posId, list)
    }
  }
  return positionToMembers
}

function resolveAssignment(
  positionToMembers: Map<string, string[]>,
  positionId: string | null
): { assignee_id: string | null; position_id: string | null; assignment_flag: "no_match" | "multi" | null } {
  if (!positionId) return { assignee_id: null, position_id: null, assignment_flag: null }
  const matches = positionToMembers.get(positionId) ?? []
  if (matches.length === 1) return { assignee_id: matches[0], position_id: positionId, assignment_flag: null }
  if (matches.length === 0) return { assignee_id: null, position_id: positionId, assignment_flag: "no_match" }
  return { assignee_id: null, position_id: positionId, assignment_flag: "multi" }
}

// Resolves a template task's target puestos into real profile ids for THIS
// project's current roster — union of everyone holding any of those
// positions (unlike resolveAssignment, multiple matches are fine here, we
// want to notify all of them, not pick one owner). If the template targeted
// specific puestos but none of them matched anyone on this project, falls
// back to null (broadcast to the whole team) rather than silently pinging
// no one — better to over-notify than to lose a completion nobody hears
// about.
function resolvePingRecipients(
  positionToMembers: Map<string, string[]>,
  pingPositionIds: string[] | null
): string[] | null {
  if (!pingPositionIds || pingPositionIds.length === 0) return null
  const recipients = new Set<string>()
  for (const posId of pingPositionIds) {
    for (const profileId of positionToMembers.get(posId) ?? []) recipients.add(profileId)
  }
  return recipients.size > 0 ? Array.from(recipients) : null
}

// Fills in assignee_id for tasks left unassigned (assignment_flag "no_match")
// because no project member had a matching position yet. Non-destructive —
// only touches tasks that are still unassigned. Called after a member joins
// the project so newly-matched tasks get picked up without re-applying (and
// wiping) the whole phase set.
export async function reassignUnassignedTasks(projectId: string) {
  await requireSessionOrTrusted()
  const supabase = createAdminClient()
  const positionToMembers = await buildPositionToMembers(supabase, projectId)
  if (positionToMembers.size === 0) return

  const { data: tasks } = await supabase
    .from("tasks")
    .select("id, position_id")
    .eq("project_id", projectId)
    .is("assignee_id", null)
    .not("position_id", "is", null)

  for (const task of tasks ?? []) {
    const resolved = resolveAssignment(positionToMembers, task.position_id)
    if (resolved.assignee_id) {
      await supabase.from("tasks").update({ assignee_id: resolved.assignee_id, assignment_flag: null }).eq("id", task.id)
    } else if (resolved.assignment_flag !== "no_match") {
      // now ambiguous ("multi") instead of unmatched — record that, no assignee change
      await supabase.from("tasks").update({ assignment_flag: resolved.assignment_flag }).eq("id", task.id)
    }
  }

  revalidatePath(`/projects/${projectId}`)
}

// Helper: copy task set tasks to a project for each phase that has a default_task_set_id.
// Resolves default_position_id → project member with that position (snapshot at creation time).
async function copyTaskSetsToProject(
  supabase: SupabaseClient,
  templatePhases: Array<{ default_task_set_id: string | null }>,
  projectId: string,
  phaseIdByTaskSetId: Record<string, string> = {},
  notifyTeam = true,
) {
  try {
    const taskSetIds = templatePhases
      .map((p) => p.default_task_set_id)
      .filter((id): id is string => !!id)

    if (taskSetIds.length === 0) return

    const [taskSetsRes, positionToMembers] = await Promise.all([
      supabase
        .from("task_sets")
        .select("id, tasks:task_set_tasks(*, checklist_items:task_set_checklist_items(id, text, is_blocking, item_order))")
        .in("id", taskSetIds),
      buildPositionToMembers(supabase, projectId),
    ])

    if (!taskSetsRes.data || taskSetsRes.data.length === 0) return

    const tasksToInsert = taskSetsRes.data.flatMap((ts) =>
      ((ts.tasks ?? []) as Array<{
        id: string; title: string; description: string | null; priority: string
        task_order: number; is_urgent: boolean; requires_deliverable: boolean; deliverable_instructions: string | null
        default_position_id: string | null
        is_pinged: boolean; ping_position_ids: string[] | null
        checklist_items: Array<{ id: string; text: string; is_blocking: boolean; item_order: number }> | null
      }>)
        .sort((a, b) => a.task_order - b.task_order)
        .map((t, j) => ({
          project_id: projectId,
          title: t.title,
          description: t.description,
          priority: t.priority,
          status: "Todo",
          // The template's own Ping default — puestos resolve against THIS
          // project's actual roster (resolvePingRecipients), never the
          // unrelated is_urgent field.
          is_pinged: t.is_pinged ?? false,
          ping_recipient_ids: resolvePingRecipients(positionToMembers, t.ping_position_ids ?? null),
          requires_deliverable: t.requires_deliverable ?? false,
          deliverable_instructions: t.deliverable_instructions ?? null,
          task_order: j,
          phase_id: phaseIdByTaskSetId[ts.id] ?? null,
          task_set_task_id: t.id,
          sop_id: null,
          ...resolveAssignment(positionToMembers, t.default_position_id ?? null),
          _checklist_items: t.checklist_items ?? [],
        }))
    )

    if (tasksToInsert.length > 0) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: insertedTasks } = await supabase
        .from("tasks")
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .insert(tasksToInsert.map(({ _checklist_items: _c, ...rest }) => rest) as any[])
        .select("id, task_set_task_id, assignee_id")

      // One notification per assignee for the whole batch, not one per task
      // — applying a phase set can auto-assign dozens of tasks by position
      // in a single shot, and nobody needs a flood of individual "task
      // assigned" pings for that. See NOTIFICATION_EVENTS.project_phase_tasks_assigned.
      if (notifyTeam && insertedTasks && insertedTasks.length > 0) {
        const countByAssignee = new Map<string, number>()
        for (const t of insertedTasks) {
          if (!t.assignee_id) continue
          countByAssignee.set(t.assignee_id, (countByAssignee.get(t.assignee_id) ?? 0) + 1)
        }
        if (countByAssignee.size > 0) {
          const { data: proj } = await supabase.from("projects").select("name").eq("id", projectId).single()
          const projectName = proj?.name ?? "el proyecto"
          await Promise.all(
            Array.from(countByAssignee.entries()).map(([assigneeId, taskCount]) =>
              notify(assigneeId, "project_phase_tasks_assigned", { projectName, taskCount })
            )
          )
        }
      }

      if (insertedTasks && insertedTasks.length > 0) {
        const templateMap = new Map(
          tasksToInsert.map((t) => [t.task_set_task_id, t._checklist_items])
        )
        const checklistToInsert = insertedTasks.flatMap((task) => {
          const items = templateMap.get(task.task_set_task_id) ?? []
          return items.map((item) => ({
            task_id: task.id,
            text: item.text,
            is_blocking: item.is_blocking,
            is_checked: false,
            item_order: item.item_order,
          }))
        })
        if (checklistToInsert.length > 0) {
          await supabase.from("task_checklist_items").insert(checklistToInsert)
        }
      }
    }
  } catch { /* task_sets table may not exist in older deployments */ }
}

// ============================================================
// READ
// ============================================================

// Versión liviana para pickers (ej. "Enviar a proyecto" desde Ad Lab) —
// getProjects() trae joins pesados (tasks, phases, income) que un
// selector de "elige un proyecto" no necesita.
export async function getProjectOptions(): Promise<{ id: string; name: string }[]> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("projects")
    .select("id, name")
    .neq("status", "Archived")
    .order("name", { ascending: true })
  if (error) return []
  return data ?? []
}

export async function getProjects(includeArchived = false) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const now = new Date().toISOString().split("T")[0]

  // Try full query first; fall back to minimal if any join table is missing
  let rawData: Record<string, unknown>[] | null = null

  let fullQuery = supabase
    .from("projects")
    .select(`
      *,
      customer:customers(id, name, company),
      project_type:project_types(id, name, color, icon),
      members:project_members(profile:profiles(id, full_name, avatar_url)),
      tasks(id, title, status, due_date, phase_id, task_order, is_personal),
      phases:project_phases(id, name, status, phase_order),
      income(amount)
    `)
    .order("created_at", { ascending: false })

  if (!includeArchived) {
    fullQuery = fullQuery.neq("status", "Archived")
  }

  const { data: fullData, error: fullError } = await fullQuery

  if (!fullError) {
    rawData = fullData ?? []
  } else {
    // Fallback: minimal query without optional joins
    let minQuery = supabase
      .from("projects")
      .select(`
        *,
        customer:customers(id, name, company),
        members:project_members(profile:profiles(id, full_name, avatar_url)),
        tasks(id, status, due_date, is_personal)
      `)
      .order("created_at", { ascending: false })
    if (!includeArchived) {
      minQuery = minQuery.neq("status", "Archived")
    }
    const { data: minimal, error: minError } = await minQuery
    if (minError) throw minError
    rawData = (minimal ?? []).map((p) => ({ ...p, project_type: null, phases: [] }))
  }

  // Fetch latest activity dates from logs, tasks, phases, and pending-client-
  // changes signals — all scoped to just the projects being returned (not
  // full-table scans) and run in parallel instead of one after another.
  const projectIds = rawData.map((p) => p.id as string)

  const noData = { data: null } as { data: null }
  const [logsRes, taskDatesRes, phaseDatesRes, assetChangesRes, briefsWithReviewsRes, periodsRes, cyclesRes, draftsRes, manualRes] = projectIds.length === 0
    ? [noData, noData, noData, noData, noData, noData, noData, noData, noData]
    : await Promise.all([
    supabase
      .from("project_log_entries")
      .select("project_id, created_at")
      .in("project_id", projectIds)
      .order("created_at", { ascending: false })
      .then((r) => r, () => ({ data: null })),
    supabase
      .from("tasks")
      .select("project_id, updated_at")
      .in("project_id", projectIds)
      .order("updated_at", { ascending: false })
      .then((r) => r, () => ({ data: null })),
    supabase
      .from("project_phases")
      .select("project_id, updated_at")
      .in("project_id", projectIds)
      .order("updated_at", { ascending: false })
      .then((r) => r, () => ({ data: null })),
    supabase
      .from("creative_assets")
      .select("id, project_id, cycle_id, concept:creative_concepts(name)")
      .in("project_id", projectIds)
      .eq("client_status", "changes_requested")
      .eq("client_visible", true)
      .then((r) => r, () => ({ data: null })),
    supabase
      .from("creative_briefs")
      .select("project_id, concept_id, script_reviews")
      .in("project_id", projectIds)
      .not("script_reviews", "eq", "{}")
      .then((r) => r, () => ({ data: null })),
    // Señales de la tarjeta (ver lib/utils/project-signals.ts).
    supabase
      .from("project_deliverable_periods")
      .select("project_id, deliverable_text, period_start, period_end, period_label, expected_quantity, fulfilled_quantity")
      .in("project_id", projectIds)
      .lte("period_start", now)
      .then((r) => r, () => ({ data: null })),
    supabase
      .from("paid_media_cycles")
      .select("id, project_id, start_date, end_date, is_active, review_pending, next_cycle_id")
      .in("project_id", projectIds)
      .then((r) => r, () => ({ data: null })),
    supabase
      .from("creative_assets")
      .select("id, project_id, cycle_id")
      .in("project_id", projectIds)
      .eq("client_visible", false)
      .then((r) => r, () => ({ data: null })),
    supabase
      .from("manual_campaigns")
      .select("project_id, name, snapshots:manual_campaign_snapshots(as_of)")
      .in("project_id", projectIds)
      .eq("status", "active")
      .then((r) => r, () => ({ data: null })),
  ])

  // Gasto de Meta del ciclo activo de cada proyecto.
  const activeCycles = ((cyclesRes.data ?? []) as { id: string; project_id: string; start_date: string; end_date: string; is_active: boolean; review_pending: boolean | null; next_cycle_id: string | null }[])
  const activeIds = activeCycles.filter((c) => c.is_active).map((c) => c.id)
  const spendByCycle: Record<string, number> = {}
  // Todo lo que depende del primer lote va junto en un solo viaje (antes
  // eran tres esperas en fila: gasto, versiones/ciclos y alcance).
  const [statsRes, revisedRes, assetCycleRes, conceptCycleRes, offerLinksRes, customLinksRes] = await Promise.all([
    activeIds.length ? fetchAllRows<{ cycle_id: string; spend: number }>((from, to) => supabase.from("meta_ad_daily_stats").select("cycle_id, spend").in("cycle_id", activeIds).order("id").range(from, to)).catch(() => ({ data: null })) : Promise.resolve({ data: [] as { cycle_id: string; spend: number }[] }),
    projectIds.length ? supabase.from("creative_assets").select("revises_asset_id").in("project_id", projectIds).not("revises_asset_id", "is", null).then((r) => r, () => ({ data: null })) : Promise.resolve({ data: [] }),
    activeIds.length ? supabase.from("creative_asset_cycles").select("asset_id").in("cycle_id", activeIds).then((r) => r, () => ({ data: null })) : Promise.resolve({ data: [] as { asset_id: string }[] }),
    activeIds.length ? supabase.from("creative_concept_cycles").select("concept_id").in("cycle_id", activeIds).then((r) => r, () => ({ data: null })) : Promise.resolve({ data: [] as { concept_id: string }[] }),
    projectIds.length ? supabase.from("project_service_offers").select("project_id").in("project_id", projectIds).then((r) => r, () => ({ data: null })) : Promise.resolve({ data: [] }),
    projectIds.length ? supabase.from("project_custom_deliverables").select("project_id").in("project_id", projectIds).then((r) => r, () => ({ data: null })) : Promise.resolve({ data: [] }),
  ])
  for (const r of (statsRes.data ?? []) as { cycle_id: string; spend: number }[]) spendByCycle[r.cycle_id] = (spendByCycle[r.cycle_id] ?? 0) + Number(r.spend ?? 0)

  const logMap: Record<string, string> = {}
  for (const l of logsRes.data ?? []) {
    if (!logMap[l.project_id as string]) logMap[l.project_id as string] = l.created_at as string
  }

  const taskActivityMap: Record<string, string> = {}
  for (const t of taskDatesRes.data ?? []) {
    const pid = t.project_id as string
    const d = t.updated_at as string
    if (d && (!taskActivityMap[pid] || d > taskActivityMap[pid])) taskActivityMap[pid] = d
  }

  const phaseActivityMap: Record<string, string> = {}
  for (const ph of phaseDatesRes.data ?? []) {
    const pid = ph.project_id as string
    const d = ph.updated_at as string
    if (d && (!phaseActivityMap[pid] || d > phaseActivityMap[pid])) phaseActivityMap[pid] = d
  }

  // Projects where the client is currently waiting on the team — distinct from
  // "activity" (which tracks work the team did). An asset or script can sit in
  // changes_requested for a while with no further admin activity, so this has
  // to be its own signal rather than folded into inactiveForDays.
  //
  // Solo cuenta lo VIGENTE: versiones que no fueron reemplazadas por una más
  // nueva, y — si el proyecto tiene ciclo activo — solo lo del ciclo activo
  // (antes sumaba la historia completa: v1 ya corregidas y ciclos pasados).
  const activeCycleBy = new Map(activeCycles.filter((c) => c.is_active).map((c) => [c.project_id, c.id]))
  const revisedRows = revisedRes.data, assetCycleRows = assetCycleRes.data, conceptCycleRows = conceptCycleRes.data
  const superseded = new Set(((revisedRows ?? []) as { revises_asset_id: string }[]).map((r) => r.revises_asset_id))
  const inActiveCycle = new Set(((assetCycleRows ?? []) as { asset_id: string }[]).map((r) => r.asset_id))
  const conceptsInActive = new Set(((conceptCycleRows ?? []) as { concept_id: string }[]).map((r) => r.concept_id))
  const isCurrent = (a: { id: string; project_id: string; cycle_id: string | null }) => {
    if (superseded.has(a.id)) return false
    const cyc = activeCycleBy.get(a.project_id)
    return !cyc || inActiveCycle.has(a.id) || a.cycle_id === cyc
  }

  const pendingChangesSet = new Set<string>()
  const changesByProject: Record<string, string[]> = {}
  for (const a of (assetChangesRes.data ?? []) as { id: string; project_id: string; cycle_id: string | null; concept?: unknown }[]) {
    if (!isCurrent(a)) continue
    pendingChangesSet.add(a.project_id)
    const name = (a.concept as { name?: string } | null)?.name ?? "Pieza sin concepto"
    ;(changesByProject[a.project_id] ??= []).push(name)
  }
  const draftsByProject: Record<string, number> = {}
  for (const a of (draftsRes.data ?? []) as { id: string; project_id: string; cycle_id: string | null }[]) {
    if (!isCurrent(a)) continue
    draftsByProject[a.project_id] = (draftsByProject[a.project_id] ?? 0) + 1
  }

  // Entregables: periodo actual = el más reciente que ya empezó. Si el
  // proyecto no tiene entregables recurrentes, se miden sus hitos únicos.
  type PRow = { deliverable_text: string; period_start: string; period_end: string | null; period_label: string; expected_quantity: number; fulfilled_quantity: number }
  const periodsByProject: Record<string, PRow[]> = {}
  for (const r of (periodsRes.data ?? []) as unknown as (PRow & { project_id: string })[]) (periodsByProject[r.project_id] ??= []).push(r)
  const scopeFor = (pid: string): ProjectSignals["scope"] => {
    const all = periodsByProject[pid]
    if (!all?.length) return null
    const sum = (list: PRow[]) => ({
      done: list.reduce((s, r) => s + Math.min(r.fulfilled_quantity, r.expected_quantity), 0),
      expected: list.reduce((s, r) => s + r.expected_quantity, 0),
    })
    const rows = all.filter((r) => r.period_label !== "Único")
    if (!rows.length) {
      const once = all.filter((r) => r.period_label === "Único")
      return { kind: "hitos", label: "Hitos", ...sum(once), timePct: null, day: null, days: null, missing: once.filter((r) => r.fulfilled_quantity < r.expected_quantity).map((r) => r.deliverable_text), prevIncomplete: null }
    }
    const starts = [...new Set(rows.map((r) => r.period_start))].sort().reverse()
    const cur = rows.filter((r) => r.period_start === starts[0])
    const prev = starts[1] ? rows.filter((r) => r.period_start === starts[1]) : []
    const prevSum = sum(prev)
    const end = cur.find((r) => r.period_end)?.period_end ?? null
    const dayMs = 86_400_000
    const days = end ? Math.max(1, Math.round((Date.parse(end) - Date.parse(starts[0])) / dayMs) + 1) : null
    const day = days ? Math.min(days, Math.max(1, Math.round((Date.parse(now) - Date.parse(starts[0])) / dayMs) + 1)) : null
    return {
      kind: "periodo",
      label: cur[0].period_label,
      ...sum(cur),
      timePct: days && day ? day / days : null,
      day, days,
      missing: cur.filter((r) => r.fulfilled_quantity < r.expected_quantity).map((r) => r.deliverable_text),
      prevIncomplete: prev.length && prevSum.done < prevSum.expected ? { label: prev[0].period_label, ...prevSum } : null,
    }
  }
  // ¿Tiene alcance definido? (ofertas o entregables propios), aunque el
  // periodo actual todavía no se haya generado.
  const offerLinks = offerLinksRes.data, customLinks = customLinksRes.data
  const withScope = new Set([...(offerLinks ?? []), ...(customLinks ?? [])].map((r) => (r as { project_id: string }).project_id))

  const staleBefore = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10)
  const staleManualByProject: Record<string, string[]> = {}
  for (const m of (manualRes.data ?? []) as { project_id: string; name: string; snapshots: { as_of: string }[] }[]) {
    const last = (m.snapshots ?? []).map((s) => s.as_of).sort().pop()
    if (!last || last < staleBefore) (staleManualByProject[m.project_id] ??= []).push(m.name)
  }
  const cycleFor = (pid: string): ProjectSignals["cycle"] => {
    const mine = activeCycles.filter((c) => c.project_id === pid)
    if (!mine.length) return null
    const reviewPending = mine.some((c) => !c.is_active && c.review_pending && !c.next_cycle_id)
    const active = mine.find((c) => c.is_active)
    const ref = active ?? [...mine].sort((a, b) => (a.end_date < b.end_date ? 1 : -1))[0]
    if (!active && !reviewPending) return null
    return {
      start: ref.start_date,
      end: ref.end_date,
      daysLeft: Math.round((Date.parse(ref.end_date + "T00:00:00Z") - Date.parse(now + "T00:00:00Z")) / 86_400_000),
      reviewPending,
      metaSpend: active ? spendByCycle[active.id] ?? 0 : null,
      staleManual: staleManualByProject[pid] ?? [],
    }
  }
  for (const b of briefsWithReviewsRes.data ?? []) {
    // Guiones: solo briefs de conceptos del ciclo activo (si lo hay).
    if (activeCycleBy.has(b.project_id as string) && b.concept_id && !conceptsInActive.has(b.concept_id as string)) continue
    const reviews = (b.script_reviews ?? {}) as Record<string, { client_status?: string }>
    if (Object.values(reviews).some((r) => r?.client_status === "changes_requested")) {
      pendingChangesSet.add(b.project_id as string)
    }
  }

  return rawData.map((p) => {
    const tasks = ((p.tasks ?? []) as Array<{ status: string; due_date: string | null; is_personal?: boolean }>)
      .filter((t) => !t.is_personal)
    const phases = (p.phases ?? []) as Array<{ status: string }>

    const hasOverdueTasks = tasks.some(
      (t) => t.status !== "Done" && t.due_date && (t.due_date as string) < now
    )
    const hasBlockedPhase = phases.some((ph) => ph.status === "blocked")

    const pid = p.id as string
    const activityDates: string[] = [p.created_at as string]
    if ((p as any).last_activity_at) activityDates.push((p as any).last_activity_at)
    if (logMap[pid]) activityDates.push(logMap[pid])
    if (taskActivityMap[pid]) activityDates.push(taskActivityMap[pid])
    if (phaseActivityMap[pid]) activityDates.push(phaseActivityMap[pid])
    const lastActivity = activityDates.reduce((a, b) => (a > b ? a : b))
    const inactiveForDays = Math.floor(
      (Date.now() - new Date(lastActivity).getTime()) / (1000 * 60 * 60 * 24)
    )

    const signals: ProjectSignals = {
      scope: scopeFor(pid),
      cycle: cycleFor(pid),
      changesRequested: changesByProject[pid] ?? (pendingChangesSet.has(pid) ? ["Guion"] : []),
      unpublished: draftsByProject[pid] ?? 0,
      overdueTasks: ((p.tasks ?? []) as Array<{ title?: string; status: string; due_date: string | null; is_personal?: boolean }>)
        .filter((t) => !t.is_personal && t.status !== "Done" && t.due_date && t.due_date < now)
        .map((t) => t.title ?? "Tarea"),
      inactiveDays: inactiveForDays,
      hasScope: withScope.has(pid) || !!periodsByProject[pid]?.length,
      isInternal: !!(p as { is_internal?: boolean }).is_internal,
    }

    return {
      ...p,
      signals,
      tasks,
      members: ((p.members ?? []) as Array<{ profile: { id: string; full_name: string; avatar_url: string | null } | null }>)
        .map((m) => m.profile)
        .filter(Boolean),
      attention: {
        hasOverdueTasks,
        hasBlockedPhase,
        hasPendingCycleReport: false,
        hasPendingClientChanges: pendingChangesSet.has(pid),
        inactiveForDays,
      },
    }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any[]
}

export async function getProject(id: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()

  // Try full query; fall back without optional join tables
  let data: Record<string, unknown>

  const { data: fullData, error: fullError } = await supabase
    .from("projects")
    .select(`
      *,
      customer:customers(id, name, company, email, phone),
      project_type:project_types(id, name, description, default_phase_set_id, color, icon),
      tasks(*, assignee:profiles(id, full_name, avatar_url, position), phase:project_phases(id, name, phase_order), sop:sops(id, title, doc_url, video_url), task_set_task:task_set_tasks(sop_id, sop:sops(id, title, doc_url, video_url)), checklist_items:task_checklist_items(id, text, is_blocking, is_checked, item_order)),
      members:project_members(profile:profiles(id, full_name, avatar_url, position, role)),
      phases:project_phases(*)
    `)
    .eq("id", id)
    .single()

  if (fullError) {
    console.error("[getProject] full query error:", fullError.message, fullError.details, fullError.hint)
  }

  if (!fullError) {
    data = fullData as Record<string, unknown>
  } else {
    // Fallback without project_type and project_phases joins
    const { data: minData, error: minError } = await supabase
      .from("projects")
      .select(`
        *,
        customer:customers(id, name, company, email, phone),
        tasks(*, assignee:profiles(id, full_name, avatar_url, position), phase:project_phases(id, name, phase_order)),
        members:project_members(profile:profiles(id, full_name, avatar_url, position, role))
      `)
      .eq("id", id)
      .single()
    if (minError) {
      console.error("[getProject] fallback query error:", minError.message, minError.details, minError.hint)
      throw minError
    }
    data = { ...minData, project_type: null, phases: [] } as Record<string, unknown>
  }

  // Optional hub tables — fetched in parallel, each isolated so a missing
  // table doesn't crash the page or block the other.
  const [paidMediaContext, webProjectContext] = await Promise.all([
    supabase.from("paid_media_context").select("*").eq("project_id", id).maybeSingle()
      .then((r) => r.data, () => null),
    supabase.from("web_project_context").select("*").eq("project_id", id).maybeSingle()
      .then((r) => r.data, () => null),
  ])

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return {
    ...data,
    paid_media_context: paidMediaContext ? [paidMediaContext] : [],
    web_project_context: webProjectContext ? [webProjectContext] : [],
    phases: ((data.phases ?? []) as Array<{ phase_order: number }>)
      .sort((a, b) => a.phase_order - b.phase_order),
    tasks: ((data.tasks ?? []) as Array<{ task_order: number }>)
      .sort((a, b) => (a.task_order ?? 0) - (b.task_order ?? 0)),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any
}

// ============================================================
// PROJECT CRUD
// ============================================================

export async function createProject(
  formData: FormData,
  selectedPhaseSetPhaseIds?: string[],
  selectedMemberIds?: string[],
  actingProfileId?: string,
): Promise<{ id: string }> {
  assertActingProfile(actingProfileId)
  // Get authenticated user before switching to admin client. actingProfileId
  // solo lo pasa el servidor MCP (sin cookies), igual que en tasks.ts.
  let user: { id: string } | null = null
  if (actingProfileId) {
    const { data: prof } = await createAdminClient().from("profiles").select("id").eq("id", actingProfileId).single()
    if (!prof) throw new Error("Not authenticated")
    user = { id: prof.id }
  } else {
    const authClient = await createClient()
    user = (await authClient.auth.getUser()).data.user
  }

  const supabase = createAdminClient()
  const projectTypeId = formData.get("project_type_id") as string

  // Alcance: ofertas del catálogo y/o entregables propios. Obligatorio para
  // quien puede definirlo (admin/subadmin), salvo proyectos internos.
  const parse = <T,>(k: string): T[] => { try { const v = JSON.parse((formData.get(k) as string) || "[]"); return Array.isArray(v) ? v : [] } catch { return [] } }
  const offerIds = parse<string>("offer_ids_json").filter((x) => typeof x === "string")
  const customs = parse<{ text: string; cadence: DeliverableCadence; quantity: number | null }>("custom_deliverables_json").filter((c) => c?.text?.trim())
  const isInternal = formData.get("is_internal") === "true"
  if (user && !isInternal && !offerIds.length && !customs.length) {
    const { data: me } = await supabase.from("profiles").select("role").eq("id", user.id).single()
    if (me?.role === "admin" || me?.role === "subadmin") throw new Error("Define el alcance: elige una oferta, agrega entregables propios o marca el proyecto como interno.")
  }

  // Fee mensual con su moneda (migración 122): monthly_fee siempre en USD.
  const fee = await feeRow(formData.get("monthly_fee") ? Number(formData.get("monthly_fee")) : null, feeCurrencyFrom(formData))
  const insertBase = {
      is_internal: isInternal,
      name: formData.get("name") as string,
      customer_id: (formData.get("customer_id") as string) || null,
      project_type_id: projectTypeId && projectTypeId !== "none" ? projectTypeId : null,
      status: "Active" as ProjectStatus,
      project_value: formData.get("project_value") ? Number(formData.get("project_value")) : null,
      start_date: (formData.get("start_date") as string) || null,
      end_date: (formData.get("end_date") as string) || null,
      description: (formData.get("description") as string) || null,
      brand_brain_id: (formData.get("brand_brain_id") as string) || null,
      paid_media_cycle_start_day: formData.get("paid_media_cycle_start_day")
        ? Number(formData.get("paid_media_cycle_start_day"))
        : null,
  }
  let { data: project, error } = await supabase.from("projects").insert({ ...insertBase, ...fee }).select().single()
  // Sin la migración 122 todavía: fees en USD siguen funcionando.
  if (error && isMissingFeeColumns(error.message) && fee.monthly_fee_currency === "USD") {
    ({ data: project, error } = await supabase.from("projects").insert({ ...insertBase, monthly_fee: fee.monthly_fee }).select().single())
  }
  if (error && isMissingFeeColumns(error.message)) throw new Error("Para guardar el fee en pesos falta correr la migración 122 en Supabase.")

  if (error) throw error
  if (!project) throw new Error("No se pudo crear el proyecto")

  // Add team members BEFORE copying task sets — task assignment resolves
  // default_position_id against project_members at copy time, so members
  // (creator included) must already be in the project or every task
  // template with a position lands unassigned.
  const memberIds = new Set(selectedMemberIds ?? [])
  if (user) memberIds.add(user.id)
  if (memberIds.size > 0) {
    await supabase
      .from("project_members")
      .upsert(
        Array.from(memberIds).map((profile_id) => ({ project_id: project.id, profile_id })),
        { onConflict: "project_id,profile_id", ignoreDuplicates: true }
      )
  }

  // Copy selected phase set phases to project_phases (and their task sets to tasks)
  if (selectedPhaseSetPhaseIds && selectedPhaseSetPhaseIds.length > 0) {
    const { data: templatePhases } = await supabase
      .from("phase_set_phases")
      .select("*")
      .in("id", selectedPhaseSetPhaseIds)
      .order("phase_order")

    if (templatePhases && templatePhases.length > 0) {
      const projectPhases = templatePhases.map((tp, i) => ({
        project_id: project.id,
        name: tp.name,
        description: tp.description,
        phase_order: i,
      }))
      const { data: createdPhases } = await supabase.from("project_phases").insert(projectPhases).select()
      const phaseIdByTaskSetId: Record<string, string> = {}
      templatePhases.forEach((tp, i) => {
        if (tp.default_task_set_id && createdPhases?.[i]) {
          phaseIdByTaskSetId[tp.default_task_set_id] = createdPhases[i].id
        }
      })
      await copyTaskSetsToProject(supabase, templatePhases, project.id, phaseIdByTaskSetId)
    }
  }

  if (user && !isInternal) {
    for (const id of offerIds) await attachServiceOfferToProject(project.id, id, user.id)
    for (const c of customs) await addCustomDeliverable(project.id, c.text.trim(), c.cadence, c.quantity ?? null, user.id)
  }

  revalidatePath("/projects")
  return project
}

export async function importPhasesToProject(
  projectId: string,
  phaseSetPhaseIds: string[],
  afterPhaseId: string | null,  // null = prepend, "end" = append, else insert after that phase
  notifyTeam = true,
) {
  await requireRole(["admin", "subadmin"])
  const supabase = createAdminClient()

  // Fetch selected template phases
  const { data: templatePhases, error } = await supabase
    .from("phase_set_phases")
    .select("*")
    .in("id", phaseSetPhaseIds)
    .order("phase_order")
  if (error) throw error
  if (!templatePhases || templatePhases.length === 0) throw new Error("No se encontraron las fases seleccionadas")

  // Fetch current project phases to determine insertion point & reorder
  const { data: existing } = await supabase
    .from("project_phases")
    .select("id, phase_order")
    .eq("project_id", projectId)
    .order("phase_order")
  const existingPhases = existing ?? []

  // Determine insertion index in the existing list
  let insertAfterIndex = existingPhases.length - 1 // default: end
  if (afterPhaseId === null) {
    insertAfterIndex = -1 // prepend
  } else if (afterPhaseId !== "end") {
    const idx = existingPhases.findIndex((p) => p.id === afterPhaseId)
    if (idx !== -1) insertAfterIndex = idx
  }

  // Build new ordered list of IDs: existing ids with new ones spliced in
  const existingIds = existingPhases.map((p) => p.id)
  const newPhaseInserts = templatePhases.map((tp) => ({
    project_id: projectId,
    name: tp.name,
    description: tp.description,
    phase_order: 0, // will be set after
    default_task_set_id: tp.default_task_set_id, // temp for task copy
  }))

  // Insert new project_phases
  const { data: createdPhases, error: insertErr } = await supabase
    .from("project_phases")
    .insert(newPhaseInserts.map(({ default_task_set_id: _dt, ...rest }) => rest))
    .select()
  if (insertErr) throw insertErr

  // Splice new phase IDs into the ordered list and reassign phase_order
  const newIds = (createdPhases ?? []).map((p: { id: string }) => p.id)
  const merged = [
    ...existingIds.slice(0, insertAfterIndex + 1),
    ...newIds,
    ...existingIds.slice(insertAfterIndex + 1),
  ]
  await Promise.all(
    merged.map((id, i) => supabase.from("project_phases").update({ phase_order: i }).eq("id", id))
  )

  // Copy task sets for inserted phases
  const phaseIdByTaskSetId: Record<string, string> = {}
  templatePhases.forEach((tp, i) => {
    const created = createdPhases?.[i]
    if (tp.default_task_set_id && created) {
      phaseIdByTaskSetId[tp.default_task_set_id] = created.id
    }
  })
  await copyTaskSetsToProject(supabase, templatePhases, projectId, phaseIdByTaskSetId, notifyTeam)

  revalidatePath(`/projects/${projectId}`)
}

export async function applyPhaseSetToProject(projectId: string, phaseSetId: string, notifyTeam = true) {
  await requireRole(["admin", "subadmin"])
  const supabase = createAdminClient()

  // Get phases from the phase set
  const { data: templatePhases, error } = await supabase
    .from("phase_set_phases")
    .select("*")
    .eq("phase_set_id", phaseSetId)
    .order("phase_order")

  if (error) throw error
  if (!templatePhases || templatePhases.length === 0) throw new Error("El phase set no tiene fases")

  // Delete existing tasks and phases (clean slate before re-applying)
  await supabase.from("tasks").delete().eq("project_id", projectId)
  await supabase.from("project_phases").delete().eq("project_id", projectId)

  // Insert new phases
  const projectPhases = templatePhases.map((tp, i) => ({
    project_id: projectId,
    name: tp.name,
    description: tp.description,
    phase_order: i,
  }))
  const { data: createdPhases, error: insertError } = await supabase.from("project_phases").insert(projectPhases).select()
  if (insertError) throw insertError

  // Build task_set_id → project_phase.id mapping so tasks get linked to their phase
  const phaseIdByTaskSetId: Record<string, string> = {}
  templatePhases.forEach((tp, i) => {
    if (tp.default_task_set_id && createdPhases?.[i]) {
      phaseIdByTaskSetId[tp.default_task_set_id] = createdPhases[i].id
    }
  })

  // Copy tasks from each phase's default task set
  await copyTaskSetsToProject(supabase, templatePhases, projectId, phaseIdByTaskSetId, notifyTeam)

  revalidatePath(`/projects/${projectId}`)
}

export async function updateProject(id: string, formData: FormData) {
  await requireRole(["admin", "subadmin"])
  const supabase = createAdminClient()
  const projectTypeId = formData.get("project_type_id") as string

  const statusValue = formData.get("status") as string | null

  // Valor y fee solo se tocan si vienen en el formulario: quien no tiene
  // permiso de finanzas no los ve, y antes al guardar se borraban.
  const fee = formData.has("monthly_fee")
    ? await feeRow(formData.get("monthly_fee") ? Number(formData.get("monthly_fee")) : null, feeCurrencyFrom(formData))
    : null
  const updateBase = {
      name: formData.get("name") as string,
      customer_id: (formData.get("customer_id") as string) || null,
      project_type_id: projectTypeId && projectTypeId !== "none" ? projectTypeId : null,
      ...(statusValue ? { status: statusValue as ProjectStatus } : {}),
      ...(formData.has("project_value")
        ? { project_value: formData.get("project_value") ? Number(formData.get("project_value")) : null }
        : {}),
      start_date: (formData.get("start_date") as string) || null,
      end_date: (formData.get("end_date") as string) || null,
      description: (formData.get("description") as string) || null,
      brand_brain_id: (formData.get("brand_brain_id") as string) || null,
      ...(formData.has("paid_media_cycle_start_day")
        ? {
            paid_media_cycle_start_day: formData.get("paid_media_cycle_start_day")
              ? Number(formData.get("paid_media_cycle_start_day"))
              : null,
          }
        : {}),
  }
  let { error } = await supabase.from("projects").update({ ...updateBase, ...(fee ?? {}) }).eq("id", id)
  // Sin la migración 122 todavía: fees en USD siguen funcionando.
  if (error && fee && isMissingFeeColumns(error.message) && fee.monthly_fee_currency === "USD") {
    ({ error } = await supabase.from("projects").update({ ...updateBase, monthly_fee: fee.monthly_fee }).eq("id", id))
  }
  if (error && isMissingFeeColumns(error.message)) throw new Error("Para guardar el fee en pesos falta correr la migración 122 en Supabase.")

  if (error) throw error
  revalidatePath("/projects")
  revalidatePath(`/projects/${id}`)
}

// Server actions exportadas = endpoints públicos: cada una verifica sesión y
// rol en el servidor (antes usaban el cliente admin sin revisar nada y
// cualquiera podía archivar o borrar un proyecto llamándolas directo).
// Mismos roles que muestra la UI (components/projects/project-actions.tsx):
// eliminar → solo admin; completar/archivar/reactivar → admin o subadmin.
async function requireProjectRole(allowed: ("admin" | "subadmin")[]) {
  const authClient = await createClient()
  const { data: { user } } = await authClient.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const { data: me } = await createAdminClient().from("profiles").select("role").eq("id", user.id).single()
  if (!me || !allowed.includes(me.role)) throw new Error("Permission denied")
}

async function setProjectStatus(id: string, status: ProjectStatus) {
  await requireProjectRole(["admin", "subadmin"])
  const { error } = await createAdminClient().from("projects").update({ status }).eq("id", id)
  if (error) throw error
  revalidatePath("/projects")
  revalidatePath(`/projects/${id}`)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ProjectDeletionSummary {
  name: string
  tasks: number
  phases: number
  concepts: number
  creatives: number
  briefs: number
  logEntries: number
  files: number
  income: number
}

// Lo que se pierde al eliminar (para el aviso de confirmación). Solo admin.
export async function getProjectDeletionSummary(id: string): Promise<ProjectDeletionSummary> {
  await requireProjectRole(["admin"])
  if (!UUID_RE.test(id)) throw new Error("Proyecto inválido")
  const admin = createAdminClient()
  const { data: project } = await admin.from("projects").select("name").eq("id", id).single()
  if (!project) throw new Error("Proyecto no encontrado")
  const count = async (table: string) => {
    const { count: n } = await admin.from(table).select("id", { count: "exact", head: true }).eq("project_id", id)
    return n ?? 0
  }
  const [tasks, phases, concepts, creatives, briefs, logEntries, income, files] = await Promise.all([
    count("tasks"), count("project_phases"), count("creative_concepts"), count("creative_assets"),
    count("creative_briefs"), count("project_log_entries"), count("income"),
    Promise.all(PROJECT_BUCKETS.map((b) => listStorageFolder(b, id))).then((r) => r.flat().length),
  ])
  return { name: project.name, tasks, phases, concepts, creatives, briefs, logEntries, files, income }
}

// Buckets donde cada proyecto guarda sus archivos bajo la carpeta "<projectId>/"
// (creativos + miniaturas; imágenes de la bitácora).
const PROJECT_BUCKETS = ["creative-assets", "project-log"] as const

// Lista recursivamente todos los archivos bajo "<projectId>/" de un bucket.
async function listStorageFolder(bucket: string, projectId: string): Promise<string[]> {
  if (!UUID_RE.test(projectId)) return [] // nunca listar la raíz del bucket
  const storage = createAdminClient().storage.from(bucket)
  const out: string[] = []
  const queue = [projectId]
  while (queue.length) {
    const prefix = queue.shift()!
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await storage.list(prefix, { limit: 1000, offset })
      if (error || !data?.length) break
      for (const item of data) {
        const path = `${prefix}/${item.name}`
        if (item.id === null) queue.push(path) // carpeta
        else out.push(path)
      }
      if (data.length < 1000) break
    }
  }
  return out
}

export async function deleteProject(id: string) {
  await requireProjectRole(["admin"])
  if (!UUID_RE.test(id)) throw new Error("Proyecto inválido")
  const supabase = createAdminClient()

  // Se listan los archivos ANTES de borrar, y se borran DESPUÉS: si el
  // DELETE falla, el proyecto queda intacto con sus archivos.
  const files = await Promise.all(PROJECT_BUCKETS.map(async (b) => ({ bucket: b, paths: await listStorageFolder(b, id) })))

  // La base borra en cascada tareas, fases, conceptos, creativos, briefs,
  // bitácora, etc.; ingresos, nómina y reportes de bonos se conservan
  // (project_id → NULL).
  const { error } = await supabase.from("projects").delete().eq("id", id)
  if (error) throw error

  for (const { bucket, paths } of files) {
    for (let i = 0; i < paths.length; i += 1000) {
      const { error: rmErr } = await supabase.storage.from(bucket).remove(paths.slice(i, i + 1000))
      if (rmErr) console.error(`[deleteProject] no se pudieron borrar archivos de ${bucket}:`, rmErr.message)
    }
  }

  revalidatePath("/projects")
}

export async function archiveProject(id: string) {
  await setProjectStatus(id, "Archived")
}

export async function unarchiveProject(id: string) {
  await setProjectStatus(id, "Active")
}

export async function completeProject(id: string) {
  await setProjectStatus(id, "Completed")
}

export async function reactivateProject(id: string) {
  await setProjectStatus(id, "Active")
}

// ============================================================
// TEAM
// ============================================================

// Desde el MCP no hay cookies: con actingProfileId (solo válido dentro del
// contexto de confianza del MCP) se usa el cliente admin, y se exige aquí
// mismo que ese perfil sea admin/subadmin — igual que la RLS de project_members
// (migración 016) lo exige a la sesión del navegador.
async function teamClient(actingProfileId?: string) {
  assertActingProfile(actingProfileId)
  await requireSessionOrTrusted()
  if (!actingProfileId) return await createClient()
  const admin = createAdminClient()
  const { data: me } = await admin.from("profiles").select("role").eq("id", actingProfileId).single()
  if (me?.role !== "admin" && me?.role !== "subadmin") throw new Error("Permission denied")
  return admin
}

export async function addProjectMember(projectId: string, profileId: string, actingProfileId?: string) {
  const supabase = await teamClient(actingProfileId)
  const { error } = await supabase
    .from("project_members")
    .insert({ project_id: projectId, profile_id: profileId })
  if (error) throw error

  // Best-effort: pick up any task left unassigned because no member had a
  // matching position yet. Never block adding the member over this.
  try {
    await reassignUnassignedTasks(projectId)
  } catch (e) {
    console.error("reassignUnassignedTasks failed after addProjectMember:", e)
  }

  const { data: project } = await supabase.from("projects").select("name").eq("id", projectId).single()
  if (project) await notify(profileId, "project_member_added", { projectName: project.name })

  revalidatePath(`/projects/${projectId}`)
}

export async function removeProjectMember(projectId: string, profileId: string, actingProfileId?: string) {
  const supabase = await teamClient(actingProfileId)
  const { error } = await supabase
    .from("project_members")
    .delete()
    .eq("project_id", projectId)
    .eq("profile_id", profileId)
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// ============================================================
// PROJECT PHASES
// ============================================================

export async function updateProjectPhaseStatus(
  phaseId: string,
  status: PhaseStatus,
  projectId: string
) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const updates: Record<string, unknown> = { status }
  if (status === "in_progress") updates.started_at = new Date().toISOString()
  if (status === "completed") updates.completed_at = new Date().toISOString()

  const { error } = await supabase
    .from("project_phases")
    .update(updates)
    .eq("id", phaseId)

  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// Borra una fase. Sus tareas: se mueven a otra fase (tasksTo = id), se
// quedan sin fase (null) o se borran ("delete", lo de antes). Admin/subadmin.
export async function deleteProjectPhase(phaseId: string, projectId: string, tasksTo: string | null | "delete" = "delete") {
  const authClient = await createClient()
  const { data: { user } } = await authClient.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const supabase = createAdminClient()
  const { data: me } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (me?.role !== "admin" && me?.role !== "subadmin") throw new Error("Permission denied")
  const { data: phase } = await supabase.from("project_phases").select("id").eq("id", phaseId).eq("project_id", projectId).single()
  if (!phase) throw new Error("Fase no encontrada")
  if (tasksTo === "delete") await supabase.from("tasks").delete().eq("phase_id", phaseId)
  else await supabase.from("tasks").update({ phase_id: tasksTo }).eq("phase_id", phaseId)
  const { error } = await supabase.from("project_phases").delete().eq("id", phaseId)
  if (error) throw error
  // Reordena las que quedan para que la numeración no tenga huecos.
  const { data: rest } = await supabase.from("project_phases").select("id").eq("project_id", projectId).order("phase_order")
  await Promise.all((rest ?? []).map((r, i) => supabase.from("project_phases").update({ phase_order: i }).eq("id", r.id)))
  revalidatePath(`/projects/${projectId}`)
}

// Borrado masivo: cada fase con su propio destino para las tareas (otra
// fase que NO se esté borrando, null = sin fase, "delete"). Admin/subadmin.
export async function deleteProjectPhases(projectId: string, items: { phaseId: string; tasksTo: string | null | "delete" }[]) {
  const authClient = await createClient()
  const { data: { user } } = await authClient.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const supabase = createAdminClient()
  const { data: me } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (me?.role !== "admin" && me?.role !== "subadmin") throw new Error("Permission denied")
  const ids = items.map((i) => i.phaseId)
  const { data: owned } = await supabase.from("project_phases").select("id").eq("project_id", projectId).in("id", ids)
  if ((owned ?? []).length !== ids.length) throw new Error("Alguna fase no pertenece al proyecto")
  if (items.some((i) => i.tasksTo && i.tasksTo !== "delete" && ids.includes(i.tasksTo))) throw new Error("No puedes mover tareas a una fase que también se va a quitar")
  for (const i of items) {
    if (i.tasksTo === "delete") await supabase.from("tasks").delete().eq("phase_id", i.phaseId)
    else await supabase.from("tasks").update({ phase_id: i.tasksTo }).eq("phase_id", i.phaseId)
  }
  const { error } = await supabase.from("project_phases").delete().in("id", ids)
  if (error) throw error
  const { data: rest } = await supabase.from("project_phases").select("id").eq("project_id", projectId).order("phase_order")
  await Promise.all((rest ?? []).map((r, idx) => supabase.from("project_phases").update({ phase_order: idx }).eq("id", r.id)))
  revalidatePath(`/projects/${projectId}`)
}

// Nuevo orden de las fases (ids en el orden deseado). Admin/subadmin.
export async function reorderProjectPhases(projectId: string, orderedIds: string[]) {
  const authClient = await createClient()
  const { data: { user } } = await authClient.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const supabase = createAdminClient()
  const { data: me } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (me?.role !== "admin" && me?.role !== "subadmin") throw new Error("Permission denied")
  await Promise.all(orderedIds.map((id, i) => supabase.from("project_phases").update({ phase_order: i }).eq("id", id).eq("project_id", projectId)))
  revalidatePath(`/projects/${projectId}`)
}

export async function updateProjectPhaseNotes(phaseId: string, notes: string, projectId: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { error } = await supabase
    .from("project_phases")
    .update({ notes })
    .eq("id", phaseId)
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// ============================================================
// PAID MEDIA CONTEXT
// ============================================================

// Reconstruido — ya no captura target_roas/cpa/cpl/leads_per_month ni
// monthly_ad_budget: eran comparados contra un "real" que había que
// teclear a mano (real_spend/roas_real/cpa_real/cpl_real en
// paid_media_cycles), nadie lo llenaba porque duplicaba lo que Meta ya
// sincroniza, y por eso esos tiles siempre se veían vacíos. El objetivo
// ahora es puramente informativo (qué persigue esta cuenta), y la
// vigilancia de threshold real es el terreno del agente (reglas en
// lenguaje natural), no un formulario aparte. Las columnas viejas se
// dejan intactas en la base — no se tocan ni se limpian aquí.
export async function upsertPaidMediaContext(projectId: string, formData: FormData) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const platforms = formData.getAll("platforms") as string[]
  const mainObjective = formData.get("main_objective") as string
  const displayMetrics = formData.getAll("display_metrics") as string[]
  const trendWindow = (formData.get("trend_window") as string) || "previous_day"

  const { error } = await supabase.from("paid_media_context").upsert(
    {
      project_id: projectId,
      platforms,
      main_objective: mainObjective && mainObjective !== "none" ? mainObjective : null,
      // Notas de cuenta: reemplazadas por el contexto fijo de la bitácora; no se tocan.
      ...(formData.has("account_notes") ? { account_notes: (formData.get("account_notes") as string) || null } : {}),
      display_metrics: displayMetrics.length > 0 ? displayMetrics : ["spend", "cost_per_result"],
      trend_window: trendWindow,
    },
    { onConflict: "project_id" }
  )
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// Campañas que NO cuentan en el proyecto. Todo lo demás entra solo. Upsert
// y no update: sin fila de contexto, un update no guardaría nada en silencio.
export async function setExcludedCampaignIds(projectId: string, campaignIds: string[]) {
  await requireRole(["admin", "subadmin"])
  const supabase = await createClient()
  const { error } = await supabase
    .from("paid_media_context")
    .upsert({ project_id: projectId, excluded_campaign_ids: campaignIds }, { onConflict: "project_id" })
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// Override de ventana de tendencia por campaña — vive en el mismo
// paid_media_context como JSONB en vez de una tabla nueva, dado que es
// solo "campaign_id -> ventana" y nunca crece más que el número de
// campañas activas de la cuenta.
export async function setCampaignTrendOverride(projectId: string, campaignId: string, window: string | null) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data: current } = await supabase
    .from("paid_media_context")
    .select("campaign_trend_overrides")
    .eq("project_id", projectId)
    .maybeSingle()

  const overrides = { ...(current?.campaign_trend_overrides ?? {}) } as Record<string, string>
  if (window) overrides[campaignId] = window
  else delete overrides[campaignId]

  const { error } = await supabase
    .from("paid_media_context")
    .update({ campaign_trend_overrides: overrides })
    .eq("project_id", projectId)
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// ============================================================
// PAID MEDIA CYCLES
// ============================================================

export async function getProjectCycles(projectId: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  try {
    const { data, error } = await supabase
      .from("paid_media_cycles")
      .select("*")
      .eq("project_id", projectId)
      .order("start_date", { ascending: false })
    if (error) return []
    return data ?? []
  } catch {
    return []
  }
}

// Suggests a start date for a project's next paid media cycle:
// 1. The project's fixed billing day (paid_media_cycle_start_day), applied to
//    the appropriate month — the month after the previous cycle's start if one
//    exists, otherwise the current month (or next month if that day already
//    passed this month).
// 2. Otherwise, the day after the previous cycle's end_date, if a previous
//    cycle exists.
// 3. Otherwise, today.
export async function suggestNextCycleStartDate(projectId: string): Promise<string> {
  await requireSessionOrTrusted()
  const supabase = await createClient()

  const [{ data: project }, { data: lastCycle }] = await Promise.all([
    supabase.from("projects").select("paid_media_cycle_start_day").eq("id", projectId).maybeSingle(),
    supabase
      .from("paid_media_cycles")
      .select("start_date, end_date")
      .eq("project_id", projectId)
      .order("start_date", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])

  const pad = (n: number) => String(n).padStart(2, "0")
  const startDay = project?.paid_media_cycle_start_day ?? null

  if (startDay) {
    let year: number, month: number // month is 0-indexed, refers to the month the new cycle starts in
    if (lastCycle?.start_date) {
      const prev = new Date(lastCycle.start_date + "T00:00:00")
      year = prev.getFullYear()
      month = prev.getMonth() + 1
    } else {
      const today = new Date()
      year = today.getFullYear()
      month = today.getMonth()
      if (today.getDate() > startDay) month += 1
    }
    if (month > 11) { month -= 12; year += 1 }
    const lastDayOfMonth = new Date(year, month + 1, 0).getDate()
    const day = Math.min(startDay, lastDayOfMonth)
    return `${year}-${pad(month + 1)}-${pad(day)}`
  }

  if (lastCycle?.end_date) {
    const next = new Date(lastCycle.end_date + "T00:00:00")
    next.setDate(next.getDate() + 1)
    return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`
  }

  const today = new Date()
  return `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
}

// Lightweight update for just the fixed cycle day, called from the Paid Media
// hub card — avoids routing through the generic project-edit form for a
// single field only relevant to paid media projects.
export async function updateCycleStartDay(projectId: string, day: number | null): Promise<void> {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { error } = await supabase
    .from("projects")
    .update({ paid_media_cycle_start_day: day })
    .eq("id", projectId)
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

function addOneMonthMinusOneDay(startDate: string): string {
  const d = new Date(startDate + "T00:00:00")
  d.setMonth(d.getMonth() + 1)
  d.setDate(d.getDate() - 1)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export async function openNewCycle(projectId: string, startDate: string, endDate?: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()

  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new Error(`Formato de fecha inválido: "${startDate}"`)
  const resolvedEndDate = endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate) ? endDate : addOneMonthMinusOneDay(startDate)

  // Ya no cierra en silencio el ciclo activo: cerrar pasa por el repaso de
  // cierre (lib/actions/cycle-review.ts), que es el que abre el siguiente.
  const { data: active } = await supabase
    .from("paid_media_cycles").select("id").eq("project_id", projectId).eq("is_active", true).maybeSingle()
  if (active) throw new Error("Ya hay un ciclo activo. Ciérralo desde su repaso de cierre para abrir el siguiente.")
  await assertNoCycleOverlap(supabase, projectId, startDate, resolvedEndDate)

  // Open new cycle. cycle_month kept in sync with start_date for backward compat.
  const { data: opened, error } = await supabase.from("paid_media_cycles").insert({
    project_id: projectId,
    cycle_month: startDate,
    start_date: startDate,
    end_date: resolvedEndDate,
    is_active: true,
  }).select("id").single()
  if (error) throw error

  // Si el último ciclo se cerró con repaso pero sin abrir el siguiente, lo
  // que quedó "continúa" en espera entra ahora a este ciclo.
  const { data: waiting } = await supabase.from("paid_media_cycles")
    .select("id, carry_over_pending").eq("project_id", projectId).eq("is_active", false)
    .is("next_cycle_id", null).not("carry_over_pending", "is", null)
    .order("end_date", { ascending: false }).limit(1).maybeSingle()
    .then((r) => r, () => ({ data: null }))
  const pending = (waiting?.carry_over_pending ?? null) as { conceptIds?: string[]; assetIds?: string[] } | null
  if (waiting && pending && opened) {
    if (pending.conceptIds?.length) {
      await supabase.from("creative_concept_cycles").upsert(
        pending.conceptIds.map((id) => ({ concept_id: id, cycle_id: opened.id, project_id: projectId })),
        { onConflict: "concept_id,cycle_id", ignoreDuplicates: true })
    }
    if (pending.assetIds?.length) {
      await supabase.from("creative_asset_cycles").upsert(
        pending.assetIds.map((id) => ({ asset_id: id, cycle_id: opened.id, project_id: projectId })),
        { onConflict: "asset_id,cycle_id", ignoreDuplicates: true })
    }
    await supabase.from("paid_media_cycles").update({ next_cycle_id: opened.id, carry_over_pending: null }).eq("id", waiting.id)
  }
  revalidatePath(`/projects/${projectId}`)
}

// roas_real/cpa_real/cpl_real/real_spend/real_results ya no se capturan
// aquí — duplicaban lo que el sync de Meta ya trae (ver
// creative-performance-grid.tsx), nadie los llenaba, y por eso esos
// tiles siempre se veían vacíos. Las columnas se dejan intactas en la
// base, simplemente ya no se escriben desde este formulario. Lo mismo con
// report_status/creative_status y las fechas de reporte: los entregables
// recurrentes (reporte mensual, producción creativa) ahora viven en
// "Alcance del servicio", que varía por proyecto.
export async function updateCycle(cycleId: string, projectId: string, formData: FormData) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const campaignStatus = formData.get("campaign_status") as string

  const { error } = await supabase
    .from("paid_media_cycles")
    .update({
      campaign_status: campaignStatus && campaignStatus !== "none" ? (campaignStatus as CampaignStatus) : null,
    })
    .eq("id", cycleId)

  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// Resumen manual de un ciclo (inversión, ROAS, CPA, resultados) — a mano
// a propósito: hay clientes con varios canales (no solo Meta), y el total
// real es la suma de todos, que el sync de Meta no puede conocer.
export async function updateCycleManualMetrics(cycleId: string, projectId: string, metrics: {
  real_spend: number | null
  roas_real: number | null
  cpa_real: number | null
  real_results: number | null
  channel_breakdown?: CycleChannelRow[]
}) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  let { error } = await supabase.from("paid_media_cycles").update(metrics).eq("id", cycleId).eq("project_id", projectId)
  // Sin la migración 100 todavía: se guardan solo los totales.
  if (error && /channel_breakdown/.test(error.message)) {
    const { channel_breakdown: _omit, ...totals } = metrics
    void _omit
    ;({ error } = await supabase.from("paid_media_cycles").update(totals).eq("id", cycleId).eq("project_id", projectId))
  }
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// Corrects a cycle's dates after the fact (e.g. someone typed the wrong
// month when opening it). Safe to do at any point, even with concepts
// already active — creative_concepts/creative_assets link to a cycle by
// id, never by date, so this never reshuffles what "belongs" to it.
// Gated by the edit_cycle_dates permission (admin/subadmin by default,
// same as everything else about a cycle — but a real per-person override).
export async function updateCycleDates(cycleId: string, projectId: string, startDate: string, endDate: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const { data: profile } = await supabase.from("profiles").select("role, permissions").eq("id", user.id).single()
  if (!can(profile as Profile, "edit_cycle_dates")) throw new Error("Permission denied")

  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    throw new Error("Formato de fecha inválido")
  }
  if (endDate <= startDate) throw new Error("La fecha de fin debe ser posterior a la fecha de inicio")
  await assertNoCycleOverlap(supabase, projectId, startDate, endDate, cycleId)

  const { error } = await supabase
    .from("paid_media_cycles")
    // cycle_month kept in sync with start_date, same as openNewCycle.
    // Editing dates resets the notice tracking so a corrected end_date
    // gets its own fresh warning/overdue check instead of inheriting
    // whatever was already sent for the wrong date.
    .update({ start_date: startDate, end_date: endDate, cycle_month: startDate, end_warning_sent_at: null, overdue_notice_sent_at: null })
    .eq("id", cycleId)
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// Per-project opt-in: a cycle that's still active past its end_date gets
// auto-closed by the daily check (app/api/cron/check-cycles) instead of
// just getting a one-time nag notice. Off by default everywhere — never a
// blanket behavior across all projects.
export async function updateProjectAutoCloseCycles(projectId: string, enabled: boolean) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin" && profile?.role !== "subadmin") throw new Error("Permission denied")

  const { error } = await supabase
    .from("projects")
    .update({ auto_close_cycles: enabled })
    .eq("id", projectId)
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// Cerrar SIN repaso: queda "Repaso de cierre pendiente" hasta que alguien
// lo haga (el repaso es el único camino para abrir el siguiente ciclo).
export async function closeCycle(cycleId: string, projectId: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  await markCycleClosed(supabase, cycleId)
  revalidatePath(`/projects/${projectId}`)
}

// Con fallback: si la columna review_pending todavía no existe (migración
// 098 sin correr), cierra igual que antes en vez de fallar.
async function markCycleClosed(supabase: SupabaseClient, cycleId: string) {
  const { error } = await supabase.from("paid_media_cycles").update({ is_active: false, review_pending: true }).eq("id", cycleId)
  if (!error) return
  const { error: fallbackError } = await supabase.from("paid_media_cycles").update({ is_active: false }).eq("id", cycleId)
  if (fallbackError) throw fallbackError
}

// Called once a day by app/api/cron/check-cycles (see that route for the
// shared-secret auth). Every check is idempotent per cycle via the
// *_notice_sent_at columns, so running this more than once a day — or
// re-running it manually — never double-notifies anyone.
const CYCLE_WARNING_DAYS_BEFORE = 4

export async function runDailyCycleCheck(): Promise<{ warned: number; overdueNotified: number; autoClosed: number }> {
  await requireSessionOrTrusted()
  const admin = createAdminClient()
  const today = new Date().toISOString().slice(0, 10)
  const warningThreshold = (() => {
    const d = new Date()
    d.setDate(d.getDate() + CYCLE_WARNING_DAYS_BEFORE)
    return d.toISOString().slice(0, 10)
  })()

  const { data: cycles, error } = await admin
    .from("paid_media_cycles")
    .select("id, project_id, end_date, end_warning_sent_at, overdue_notice_sent_at, project:projects(name, status, auto_close_cycles)")
    .eq("is_active", true)
  if (error) throw error

  let warned = 0, overdueNotified = 0, autoClosed = 0

  for (const cycle of cycles ?? []) {
    const project = cycle.project as unknown as { name: string; status: string; auto_close_cycles: boolean } | null
    // A project that's Archived/Completed isn't being worked on anymore —
    // its cycle being left open is no longer anyone's problem to close, so
    // skip it rather than nagging about a project nobody's touching.
    if (!project || project.status !== "Active") continue

    if (cycle.end_date < today) {
      if (project.auto_close_cycles) {
        await markCycleClosed(admin, cycle.id)
        await notifyCycleMembers(admin, cycle.project_id, "cycle_auto_closed", { projectName: project.name, endDate: cycle.end_date })
        autoClosed++
      } else if (!cycle.overdue_notice_sent_at) {
        await admin.from("paid_media_cycles").update({ overdue_notice_sent_at: new Date().toISOString() }).eq("id", cycle.id)
        await notifyCycleMembers(admin, cycle.project_id, "cycle_overdue", { projectName: project.name, endDate: cycle.end_date })
        overdueNotified++
      }
    } else if (cycle.end_date <= warningThreshold && !cycle.end_warning_sent_at) {
      await admin.from("paid_media_cycles").update({ end_warning_sent_at: new Date().toISOString() }).eq("id", cycle.id)
      await notifyCycleMembers(admin, cycle.project_id, "cycle_ending_soon", { projectName: project.name, endDate: cycle.end_date })
      warned++
    }
  }

  return { warned, overdueNotified, autoClosed }
}

async function notifyCycleMembers(
  admin: ReturnType<typeof createAdminClient>,
  projectId: string,
  event: "cycle_ending_soon" | "cycle_overdue" | "cycle_auto_closed",
  data: { projectName: string; endDate: string },
) {
  const { data: members } = await admin.from("project_members").select("profile_id").eq("project_id", projectId)
  await Promise.all((members ?? []).map((m) => notify(m.profile_id, event, data)))
}

// ============================================================
// WEB PROJECT CONTEXT
// ============================================================

export async function upsertWebContext(projectId: string, formData: FormData) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { error } = await supabase.from("web_project_context").upsert(
    {
      project_id: projectId,
      platform: (formData.get("platform") as string) || null,
      staging_url: (formData.get("staging_url") as string) || null,
      production_url: (formData.get("production_url") as string) || null,
      technical_notes: (formData.get("technical_notes") as string) || null,
      revisions_included: formData.get("revisions_included") ? Number(formData.get("revisions_included")) : 0,
      revisions_used: formData.get("revisions_used") ? Number(formData.get("revisions_used")) : 0,
    },
    { onConflict: "project_id" }
  )
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

export async function incrementRevision(projectId: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { data: ctx } = await supabase
    .from("web_project_context")
    .select("revisions_used")
    .eq("project_id", projectId)
    .single()

  const { error } = await supabase
    .from("web_project_context")
    .update({ revisions_used: (ctx?.revisions_used ?? 0) + 1 })
    .eq("project_id", projectId)

  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// ============================================================
// PROJECT LOG
// ============================================================

// Returns all members of a project with their full profile data.
// Uses the admin client for the profile join so RLS on profiles
// doesn't hide teammates from employees.
export async function getProjectMembers(projectId: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()

  // Verify the caller has access to this project via RLS
  const { data: check } = await supabase
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .single()
  if (!check) return []

  const admin = createAdminClient()
  const { data, error } = await admin
    .from("project_members")
    .select("profile:profiles(id, full_name, avatar_url, position, role)")
    .eq("project_id", projectId)

  if (error) return []
  return ((data ?? []) as unknown as { profile: Record<string, unknown> | null }[])
    .map((m) => m.profile)
    .filter((p): p is Record<string, unknown> => p !== null && p?.full_name != null)
}

export async function getProjectLog(projectId: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()

  // Verify access via RLS first
  const { data: check } = await supabase
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .single()
  if (!check) return []

  // Use admin client so author profiles are visible regardless of profile RLS
  const admin = createAdminClient()
  try {
    const { data, error } = await admin
      .from("project_log_entries")
      .select("*, author:profiles!project_log_entries_author_id_fkey(id, full_name, avatar_url)")
      .eq("project_id", projectId)
      .order("created_at", { ascending: false })
    if (error) {
      // Sin la migración 110 (updated_by) la relación no es ambigua.
      const retry = await admin.from("project_log_entries").select("*, author:profiles(id, full_name, avatar_url)").eq("project_id", projectId).order("created_at", { ascending: false })
      return retry.data ?? []
    }
    return await withSignedAttachments(admin, data ?? [])
  } catch {
    return []
  }
}

export interface LogAttachment { path: string; name: string; width?: number | null; height?: number | null; url?: string }

// Las imágenes de la bitácora viven en un bucket PRIVADO: se firman por 7
// días al leer (solo quien tiene sesión ve la bitácora).
async function withSignedAttachments<T extends { attachments?: LogAttachment[] | null }>(admin: ReturnType<typeof createAdminClient>, entries: T[]): Promise<T[]> {
  const paths = entries.flatMap((e) => (e.attachments ?? []).map((a) => a.path))
  if (!paths.length) return entries
  const { data } = await admin.storage.from("project-log").createSignedUrls(paths, 60 * 60 * 24 * 7)
  const urlByPath = new Map((data ?? []).map((d) => [d.path, d.signedUrl]))
  return entries.map((e) => ({ ...e, attachments: (e.attachments ?? []).map((a) => ({ ...a, url: urlByPath.get(a.path) })) }))
}

// Quién puede tocar una nota: su autor y admin siempre; las notas FIJADAS
// (contexto fijo) cualquier miembro del proyecto o subadmin.
async function canEditLogEntry(entryId: string): Promise<{ ok: boolean; userId: string; projectId: string; pinned: boolean }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const admin = createAdminClient()
  const [{ data: entry }, { data: profile }] = await Promise.all([
    admin.from("project_log_entries").select("author_id, project_id, pinned").eq("id", entryId).single(),
    admin.from("profiles").select("role").eq("id", user.id).single(),
  ])
  if (!entry) throw new Error("Nota no encontrada")
  if (entry.author_id === user.id || profile?.role === "admin") return { ok: true, userId: user.id, projectId: entry.project_id, pinned: !!entry.pinned }
  const { data: member } = await admin.from("project_members").select("profile_id").eq("project_id", entry.project_id).eq("profile_id", user.id).maybeSingle()
  const ok = !!entry.pinned && (!!member || profile?.role === "subadmin")
  return { ok, userId: user.id, projectId: entry.project_id, pinned: !!entry.pinned }
}

// Fijar / desfijar como "contexto fijo": cualquier miembro del proyecto.
export async function setLogEntryPinned(entryId: string, projectId: string, pinned: boolean) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")
  const admin = createAdminClient()
  const [{ data: profile }, { data: member }] = await Promise.all([
    admin.from("profiles").select("role").eq("id", user.id).single(),
    admin.from("project_members").select("profile_id").eq("project_id", projectId).eq("profile_id", user.id).maybeSingle(),
  ])
  if (!member && profile?.role !== "admin" && profile?.role !== "subadmin") throw new Error("Solo miembros del proyecto pueden fijar notas")
  const { error } = await admin.from("project_log_entries").update({ pinned, updated_at: new Date().toISOString(), updated_by: user.id }).eq("id", entryId).eq("project_id", projectId)
  if (error) throw new Error(error.message.includes("pinned") ? "Falta correr la migración 110 en Supabase" : error.message)
  revalidatePath(`/projects/${projectId}`)
}

// Avisar por Telegram de una nota es opt-in, nunca automático — la
// mayoría de las notas son solo constancia interna y no le importan a
// todo el equipo. Mismo patrón que notifyPingedTaskCompleted (tasks.ts):
// recipientIds explícitos ganan sobre notifyTeam; sin ninguno de los dos,
// no se llama esta función en absoluto. Sin variante "self" a propósito
// — quien escribe la nota no necesita confirmación de su propia acción.
async function notifyProjectNote(
  admin: ReturnType<typeof createAdminClient>,
  projectId: string,
  authorId: string,
  body: string,
  notifyTeam: boolean,
  recipientIds: string[] | null,
) {
  const targeted = !!recipientIds && recipientIds.length > 0
  const [{ data: project }, { data: author }, { data: members }] = await Promise.all([
    admin.from("projects").select("name").eq("id", projectId).single(),
    admin.from("profiles").select("full_name").eq("id", authorId).single(),
    targeted
      ? Promise.resolve({ data: recipientIds!.map((id) => ({ profile_id: id })) })
      : admin.from("project_members").select("profile_id").eq("project_id", projectId),
  ])
  if (!project || !members || members.length === 0) return

  const projectName = project.name
  const authorName = author?.full_name ?? "Alguien"
  const recipients = new Set(members.map((m) => m.profile_id))
  recipients.delete(authorId) // el autor no necesita que le avisen de su propia nota

  await Promise.all(
    Array.from(recipients).map((profileId) =>
      notify(profileId, targeted ? "project_note_notify_targeted" : "project_note_notify", { projectName, authorName, body })
    )
  )
}

// @menciones: "@Nombre Completo" de un miembro del proyecto dentro del texto.
// Se resuelven contra project_members (sin ids en el texto, así se lee igual
// en la bitácora, en Telegram y para la IA).
async function resolveMentions(admin: ReturnType<typeof createAdminClient>, projectId: string, body: string): Promise<string[]> {
  if (!body.includes("@")) return []
  const { data } = await admin.from("project_members").select("profile:profiles(id, full_name)").eq("project_id", projectId)
  const text = body.toLowerCase()
  return ((data ?? []) as unknown as { profile: { id: string; full_name: string | null } | null }[])
    .map((m) => m.profile)
    .filter((p): p is { id: string; full_name: string } => !!p?.full_name && text.includes("@" + p.full_name.toLowerCase()))
    .map((p) => p.id)
}

// Aviso de una nota nueva: equipo completo, o destinatarios elegidos + mencionados.
async function notifyNewNote(admin: ReturnType<typeof createAdminClient>, projectId: string, authorId: string, body: string, notifyTeam: boolean, recipientIds: string[] | null) {
  if (notifyTeam) return notifyProjectNote(admin, projectId, authorId, body, true, null)
  const ids = [...new Set([...(recipientIds ?? []), ...(await resolveMentions(admin, projectId, body))])]
  if (ids.length) await notifyProjectNote(admin, projectId, authorId, body, false, ids)
}

// actingProfileId is set only by the MCP server (no cookies/session
// there) — same pattern as tasks.ts's requireTaskPermission. This action
// never had a role-based permission check beyond "logged in", so the MCP
// path only needs to confirm the profile actually exists.
export async function addLogEntry(
  projectId: string,
  body: string,
  actingProfileId?: string,
  notifyOptions?: { team?: boolean; recipientIds?: string[] },
  details?: { eventDate?: string | null; category?: ProjectLogCategory | null; attachments?: LogAttachment[]; pinned?: boolean },
) {
  assertActingProfile(actingProfileId)
  // Solo se mandan las columnas nuevas si se usan (sin migración 110 sigue funcionando).
  const extra: Record<string, unknown> = {}
  if (details?.attachments?.length) extra.attachments = details.attachments.map(({ url: _u, ...a }) => { void _u; return a })
  if (details?.pinned) extra.pinned = true
  const notifyTeam = notifyOptions?.team ?? false
  const recipientIds = notifyOptions?.recipientIds?.length ? notifyOptions.recipientIds : null
  const eventDate = details?.eventDate ?? null
  const category = details?.category ?? null

  if (actingProfileId) {
    const admin = createAdminClient()
    const { data: profile } = await admin.from("profiles").select("id").eq("id", actingProfileId).single()
    if (!profile) throw new Error("Not authenticated")
    const { error } = await admin
      .from("project_log_entries")
      .insert({ project_id: projectId, author_id: profile.id, body, notify_team: notifyTeam, notify_recipient_ids: recipientIds, event_date: eventDate, category, ...extra })
    if (error) throw error
    revalidatePath(`/projects/${projectId}`)
    await notifyNewNote(admin, projectId, profile.id, body, notifyTeam, recipientIds)
    return
  }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")

  const { error } = await supabase
    .from("project_log_entries")
    .insert({ project_id: projectId, author_id: user.id, body, notify_team: notifyTeam, notify_recipient_ids: recipientIds, event_date: eventDate, category, ...extra })

  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
  await notifyNewNote(createAdminClient(), projectId, user.id, body, notifyTeam, recipientIds)
}

// Editar una nota propia — solo body/fecha/categoría; el autor y
// created_at nunca cambian, y no se re-notifica (eso solo pasa al
// crearla, no al corregirla después).
export async function updateLogEntry(
  entryId: string,
  projectId: string,
  patch: { body?: string; eventDate?: string | null; category?: ProjectLogCategory | null; attachments?: LogAttachment[] },
) {
  const perm = await canEditLogEntry(entryId)
  if (!perm.ok) throw new Error("Solo el autor puede editar esta nota (las notas fijadas las edita cualquier miembro)")
  const update: Record<string, unknown> = {}
  if (patch.body !== undefined) update.body = patch.body
  if (patch.eventDate !== undefined) update.event_date = patch.eventDate
  if (patch.category !== undefined) update.category = patch.category
  if (patch.attachments !== undefined) update.attachments = patch.attachments.map(({ url: _u, ...a }) => { void _u; return a })
  const admin = createAdminClient()
  let { error } = await admin.from("project_log_entries").update({ ...update, updated_at: new Date().toISOString(), updated_by: perm.userId }).eq("id", entryId)
  if (error && /updated_at|updated_by/.test(error.message)) ({ error } = await admin.from("project_log_entries").update(update).eq("id", entryId))
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

export async function deleteLogEntry(entryId: string, projectId: string) {
  await requireSessionOrTrusted()
  const supabase = await createClient()
  const { error } = await supabase
    .from("project_log_entries")
    .delete()
    .eq("id", entryId)
  if (error) throw error
  revalidatePath(`/projects/${projectId}`)
}

// «Referencias en el panel» (migración 131): muestra al cliente, junto a cada
// guion, las miniaturas de los anuncios de referencia de su brief y el enlace al
// brief completo. Por proyecto; solo admin/subadmin. Devuelve el error como dato
// para que el interruptor pueda revertirse y explicarlo.
export async function setClientPortalReferences(projectId: string, enabled: boolean): Promise<{ error?: string }> {
  await requireRole(["admin", "subadmin"])
  const supabase = await createClient()
  const { error } = await supabase
    .from("projects")
    .update({ client_portal_show_references: enabled })
    .eq("id", projectId)
  if (error) {
    return { error: error.message.includes("client_portal_show_references") ? "Falta correr la migración 131 en Supabase." : "No se pudo guardar el ajuste." }
  }
  revalidatePath(`/projects/${projectId}`)
  revalidatePath(`/share/concepts/${projectId}`)
  return {}
}
