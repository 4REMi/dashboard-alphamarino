import { notFound } from "next/navigation"
import Link from "next/link"

// generateBriefContent (creatives hub) transcribes + adapts one script per
// attached video reference — up to ~120s of AssemblyAI polling per video.
// Without raising this, Server Actions on this page get killed by the
// platform's default timeout mid-flight, after brief_content is saved but
// before adapted_script is written: the brief looks created but its scripts
// never arrive, silently.
export const maxDuration = 300
import { getProject, getProjectCycles, getProjectLog, getProjectMembers } from "@/lib/actions/projects"
import { getEmployees } from "@/lib/actions/employees"
import { getIncome, getProjectExpenses } from "@/lib/actions/finances"
import { getProjectTypes, getPhaseSets } from "@/lib/actions/config"
import { getCustomers } from "@/lib/actions/customers"
import { getProjectDeliverables } from "@/lib/actions/deliverables"
import { getSops } from "@/lib/actions/sops"
import { getCreativeConcepts, getCreativeAssets } from "@/lib/actions/creatives"
import { getBrandBrains, getBrandLines } from "@/lib/actions/brand-brains"
import { getMetaImportedCreatives } from "@/lib/actions/meta"
import { getCreativePerformance } from "@/lib/actions/paid-media-performance"
import { getProjectIntegrations } from "@/lib/actions/integrations"
import { getProjectAiPermissions } from "@/lib/actions/ai-permissions"
import { IntegrationsCard } from "@/components/projects/hub/integrations-card"
import { WhatsappChatsCard } from "@/components/projects/hub/whatsapp-chats-card"
import { getProjectWhatsappChats } from "@/lib/actions/whatsapp-chats"
import { CreativesHub } from "@/components/projects/hub/creatives/creatives-hub"
import { ProjectActions } from "@/components/projects/project-actions"
import { ApplyPhasesButton } from "@/components/projects/apply-phases-button"
import { AddPhasesButton } from "@/components/projects/add-phases-button"
import { EditPhasesButton } from "@/components/projects/edit-phases-button"
import { TaskForm } from "@/components/tasks/task-form"
import { TaskTable } from "@/components/tasks/task-table"
import { ProjectPhases } from "@/components/projects/project-phases"
import { PaidMediaContextCard } from "@/components/projects/hub/paid-media-context-card"
import { PaidMediaCycleCard } from "@/components/projects/hub/paid-media-cycle-card"
import { CreativePerformanceGrid } from "@/components/projects/hub/creative-performance-grid"
import { ReportsCard } from "@/components/projects/hub/reports-card"
import { ManualCampaignsPanel } from "@/components/projects/hub/manual-campaigns/manual-campaigns-panel"
import type { MetricKey } from "@/lib/constants/paid-media-metrics"
import { PaidMediaCycleHistory } from "@/components/projects/hub/paid-media-cycle-history"
import { WebContextCard } from "@/components/projects/hub/web-context-card"
import { ServiceDeliverablesCard } from "@/components/projects/hub/service-deliverables-card"
import { pendingDeliverablesByCycle } from "@/lib/deliverables/pending-by-cycle"
import { ExpandableDescription } from "@/components/projects/expandable-description"
import { DeliverablesSectionClient } from "@/components/projects/deliverables-section"
import { Progress } from "@/components/ui/progress"
import { Badge } from "@/components/ui/badge"
import { createClient } from "@/lib/supabase/server"
import { ProjectContextBar } from "@/components/projects/project-context-bar"
import { ArrowLeft, CalendarDays, FolderKanban, Megaphone, Plus } from "lucide-react"
import { formatDate, formatCurrency, formatCycleRange } from "@/lib/utils"
import type { Customer, Profile, Project, Task, ProjectType, PaidMediaContext, PaidMediaCycle, WebProjectContext, ProjectLogEntry, ProjectPhase, Deliverable, Sop, CreativeConcept, CreativeAsset, ProjectIntegration } from "@/lib/types"
import { can } from "@/lib/permissions"
import { getProjectTypeIcon } from "@/lib/project-type-icons"


export default async function ProjectDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ciclo?: string }> }) {
  const { id } = await params
  const { ciclo } = await searchParams

  const supabase = await createClient()

  // getProject and auth.getUser() don't depend on each other — run them
  // together instead of paying for two sequential network round-trips
  // before anything else can start. profile still has to wait on user.id.
  const [project, { data: { user } }] = await Promise.all([
    getProject(id).catch(() => null),
    supabase.auth.getUser(),
  ])
  if (!project) notFound()

  const { data: profile } = await supabase.from("profiles").select("role, permissions").eq("id", user!.id).single()
  const role = profile?.role ?? "employee"
  const isAdmin           = role === "admin"
  const isAdminOrSubadmin = role === "admin" || role === "subadmin"

  const canViewFinancials = can(profile as Profile, "view_project_financials")
  const canEditProjects   = can(profile as Profile, "edit_projects")
  const canManageTeam     = can(profile as Profile, "manage_team")
  const canManageTasks    = can(profile as Profile, "manage_tasks")
  const canViewServiceDeliverables = can(profile as Profile, "view_service_deliverables")
  const canEditCycleDates = can(profile as Profile, "edit_cycle_dates")

  const projectType = project.project_type as { name: string; color?: string | null; icon?: string | null } | null
  const isPaidMedia = projectType?.name?.toLowerCase().includes("paid media") ||
                      projectType?.name?.toLowerCase().includes("media")
  const hasPhases   = (project.phases ?? []).length > 0
  const isArchived  = project.status === "Archived"

  const [employees, customers, projectTypes, phaseSets, income, expenses, cycles, logEntries, members, rawDeliverables, sops, whatsappChats] = await Promise.all([
    getEmployees().catch(() => []),
    getCustomers().catch(() => []),
    getProjectTypes().catch(() => []),
    getPhaseSets().catch(() => []),
    canViewFinancials ? getIncome(id).catch(() => [])          : Promise.resolve([]),
    canViewFinancials ? getProjectExpenses(id).catch(() => []) : Promise.resolve([]),
    isPaidMedia       ? getProjectCycles(id).catch(() => [])   : Promise.resolve([]),
    getProjectLog(id).catch(() => []),
    getProjectMembers(id).catch(() => []),
    getProjectDeliverables(id).catch(() => []),
    isAdminOrSubadmin ? getSops().catch(() => []) : Promise.resolve([]),
    // Sin la migración 135 la consulta falla → simplemente no hay tarjeta.
    isAdminOrSubadmin ? getProjectWhatsappChats(id).catch(() => []) : Promise.resolve([]),
  ])

  // Personal-scoped tasks stay linked to this project for "Mi lista"
  // grouping, but are deliberately excluded from the shared board here —
  // that's the entire point of marking one personal.
  const tasks  = ((project.tasks  ?? []) as Task[]).filter((t) => !t.is_personal)
  const phases = (project.phases ?? []) as ProjectPhase[]
  const deliverables = rawDeliverables as Deliverable[]
  const deliverablesByTaskId = Object.fromEntries(
    deliverables.map((d) => [d.task_id, d])
  ) as Record<string, Deliverable>

  function unwrapSingle<T>(val: T | T[] | null | undefined): T | null {
    if (Array.isArray(val)) return val[0] ?? null
    return val ?? null
  }
  const paidMediaContext = unwrapSingle(project.paid_media_context)  as PaidMediaContext  | null
  const webContext       = unwrapSingle(project.web_project_context) as WebProjectContext | null

  const activeCycle   = (cycles as PaidMediaCycle[]).find((c) =>  c.is_active) ?? null
  // Ciclo que se está viendo (?ciclo=…): el Creative Tracker, "Anuncios en
  // Meta" y las campañas manuales siguen el mismo ciclo. Por default, el activo;
  // sin ciclo activo (se cerró sin abrir el siguiente), el más reciente — el
  // mismo que preselecciona el Creative Tracker. Antes quedaba null y
  // "Anuncios en Meta" no aparecía hasta elegir otro ciclo y regresar.
  const viewCycle     = (cycles as PaidMediaCycle[]).find((c) => c.id === ciclo) ?? activeCycle ?? (cycles as PaidMediaCycle[])[0] ?? null
  // Entregables que quedaron incompletos en ciclos pasados (aviso del Historial de Ciclos).
  const pendingByCycle = isPaidMedia && canViewServiceDeliverables && (cycles as PaidMediaCycle[]).length > 0
    ? await pendingDeliverablesByCycle(supabase, project.id, cycles as PaidMediaCycle[], new Date().toISOString().slice(0, 10)).catch(() => ({}))
    : {}

  // Fetch initial creatives + meta campaigns + integrations for active cycle
  const [initialConcepts, initialAssets, integrations, brandBrains, brandLines, importedMetaCreatives, initialCreativeCards] = isPaidMedia
    ? await Promise.all([
        getCreativeConcepts(id, viewCycle?.id ?? null).catch(() => []),
        getCreativeAssets(id, viewCycle?.id ?? null).catch(() => []),
        getProjectIntegrations(id).catch(() => []),
        getBrandBrains().catch(() => []),
        project.brand_brain_id ? getBrandLines(project.brand_brain_id).catch(() => []) : Promise.resolve([]),
        getMetaImportedCreatives(id).catch(() => []),
        viewCycle ? getCreativePerformance(id, viewCycle.id).catch(() => []) : Promise.resolve([]),
      ])
    : [[], [], [], [], [], [], []]

  const aiPermissions = isPaidMedia && isAdminOrSubadmin ? await getProjectAiPermissions(id).catch(() => null) : null

  const totalIncome        = income.reduce((s, i) => s + Number(i.amount), 0)
  const totalExpenses      = expenses.reduce((s, e) => s + Number(e.amount), 0)
  const projectValue       = project.project_value ?? 0
  const accountsReceivable = projectValue - totalIncome

  const memberProfiles = members as Profile[]
  const isProjectMember = memberProfiles.some((m) => m.id === user!.id)

  const hasContextSection = hasPhases || (isAdminOrSubadmin && phaseSets.length > 0) || isPaidMedia

  const phaseTaskCounts: Record<string, { done: number; total: number }> = Object.fromEntries(
    phases.map((ph) => {
      const phaseTasks = tasks.filter((t) => t.phase_id === ph.id)
      return [ph.id, { done: phaseTasks.filter((t) => t.status === "Done").length, total: phaseTasks.length }]
    }).filter(([, v]) => (v as { total: number }).total > 0)
  )

  return (
    <div className="flex flex-col min-h-full">

      {/* ── Sticky header ──────────────────────────────────────────────── */}
      <div className="border-b border-border bg-card/80 backdrop-blur supports-[backdrop-filter]:bg-card/60 sticky top-0 z-10">
        <div className="px-6 pt-4 pb-3">

          {/* Row 1: back · name · badges · actions */}
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/projects"
              className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors flex-shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>

            <h1 className="text-lg font-bold truncate flex-1">{project.name}</h1>

            <div className="flex items-center gap-2 flex-shrink-0">
              {project.status === "Completed" && <Badge variant="success" className="text-xs">Completado</Badge>}
              {project.status === "Archived"  && <Badge variant="secondary" className="text-xs">Archivado</Badge>}
              {projectType && (() => {
                const Icon       = getProjectTypeIcon(projectType.icon ?? null)
                const colorStyle = projectType.color ? {
                  backgroundColor: projectType.color + "22",
                  color: projectType.color,
                  border: `1px solid ${projectType.color}44`,
                } : undefined
                return Icon ? (
                  <span
                    title={projectType.name}
                    className={`p-1.5 rounded inline-flex items-center justify-center${!projectType.color ? " bg-secondary text-secondary-foreground" : ""}`}
                    style={colorStyle}
                  >
                    <Icon className="w-4 h-4" />
                  </span>
                ) : (
                  <span
                    className={`hidden sm:inline text-xs px-2 py-0.5 rounded font-medium${!projectType.color ? " bg-secondary text-secondary-foreground" : ""}`}
                    style={colorStyle}
                  >
                    {projectType.name}
                  </span>
                )
              })()}
            </div>

            <ProjectActions
              projectId={project.id}
              status={project.status as import("@/lib/types").ProjectStatus}
              isAdmin={isAdmin}
              isAdminOrSubadmin={canEditProjects}
              project={canEditProjects ? project as Project : undefined}
              customers={customers as Customer[]}
              projectTypes={projectTypes as ProjectType[]}
              brandBrains={brandBrains as any[]}
              canViewFinancials={canViewFinancials}
            />
          </div>

          {/* Row 2: client · dates · progress */}
          <div className="flex items-center gap-4 mt-2 ml-9 flex-wrap">
            {project.customer && (
              <Link
                href={`/customers/${project.customer_id}`}
                className="text-xs text-muted-foreground hover:text-primary transition-colors"
              >
                {(project.customer as { name: string }).name}
              </Link>
            )}
            {(project.start_date || project.end_date) && (
              <div className="flex items-center gap-1 text-xs text-muted-foreground flex-shrink-0">
                <CalendarDays className="w-3.5 h-3.5" />
                {project.start_date && formatDate(project.start_date)}
                {project.start_date && project.end_date && " → "}
                {project.end_date && formatDate(project.end_date)}
              </div>
            )}
            <div className="flex items-center gap-2 flex-1 max-w-xs min-w-24">
              <Progress value={project.progress} className="h-1.5 flex-1" />
              <span className="text-xs font-semibold text-primary flex-shrink-0">{project.progress}%</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Page body ──────────────────────────────────────────────────── */}
      <div className="flex-1 p-6 space-y-6">

        {/* Description — full width, expandable */}
        {project.description && (
          <div className="border border-border rounded-xl px-5 py-4 bg-card">
            <ExpandableDescription text={project.description} />
          </div>
        )}

        {/* ── Alcance del servicio — cualquier tipo de proyecto, no solo
            Paid Media. Entregables que el CLIENTE recibe (videos, reportes,
            juntas) según lo contratado en Servicios — no confundir con la
            sección "Entregables" de abajo, que es evidencia interna por
            tarea. Puramente interno: nada de esto se expone al cliente. ── */}
        {/* ── Historial de ciclos (paid media): arriba, porque elegir un ciclo
            coloca toda la página en él (?ciclo=…): alcance del servicio,
            Creative Tracker, anuncios y campañas manuales. ── */}
        {isPaidMedia && (cycles as PaidMediaCycle[]).length > 0 && (
          <PaidMediaCycleHistory projectId={project.id} cycles={cycles as PaidMediaCycle[]} canEdit={isAdminOrSubadmin} canRepair={isAdminOrSubadmin || memberProfiles.some((m) => m.id === user!.id)} viewCycleId={viewCycle?.id ?? null} pendingByCycle={pendingByCycle} />
        )}

        {canViewServiceDeliverables && (
          <ServiceDeliverablesCard
            projectId={project.id}
            canManage={isAdminOrSubadmin}
            canMark={isAdminOrSubadmin || canManageTasks}
            focus={isPaidMedia && viewCycle ? { start: viewCycle.start_date, end: viewCycle.end_date, label: formatCycleRange(viewCycle.start_date, viewCycle.end_date), isActive: !!viewCycle.is_active } : null}
          />
        )}

        {/* ── Hub Proyecto — fases + tareas, en su propio contenedor (gris
            pizarra) igual que el Hub Paid Media. Sin overflow-hidden en el
            cuerpo: las tarjetas de hover de las fases se salen del borde. ── */}
        <section className="rounded-2xl border-2 border-slate-300 dark:border-slate-700 bg-slate-500/[0.05] dark:bg-slate-500/[0.08]">
          <div className="flex items-center gap-3 px-5 py-4 rounded-t-[14px] bg-slate-800 text-white dark:bg-slate-900">
            <FolderKanban className="w-5 h-5 flex-shrink-0" />
            <div>
              <h2 className="text-base font-semibold">Hub Proyecto</h2>
              <p className="text-xs text-white/70">Fases y tareas del proyecto.</p>
            </div>
          </div>
          <div className="p-5 space-y-6">

        {(hasPhases || (isAdminOrSubadmin && phaseSets.length > 0)) && (
            <ProjectPhases
              projectId={project.id}
              initialPhases={phases}
              canEdit={isAdminOrSubadmin}
              actions={isAdminOrSubadmin && phaseSets.length > 0 ? (
                <>
                  {phases.length > 0 && <EditPhasesButton projectId={project.id} phases={phases.map((p) => ({ id: p.id, name: p.name, phase_order: p.phase_order }))} taskCountByPhaseId={phaseTaskCounts} />}
                  <AddPhasesButton
                    projectId={project.id}
                    phaseSets={phaseSets as Parameters<typeof ApplyPhasesButton>[0]["phaseSets"]}
                    defaultPhaseSetId={(project.project_type as { default_phase_set_id?: string } | null)?.default_phase_set_id ?? null}
                    existingPhases={phases.map((p) => ({ id: p.id, name: p.name, phase_order: p.phase_order }))}
                  />
                  <ApplyPhasesButton
                    projectId={project.id}
                    phaseSets={phaseSets as Parameters<typeof ApplyPhasesButton>[0]["phaseSets"]}
                    defaultPhaseSetId={(project.project_type as { default_phase_set_id?: string } | null)?.default_phase_set_id ?? null}
                  />
                </>
              ) : undefined}
              taskCountByPhaseId={phaseTaskCounts}
            />
        )}

        {/* ── Tasks — full width ──────────────────────────────────────── */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold">
              Tareas
              <span className="ml-2 font-normal text-muted-foreground">({tasks.length})</span>
            </h2>
            {canManageTasks && (
              <TaskForm
                projectId={project.id}
                employees={employees as Profile[]}
                allowPersonalToggle={false}
                trigger={
                  <button className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                    <Plus className="w-3.5 h-3.5" />
                    Nueva tarea
                  </button>
                }
              />
            )}
          </div>
          <TaskTable
            tasks={tasks}
            projectId={project.id}
            employees={employees as Profile[]}
            isAdmin={canManageTasks}
            deliverablesByTaskId={deliverablesByTaskId}
            currentUserId={user!.id}
            sops={sops as Sop[]}
            allowPersonalToggle={false}
          />
        </section>

          </div>
        </section>

        {/* ── Entregables ────────────────────────────────────────────── */}
        {deliverables.length > 0 && (
          <DeliverablesSectionClient
            deliverables={deliverables}
            projectId={project.id}
            isAdmin={canManageTasks}
          />
        )}

        {/* ── Context bar: team + bitácora + finances ─────── */}
        <ProjectContextBar
          projectId={project.id}
          members={memberProfiles}
          allEmployees={employees as Profile[]}
          canManageTeam={canManageTeam}
          logEntries={logEntries as ProjectLogEntry[]}
          currentUserId={user!.id}
          isAdmin={isAdmin}
          finances={canViewFinancials ? {
            projectValue,
            totalIncome,
            accountsReceivable,
            monthlyFee: project.monthly_fee,
            monthlyFeeCurrency: project.monthly_fee_currency,
            monthlyFeeOriginal: project.monthly_fee_original,
            totalExpenses,
          } : null}
        />

        {whatsappChats.length > 0 && (
          <section>
            <WhatsappChatsCard chats={whatsappChats} />
          </section>
        )}

        {/* ── Context hubs — full width ─────── */}
        {webContext !== null && !isPaidMedia && (
          <section>
            <WebContextCard projectId={project.id} context={webContext} canEdit={isAdminOrSubadmin} />
          </section>
        )}

        {/* ── Hub Paid Media — un contenedor propio (no una sección más
            entre Fases y Tareas), ordenado según el flujo de trabajo:
            ciclo → conceptos/assets → anuncios de Meta → historial →
            configuración (lo que se toca una sola vez, al final). ── */}
        {isPaidMedia && (
          <section className="rounded-2xl border-2 border-primary/30 bg-primary/[0.07] dark:bg-primary/[0.12] overflow-hidden">
            <div className="flex items-center gap-3 px-5 py-4 bg-primary text-primary-foreground">
              <Megaphone className="w-5 h-5 flex-shrink-0" />
              <div>
                <h2 className="text-base font-semibold">Hub Paid Media</h2>
                <p className="text-xs text-primary-foreground/80">Ciclo, conceptos y assets, anuncios en Meta y configuración de la cuenta.</p>
              </div>
            </div>
            <div className="p-5 space-y-6">

            <PaidMediaCycleCard projectId={project.id} activeCycle={activeCycle} canEdit={isAdminOrSubadmin} canEditDates={canEditCycleDates} isAdminOrSubadmin={isAdminOrSubadmin} autoCloseCycles={!!project.auto_close_cycles} cycleStartDay={project.paid_media_cycle_start_day} pendingReviewCycleId={
              [...(cycles as PaidMediaCycle[])]
                .filter((c) => !c.is_active && c.review_pending && !c.next_cycle_id)
                .sort((a, b) => (a.start_date < b.start_date ? 1 : -1))[0]?.id ?? null
            } />

            {/* Reportes justo debajo del ciclo: es donde se buscan. */}
            <ReportsCard projectId={project.id} cycles={cycles as PaidMediaCycle[]} />

            <div id="creative-tracker" className="space-y-3">
              <h3 className="text-sm font-semibold">Creative Tracker</h3>
              <CreativesHub
                projectId={project.id}
                cycles={cycles as PaidMediaCycle[]}
                initialCycleId={viewCycle?.id ?? null}
                initialConcepts={initialConcepts as CreativeConcept[]}
                initialAssets={initialAssets as CreativeAsset[]}
                isAdminOrSubadmin={isAdminOrSubadmin}
                isProjectMember={isProjectMember}
                brandBrains={brandBrains as any[]}
                brandLines={brandLines as any[]}
                projectBrandBrainId={project.brand_brain_id ?? undefined}
                portalShowReferences={!!(project as { client_portal_show_references?: boolean | null }).client_portal_show_references}
                newCreativesGoal={(project as { new_creatives_goal?: number | null }).new_creatives_goal ?? null}
              />
              {/* Historial de Meta (importar creativos de campañas pasadas) —
                  temporalmente quitado de la interfaz: la importación de video
                  nunca resolvió el video/imagen correctamente en ningún
                  proyecto. El componente (MetaHistory) y sus acciones
                  (lib/actions/meta.ts) siguen intactos. */}
            </div>

            {viewCycle && (
              <div className="space-y-3">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <h3 className="text-sm font-semibold">Anuncios en Meta</h3>
                  <span className="text-xs text-muted-foreground">{formatCycleRange(viewCycle.start_date, viewCycle.end_date)}{viewCycle.is_active ? " · activo" : ""}</span>
                </div>
                {!viewCycle.is_active && (viewCycle as { review_pending?: boolean | null }).review_pending ? (
                  // Cerrado pero sin repaso: todavía se puede sincronizar y
                  // vincular para que el repaso cuadre (p. ej. una campaña de
                  // los últimos días que no alcanzó a sincronizarse).
                  <div className="rounded-lg border border-sky-200 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/30 px-3 py-2 text-xs text-sky-900 dark:text-sky-200">
                    Ciclo cerrado con repaso pendiente: todavía puedes sincronizar campañas y vincular anuncios para que el repaso esté completo. Al hacer el repaso queda en solo lectura.
                  </div>
                ) : !viewCycle.is_active && (
                  // Ciclo pasado: lo que corrió en ese ciclo, con sus métricas
                  // de esas fechas. Solo lectura (sin sincronizar ni vincular).
                  <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2 flex-wrap">
                    Viendo un ciclo pasado: los anuncios que corrieron entonces, con sus métricas de ese ciclo. Solo lectura.
                    {activeCycle && <a href={`?ciclo=${activeCycle.id}#creative-tracker`} className="ml-auto font-semibold hover:underline">Volver al ciclo activo</a>}
                  </div>
                )}
                <div className="rounded-xl border border-border bg-card">
                  <CreativePerformanceGrid
                    key={viewCycle.id}
                    projectId={project.id}
                    cycleId={viewCycle.id}
                    initialCards={initialCreativeCards}
                    displayMetrics={(paidMediaContext?.display_metrics ?? ["spend", "cost_per_result"]) as MetricKey[]}
                    savedCampaignIds={paidMediaContext?.synced_campaign_ids ?? null}
                    hasCredentials={!!(integrations as ProjectIntegration[]).find((i) => i.platform === "meta")}
                    currency={(integrations as ProjectIntegration[]).find((i) => i.platform === "meta")?.currency ?? null}
                    canEdit={isAdminOrSubadmin && (viewCycle.is_active || !!(viewCycle as { review_pending?: boolean | null }).review_pending)}
                  />
                </div>
                <ManualCampaignsPanel key={`manual-${viewCycle.id}`} projectId={project.id} cycleId={viewCycle.id} />
              </div>
            )}


            <div className="space-y-3">
              <h3 className="text-sm font-semibold">Configuración</h3>
              {webContext !== null && (
                <WebContextCard projectId={project.id} context={webContext} canEdit={isAdminOrSubadmin} />
              )}
              <PaidMediaContextCard projectId={project.id} context={paidMediaContext} canEdit={isAdminOrSubadmin} />
              <IntegrationsCard projectId={project.id} integrations={integrations as ProjectIntegration[]} canEdit={isAdminOrSubadmin} ai={aiPermissions} canToggleAi={isAdmin} />
            </div>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
