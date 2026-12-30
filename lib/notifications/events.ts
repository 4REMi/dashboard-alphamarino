// ============================================================
// Notification event registry — the single source of truth for what
// notifications exist in this app. This IS the documentation: every
// event this system can send lives here, typed, so notify() (see
// notify.ts) can't be called with a wrong event key or a payload
// missing a required field without TypeScript catching it.
//
// To add a new event:
//   1. Add an entry below with a `label` (Spanish, for the log/UI)
//      and a `build(data, lang)` function that returns the message text
//      in Spanish or English depending on `lang`.
//   2. Call `notify(profileId, "your_event_key", { ...data })` at
//      whatever point in the code triggers it.
// That's it — no other file needs to change. See README.md in this
// folder for the full guide and the list of what's wired up so far.
//
// Language: notify() reads the recipient's own profiles.language ("es" |
// "en", same field the dashboard UI already uses for their locale) and
// passes it to build() — each person gets notified in whatever language
// they already use, no separate notification-language setting needed.
// ============================================================

export type NotificationLang = "es" | "en"

export const NOTIFICATION_EVENTS = {
  task_assigned: {
    label: "Tarea asignada",
    build: (data: { taskTitle: string; projectName?: string }, lang: NotificationLang) =>
      lang === "en"
        ? `📋 You were assigned a task: *${data.taskTitle}*${data.projectName ? ` · ${data.projectName}` : ""}`
        : `📋 Se te asignó una tarea: *${data.taskTitle}*${data.projectName ? ` · ${data.projectName}` : ""}`,
  },
  // "Recordar" desde el modal de la tarea (sendTaskReminder en
  // lib/actions/tasks.ts): alguien del equipo le reenvía al responsable un
  // aviso de que la tarea sigue pendiente. Manual, máximo uno por hora.
  // También desde el MCP (`recordar_tarea`), que puede agregar una nota.
  task_reminder: {
    label: "Recordatorio de tarea pendiente",
    build: (data: { taskTitle: string; projectName?: string; senderName: string; dueDate?: string; note?: string }, lang: NotificationLang) =>
      (lang === "en"
        ? `⏰ ${data.senderName} is reminding you of a pending task: *${data.taskTitle}*${data.projectName ? ` · ${data.projectName}` : ""}${data.dueDate ? ` (due ${data.dueDate})` : ""}`
        : `⏰ ${data.senderName} te recuerda una tarea pendiente: *${data.taskTitle}*${data.projectName ? ` · ${data.projectName}` : ""}${data.dueDate ? ` (vence el ${data.dueDate})` : ""}`) +
      // Sin caracteres de Markdown en la nota: Telegram (parse_mode Markdown)
      // rechaza el mensaje entero si quedan sin cerrar.
      (data.note ? `\n💬 ${data.note.replace(/[*_`[\]]/g, "")}` : ""),
  },
  project_member_added: {
    label: "Agregado a proyecto",
    build: (data: { projectName: string }, lang: NotificationLang) =>
      lang === "en"
        ? `📁 You were added to project *${data.projectName}*`
        : `📁 Te agregaron al proyecto *${data.projectName}*`,
  },
  // Three variants of the same underlying event — a task marked "pingueada"
  // (Ping) was moved to Done — chosen per recipient by
  // notifyPingedTaskCompleted (lib/actions/tasks.ts) depending on whether
  // they're the one who completed it, and whether they were targeted
  // specifically or just part of the project-wide broadcast. Replaces the
  // old decorative "Urgente" flag, which nobody actually acted on now that
  // a real notification system exists. Never blocking — Ping only narrows
  // who hears about a completion, it doesn't gate the task itself on
  // anything.
  task_pinged_completed: {
    label: "Tarea pingueada completada (equipo)",
    build: (data: { taskTitle: string; projectName: string; completedByName: string }, lang: NotificationLang) =>
      lang === "en"
        ? `🔔 *${data.taskTitle}* (pinged) was completed by ${data.completedByName} · ${data.projectName}`
        : `🔔 *${data.taskTitle}* (pingueada) fue completada por ${data.completedByName} · ${data.projectName}`,
  },
  // Sent instead of task_pinged_completed when Ping was aimed at specific
  // people rather than the whole project — makes clear this wasn't a
  // broadcast, someone pinged you directly.
  task_pinged_completed_targeted: {
    label: "Tarea pingueada completada (dirigido)",
    build: (data: { taskTitle: string; projectName: string; completedByName: string }, lang: NotificationLang) =>
      lang === "en"
        ? `🔔 You were pinged — *${data.taskTitle}* was completed by ${data.completedByName} · ${data.projectName}`
        : `🔔 Te pinguearon — *${data.taskTitle}* fue completada por ${data.completedByName} · ${data.projectName}`,
  },
  // Sent to whoever actually completed the pinged task, instead of either
  // variant above — reads as a confirmation of their own action rather
  // than news about someone else's.
  task_pinged_completed_self: {
    label: "Tarea pingueada completada (por ti)",
    build: (data: { taskTitle: string; projectName: string }, lang: NotificationLang) =>
      lang === "en"
        ? `✅ You completed a pinged task: *${data.taskTitle}* · ${data.projectName}`
        : `✅ Completaste una tarea pingueada: *${data.taskTitle}* · ${data.projectName}`,
  },
  // Bitácora — igual que Ping en tareas, opt-in por nota (nunca automático:
  // la mayoría de las notas son solo constancia interna). Sin variante
  // "self" — a diferencia de completar una tarea pingueada, quien escribe
  // la nota no necesita una confirmación de que la escribió.
  project_note_notify: {
    label: "Nota de bitácora (equipo)",
    build: (data: { projectName: string; authorName: string; body: string }, lang: NotificationLang) =>
      lang === "en"
        ? `📋 New log note in *${data.projectName}* by ${data.authorName}:\n${data.body}`
        : `📋 Nueva nota en la bitácora de *${data.projectName}*, de ${data.authorName}:\n${data.body}`,
  },
  project_note_notify_targeted: {
    label: "Nota de bitácora (dirigida)",
    build: (data: { projectName: string; authorName: string; body: string }, lang: NotificationLang) =>
      lang === "en"
        ? `📋 ${data.authorName} tagged you on a log note in *${data.projectName}*:\n${data.body}`
        : `📋 ${data.authorName} te avisó de una nota en la bitácora de *${data.projectName}*:\n${data.body}`,
  },
  // Creative Tracker — el cliente aprueba o pide cambios en un asset/script
  // desde la página pública de revisión (app/share/concepts/[projectId]),
  // sin sesión de por medio. No hay un "asignado" por asset (no existe ese
  // campo), así que siempre se avisa a todo el equipo del proyecto — mismo
  // criterio que un nuevo miembro agregado, no el targeting de Ping.
  creative_client_approved: {
    label: "Cliente aprobó un creativo",
    build: (data: { projectName: string; label: string }, lang: NotificationLang) =>
      lang === "en"
        ? `✅ Client approved *${data.label}* · ${data.projectName}`
        : `✅ El cliente aprobó *${data.label}* · ${data.projectName}`,
  },
  creative_client_changes_requested: {
    label: "Cliente pidió cambios en un creativo",
    build: (data: { projectName: string; label: string; feedback?: string }, lang: NotificationLang) =>
      lang === "en"
        ? `✏️ Client requested changes on *${data.label}* · ${data.projectName}${data.feedback ? `:\n${data.feedback}` : ""}`
        : `✏️ El cliente pidió cambios en *${data.label}* · ${data.projectName}${data.feedback ? `:\n${data.feedback}` : ""}`,
  },
  // The daily cycle check (app/api/cron/check-cycles, lib/actions/projects.ts
  // runDailyCycleCheck) fires each of these at most once per cycle — a
  // preventive heads-up ~4 days before end_date, and (only if the project
  // hasn't opted into auto-close) a single notice the day it's confirmed
  // overdue. Sent to every project member, same broadcast pattern as Ping.
  cycle_ending_soon: {
    label: "Ciclo por terminar",
    build: (data: { projectName: string; endDate: string }, lang: NotificationLang) =>
      lang === "en"
        ? `📅 The active cycle for *${data.projectName}* ends ${data.endDate} — plan the close/renewal`
        : `📅 El ciclo activo de *${data.projectName}* termina el ${data.endDate} — hay que planear el cierre/renovación`,
  },
  cycle_overdue: {
    label: "Ciclo vencido sin cerrar",
    build: (data: { projectName: string; endDate: string }, lang: NotificationLang) =>
      lang === "en"
        ? `⚠️ The cycle for *${data.projectName}* ended ${data.endDate} and is still open — close it or open the next one`
        : `⚠️ El ciclo de *${data.projectName}* terminó el ${data.endDate} y sigue abierto — ciérralo o abre el siguiente`,
  },
  cycle_auto_closed: {
    label: "Ciclo cerrado automáticamente",
    build: (data: { projectName: string; endDate: string }, lang: NotificationLang) =>
      lang === "en"
        ? `🔒 The cycle for *${data.projectName}* (ended ${data.endDate}) was closed automatically — this project has auto-close on`
        : `🔒 El ciclo de *${data.projectName}* (terminó el ${data.endDate}) se cerró automáticamente — este proyecto tiene el auto-cierre activado`,
  },
  // One of these per person, per batch — not one "task_assigned" per task.
  // Applying a phase set (at project creation, or later via "Agregar
  // fases"/"Aplicar phase set") can auto-assign many tasks by position in a
  // single shot; this collapses that into a single notification.
  project_phase_tasks_assigned: {
    label: "Fases aplicadas a proyecto",
    build: (data: { projectName: string; taskCount: number }, lang: NotificationLang) =>
      lang === "en"
        ? `📁 Phases were applied on *${data.projectName}* — you got ${data.taskCount} task${data.taskCount === 1 ? "" : "s"}`
        : `📁 Se aplicaron fases en *${data.projectName}* — te tocaron ${data.taskCount} tarea${data.taskCount === 1 ? "" : "s"}`,
  },
  // Nómina — reporte mensual de bonos (lib/actions/my-compensation.ts).
  bonus_report_submitted: {
    label: "Reporte de bonos enviado",
    build: (data: { employeeName: string; month: string; count: number }, lang: NotificationLang) =>
      lang === "en"
        ? `🎯 *${data.employeeName}* submitted their bonus report for ${data.month} (${data.count} activit${data.count === 1 ? "y" : "ies"}) — review it in Payroll`
        : `🎯 *${data.employeeName}* envió su reporte de bonos de ${data.month} (${data.count} actividad${data.count === 1 ? "" : "es"}) — revísalo en Nómina`,
  },
  bonus_report_reminder: {
    label: "Recordatorio de reporte de bonos",
    build: (data: { month: string; deadline: string }, lang: NotificationLang) =>
      lang === "en"
        ? `🗓️ Remember to send your bonus report for ${data.month} — deadline ${data.deadline}. Dashboard → My compensation`
        : `🗓️ Recuerda enviar tu reporte de bonos de ${data.month} — fecha límite ${data.deadline}. Dashboard → Mi compensación`,
  },
  bonus_report_reviewed: {
    label: "Reporte de bonos revisado",
    build: (data: { month: string; approved: number; rejected: number }, lang: NotificationLang) =>
      lang === "en"
        ? `✅ Your bonus report for ${data.month} was reviewed: ${data.approved} approved, ${data.rejected} rejected`
        : `✅ Se revisó tu reporte de bonos de ${data.month}: ${data.approved} aprobada${data.approved === 1 ? "" : "s"}, ${data.rejected} rechazada${data.rejected === 1 ? "" : "s"}`,
  },
  // Resumen diario del piloto de WhatsApp (lib/inbox/chats.ts →
  // runWhatsappDigest, desde el cron diario): qué creó, qué espera
  // aprobación y qué tareas terminadas no se le han avisado al cliente.
  // Ventas (lib/sales/sync.ts): algo que se movió en GHL necesita a una persona.
  sales_alert: {
    label: "Venta por revisar",
    build: (data: { deal: string; text: string }, lang: NotificationLang) =>
      `💼 ${lang === "en" ? "Sale" : "Venta"}: ${data.deal.replace(/[*_`[\]]/g, "")} — ${data.text}`,
  },
  whatsapp_digest: {
    label: "Resumen diario del piloto de WhatsApp",
    build: (data: { text: string }, _lang: NotificationLang) => { void _lang; return data.text },
  },
  // WP Bridge (lib/bridge/core.ts): solo para role = 'admin'. Un plugin se
  // registró, alguien fue rechazado o desactivaron el plugin en un sitio.
  bridge_site_registered: {
    label: "WP Bridge: sitio nuevo",
    build: (data: { siteUrl: string; installedBy?: string; autoApproved: boolean }, lang: NotificationLang) =>
      lang === "en"
        ? `🔌 WP Bridge installed on ${data.siteUrl}${data.installedBy ? ` by ${data.installedBy}` : ""} — ${data.autoApproved ? "auto-approved for them" : "waiting for you in Dashboard → Bridge"}`
        : `🔌 Instalaron el WP Bridge en ${data.siteUrl}${data.installedBy ? ` (${data.installedBy})` : ""} — ${data.autoApproved ? "se le autoaprobó" : "espera que abras la compuerta en Dashboard → Bridge"}`,
  },
  bridge_rejected: {
    label: "WP Bridge: intentos rechazados",
    build: (data: { siteUrl: string; count: number; who: string; pending: boolean }, lang: NotificationLang) =>
      lang === "en"
        ? `🚫 WP Bridge rejected ${data.count} call${data.count === 1 ? "" : "s"} on ${data.siteUrl} (${data.who})${data.pending ? " — the gate is still closed" : ""}`
        : `🚫 El WP Bridge rechazó ${data.count} llamada${data.count === 1 ? "" : "s"} en ${data.siteUrl} (${data.who})${data.pending ? " — la compuerta sigue cerrada" : ""}`,
  },
  bridge_deactivated: {
    label: "WP Bridge: plugin desactivado",
    build: (data: { siteUrl: string; by?: string }, lang: NotificationLang) =>
      lang === "en"
        ? `⚠️ WP Bridge was deactivated on ${data.siteUrl}${data.by ? ` by ${data.by}` : ""}`
        : `⚠️ Desactivaron el WP Bridge en ${data.siteUrl}${data.by ? ` (${data.by})` : ""}`,
  },
  bridge_full_opened: {
    label: "WP Bridge: Control total",
    build: (data: { siteUrl: string; who: string; by: string; until: string }, lang: NotificationLang) => {
      const until = new Date(data.until).toLocaleString(lang === "en" ? "en-US" : "es-MX", { timeZone: "America/Mexico_City", dateStyle: "medium", timeStyle: "short" })
      return lang === "en"
        ? `🔑 ${data.by} gave ${data.who} Full control on ${data.siteUrl} until ${until}`
        : `🔑 ${data.by} le dio Control total a ${data.who} en ${data.siteUrl} hasta ${until}`
    },
  },
  bridge_files_changed: {
    label: "WP Bridge: archivos en producción",
    build: (data: { siteUrl: string; who: string; files: string; broken: boolean }, lang: NotificationLang) =>
      lang === "en"
        ? `${data.broken ? "🚨 URGENT: a change broke the site and could not be reverted. " : "✏️ "}${data.who} changed files on ${data.siteUrl}: ${data.files}`
        : `${data.broken ? "🚨 URGENTE: un cambio rompió el sitio y no se pudo revertir. " : "✏️ "}${data.who} cambió archivos en ${data.siteUrl}: ${data.files}`,
  },
} as const

export type NotificationEventKey = keyof typeof NOTIFICATION_EVENTS
export type NotificationPayload<K extends NotificationEventKey> =
  Parameters<(typeof NOTIFICATION_EVENTS)[K]["build"]>[0]
