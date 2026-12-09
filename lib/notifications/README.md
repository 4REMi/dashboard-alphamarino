# Sistema de notificaciones

Manda notificaciones individuales por Telegram a miembros del equipo cuando les pasa
algo relevante (se les asigna una tarea, los agregan a un proyecto, etc.), sin depender
del chat único que usa el bot de automatización (`TELEGRAM_ALLOWED_CHAT_ID`).

## Cómo está armado

- **`events.ts`** — el catálogo de eventos. Es la fuente de verdad: si un evento no está
  aquí, no existe. Cada entrada tiene un `label` y un `build(data)` que arma el texto del
  mensaje. TypeScript obliga a que el payload que le pasas a `notify()` tenga exactamente
  los campos que ese evento espera.
- **`notify.ts`** — la función que se llama desde cualquier parte del código:
  `notify(profileId, "task_assigned", { taskTitle, projectName })`. Busca si esa persona
  tiene Telegram vinculado (`profiles.telegram_chat_id`), manda el mensaje si sí, y
  **siempre** deja un registro en `notification_log` (enviado / falló / sin canal
  vinculado) — nunca truena la acción que la llamó, aunque el envío falle.

## Cómo agregar un evento nuevo

1. Agrega una entrada en `NOTIFICATION_EVENTS` (`events.ts`) con su `label` y su `build()`.
2. Llama `notify(profileId, "tu_evento_nuevo", { ...datos })` en el punto del código donde
   pasa ese evento.

Nada más. No hay que tocar la tabla, ni el webhook, ni ningún otro archivo.

## Vincular Telegram (por persona, una sola vez)

Bot de la agencia: **@icebergalpha_bot** (`https://t.me/icebergalpha_bot`) — el username está
también hardcodeado en `components/employees/telegram-link.tsx` (constante `BOT_USERNAME`)
para el link directo que se muestra en pantalla. Si el bot cambia de username algún día,
actualizar en ambos lugares.

No hay forma de vincular solo con el número de teléfono — Telegram no lo permite por
privacidad. El flujo, para cualquier persona del equipo:

1. Entra a su propia ficha en Equipo (`/employees/[su-id]`) — sección "Notificaciones
   por Telegram" — y le da a **"Generar código"**.
2. Abre **@icebergalpha_bot** en Telegram (hay un link directo en esa misma pantalla).
3. Le manda ese código, tal cual, como mensaje de texto normal — vence en 15 minutos.
4. El bot le contesta confirmando y desde ahí le llegan sus notificaciones ahí.

Por dentro: `generateTelegramLinkCode` (`lib/actions/employees.ts`) guarda el código en
`profiles.telegram_link_code` / `telegram_link_code_expires_at`.
`app/api/telegram-webhook/route.ts` reconoce el mensaje como un código de vinculación
**antes** de aplicar el filtro de chat permitido (tiene que funcionar desde cualquier
chat, no solo el tuyo) — si el código es válido y no venció, guarda el `chat_id` del
remitente en `profiles.telegram_chat_id`, marca `telegram_linked_at`, y contesta confirmando.

## Desvincular

`unlinkTelegram(profileId)` (`lib/actions/employees.ts`) — lo puede hacer la propia
persona (desde su ficha) o un admin (desde Configuración → Estado de vinculación, por
ejemplo al offboardear a alguien o si perdió acceso a su teléfono). Limpia
`telegram_chat_id` y marca `telegram_unlinked_at`; `telegram_linked_at` se conserva como
histórico de la última vez que sí estuvo vinculado. Si esa persona vuelve a vincularse
después, `telegram_linked_at` se actualiza y `telegram_unlinked_at` se limpia.

## Preferencias por tipo de notificación

Cada persona (o un admin, por ella) puede apagar tipos de notificación específicos sin
desvincular su Telegram — `profiles.notification_preferences` (jsonb), mismo modelo
opt-out que `profiles.permissions`: ausente o `true` = activo, `false` explícito = apagado
para ese `event_key`. `notify()` respeta esto y lo registra en `notification_log` con
status `skipped_disabled` (distinto de `skipped_no_channel`, que es no tener Telegram
vinculado en absoluto). UI: `components/employees/notification-preferences.tsx`, reusada
tanto en la ficha propia del empleado como en la tabla de admin en Configuración.

## Idioma de la notificación

Cada evento en `events.ts` tiene su texto en español e inglés dentro del mismo
`build(data, lang)`. `notify()` lee `profiles.language` de quien recibe (el mismo
campo que ya usa el dashboard para su propio idioma de interfaz — se cambia desde su
ficha en Equipo, o un admin se lo puede cambiar ahí mismo) y le manda el mensaje en
ese idioma. No hay una preferencia de idioma separada solo para notificaciones — es
el mismo idioma que ya tiene configurado en el dashboard.

## Eventos activos hoy

| Evento (`event_key`) | Se dispara desde | Desde |
|---|---|---|
| `task_assigned` | `lib/actions/tasks.ts` — `createTask` (si trae `assignee_id`) y `updateTaskAssignee`; también `lib/telegram-bot/handlers/tareas.ts` — `handleTarea` cuando se asigna por voz/Telegram a alguien más (no en el auto-asignado a uno mismo) | 2026-09-08 |
| `task_reminder` | `lib/actions/tasks.ts` — `sendTaskReminder`, botón "Recordar" en el modal de la tarea y MCP `recordar_tarea` (con nota opcional): avisa al responsable que sigue pendiente. Solo con responsable, no Done, no a uno mismo; máximo uno por hora por tarea (`tasks.last_reminded_at`, migración 129) | 2026-11-26 |
| `project_member_added` | `lib/actions/projects.ts` — `addProjectMember` | 2026-09-08 |
| `project_phase_tasks_assigned` | `lib/actions/projects.ts` — `copyTaskSetsToProject` (usado por `createProject`, `importPhasesToProject` y `applyPhaseSetToProject`) — **una** notificación por persona con el total de tareas que le tocaron, no una por tarea, ya que aplicar un phase set puede auto-asignar decenas de tareas por puesto de golpe | 2026-09-09 |
| `task_pinged_completed` / `task_pinged_completed_targeted` / `task_pinged_completed_self` | `lib/actions/tasks.ts` — `updateTaskStatus` → `notifyPingedTaskCompleted`, cuando una tarea marcada "pingueada" (`tasks.is_pinged`) pasa a Done. `ping_recipient_ids` vacío/null = a todo `project_members` (`task_pinged_completed`); con gente específica = solo a ellos (`task_pinged_completed_targeted`). Quien completó la tarea siempre recibe la variante `task_pinged_completed_self` en vez de las otras dos, sin importar si estaba en la lista de destinatarios | 2026-09-14 |
| `cycle_ending_soon` / `cycle_overdue` / `cycle_auto_closed` | `lib/actions/projects.ts` — `runDailyCycleCheck`, llamada por `app/api/cron/check-cycles` (chequeo diario, primer cron de este proyecto) — a todo `project_members`, una sola vez por ciclo por evento (ver `docs/agent-guides/ciclos-paid-media.md`) | 2026-09-14 |

Actualiza esta tabla cada vez que agregues un evento nuevo.

## Ver qué se ha mandado

Configuración → Automatizaciones incluye la bitácora de `notification_log` — quién
recibió qué, cuándo, y si de verdad se envió o se saltó por no tener Telegram vinculado.

## Bandeja en el inicio del dashboard
Todo lo que pasa por `notify()` queda en `notification_log` y además se ve en
el inicio (`components/home/notifications-inbox.tsx`): cada persona ve solo
las suyas de los últimos 30 días, con filtros por tipo (según el prefijo del
`event_key`: `task_`, `project_`, `creative_`, `cycle_`, `bonus_`) y marca de
leído (`read_at`, migración 111). Aparece aunque la persona no tenga Telegram
conectado o haya apagado ese aviso. Un evento nuevo aparece solo; si usa un
prefijo nuevo, agrégalo a `CATS` en ese componente para su ícono y filtro.
