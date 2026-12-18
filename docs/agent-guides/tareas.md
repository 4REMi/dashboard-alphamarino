# Tareas — Guía para agentes

**Ruta:** `/tasks`
**Para quién:** ambos (admin ve más — ver "Quién puede ver/hacer qué")
**Actualizado:** 2026-12-18

## Qué es y para qué sirve

`/tasks` es el punto central para ver y gestionar pendientes — tanto los que
pertenecen a un tablero de proyecto compartido con el equipo, como los que son
puramente personales de quien los ve. No es el único lugar donde existen tareas: el
tablero de tareas dentro de cada proyecto (`/projects/[id]`) sigue siendo donde vive
la ejecución día a día de un proyecto estandarizado — `/tasks` es la vista que cruza
TODOS los proyectos a la vez, más la lista personal, en un solo lugar.

El problema que resuelve: antes de esto, ver "qué tengo pendiente" implicaba entrar
proyecto por proyecto. Ahora hay una pantalla de overview (un recuadro por proyecto +
uno para lo personal) con el conteo de pendientes de cada quien, y un flujo de
"Captura rápida" para dictar/escribir varios pendientes de golpe sin tener que
navegar a cada proyecto uno por uno.

## Conceptos y vocabulario clave

- **Tarea**: registro en la tabla `tasks`. Puede o no tener `project_id`.
- **"Mi lista"**: la vista personal de quien está viendo la pantalla — tareas sin
  proyecto, o tareas ligadas a un proyecto pero marcadas `is_personal`. Cada persona
  tiene su propia "Mi lista"; nunca es compartida ni visible para otros (salvo el
  admin vía la auditoría de Equipo, ver abajo).
- **Personal (`is_personal`)**: una tarea puede tener un proyecto real asignado Y
  estar marcada como personal al mismo tiempo. Esto la saca del tablero compartido
  del proyecto (nadie del equipo la ve ahí, no cuenta en el progreso del proyecto),
  pero la mantiene agrupada bajo ese proyecto dentro de "Mi lista", para dar
  contexto. Úsalo para detalles menores que no le importan al resto del equipo pero
  sí están ligados a un proyecto real. Sin proyecto, una tarea ya es personal por
  definición — el toggle solo es relevante cuando SÍ hay proyecto.
- **Captura rápida**: un flujo de dictado/texto libre (botón en la esquina superior
  de `/tasks`) que interpreta un párrafo largo y lo desglosa en varias tareas y/o
  notas de bitácora de distintos proyectos a la vez. Nada se crea hasta que se
  confirma cada item en una vista previa editable.
- **Alcance visible** ("Visible para el equipo" / "Solo yo la veo"): en Captura
  rápida, cada tarea con proyecto muestra explícitamente su alcance (equivalente al
  toggle `is_personal`) — nunca es un default silencioso, siempre hay que verlo y
  confirmarlo.
- **Captura rápida desde cualquier página**: botón flotante morado abajo a la
  derecha + atajo Ctrl/⌘+J en todo el dashboard (`components/tasks/global-quick-capture.tsx`,
  montado en `app/(dashboard)/layout.tsx`). Abre el mismo modal; los datos se
  cargan al abrirlo (`getQuickCaptureData`, mismos proyectos visibles que /tasks).
  En /tasks no aparece (ya está el botón de la página).
- **Pre-rellenado de la IA en Captura rápida**: además de proyecto, responsable y
  fecha, la IA propone la **descripción** a su criterio: pendiente corto → vacía
  o una línea; pendiente largo → título corto y accionable + descripción
  desarrollada (contexto y pasos numerados, sin inventar datos; prompt en
  `lib/telegram-bot/classify.ts`). La tarjeta muestra un avance de 3 líneas de
  la descripción sin abrir "Más detalles". También propone el
  **ping** (si pides que te avisen al terminar, con a quién). Mismo motor para el
  dashboard y el MCP (`lib/standup-core.ts`).
- **Modelo de Captura rápida** (desde 2026-12-18): Claude Sonnet 5.5 con effort
  `low` y salida estructurada (`output_config.format` con JSON schema; Sonnet 5.5
  rechaza forzar una herramienta). Antes era Sonnet 4.6. El costo de cada
  interpretación se ve en `/actividad-ia` → Costos, separado en "Captura rápida ·
  Dashboard" y "Captura rápida · MCP" (`captura_rapida.dashboard` / `.mcp`). El
  paso de confirmar no llama a la IA.
- **"Más detalles" en Captura rápida**: cada tarjeta de tipo tarea trae, colapsado
  por default, un desplegable con descripción, SOP, checklist, y Ping — los mismos
  campos que ya existen en una tarea normal, pero que la IA de clasificación nunca
  intenta extraer del dictado (deliberado: la gran mayoría de dictados se resuelven
  solo con el título, y forzar a la IA a inventar descripción/checklist/ping
  agregaría costo y ruido para el caso raro). Quedan vacíos/apagados hasta que
  alguien los abre y los llena a mano. Un punto violeta junto al enlace avisa si una
  tarjeta colapsada ya tiene algo cargado ahí. El toggle de Ping (y su selector de
  destinatarios específicos) solo aparece si la tarea tiene proyecto — sin uno no
  hay a quién avisar.
- **Ping (`is_pinged`)**: reemplaza la antigua bandera "Urgente" (que nadie usaba en la
  práctica ahora que existe el sistema de notificaciones). Ícono de campana, junto al
  checkbox de estado en cada fila. Cuando una tarea pingueada se marca "Hecho", se
  notifica por Telegram — por default a TODOS los miembros del proyecto, incluyendo a
  quien la completó — una confirmación explícita de que algo importante ya se cerró,
  sin que nadie tenga que estar viendo el dashboard. Solo existe con proyecto (no
  tiene a quién notificar sin uno) — el toggle no aparece en tareas sin `project_id`.
- **Destinatarios específicos de un Ping (`ping_recipient_ids`)**: opcional, nunca
  bloqueante — al pingar una tarea real puedes elegir "Todo el equipo" (default) o
  "Personas específicas" y marcar de la lista de miembros del proyecto quién necesita
  enterarse. No crea ninguna dependencia entre tareas, solo afina a quién le llega el
  aviso. Quien completa la tarea siempre recibe su propia confirmación
  (`task_pinged_completed_self`) sin importar si estaba en la lista.
- **El mismo patrón, reusado en la bitácora de proyecto**: avisar por Telegram de
  una nota de bitácora (`project_log_entries.notify_team`/`notify_recipient_ids`)
  es opt-in con la misma mecánica — "Todo el equipo" o gente específica, con el
  mismo `PingRecipientsPicker`. Sin la variante "self" (quien escribe la nota no
  necesita confirmación de su propia acción). Ver `docs/agent-guides/mcp-server.md`
  para el detalle completo (incluye por qué Telegram NO lo tiene).
- **Bitácora: fecha de evento, categoría y edición.** Cada nota (`project_log_entries`)
  tiene, además de `created_at` (cuándo se escribió), un `event_date` opcional
  (DATE — cuándo pasó lo que describe, para registrar algo que ya sucedió, ej. "el
  cliente pasó el dominio hace dos semanas") y una `category` opcional de un set
  fijo (`Decisión`/`Bloqueo`/`Cliente`/`Interno`, con su propio color, no derivado
  del texto). El autor de una nota (o un admin) puede editar body/fecha/categoría
  después de crearla vía `updateLogEntry` — editar NUNCA re-dispara notificación,
  eso solo pasa al crearla.
- **Tres caminos a "Hecho", un solo disparador de Ping**: una tarea puede llegar a
  Done por cambio de estado explícito, por completar su checklist (auto-completado),
  o por voz ("tarea completada" en Telegram). Los tres pasan por `finalizeTaskDone`
  (`lib/actions/tasks.ts`) — si algún día se agrega un cuarto camino a Done, tiene
  que pasar por ahí también o el Ping de ese camino no se dispara (bug real que ya
  pasó: el auto-completado por checklist y el completado por voz escribían
  `status: "Done"` directo a la tabla, sin pasar por la lógica de notificación).
- **Ping desde Operaciones (plantillas)**: `task_set_tasks.is_pinged` +
  `ping_position_ids` — una tarea de plantilla puede traer Ping activado por default,
  dirigido a puesto(s) en vez de personas (una plantilla no conoce gente real todavía).
  Al aplicar la plantilla a un proyecto (`copyTaskSetsToProject`), el/los puesto(s) se
  resuelven contra el equipo real de ESE proyecto — si nadie del proyecto tiene ese
  puesto, cae de regreso a avisar a todo el equipo en vez de perderse el aviso.
- **Tarea huérfana**: una tarea sin `project_id` Y sin `assignee_id`. Es
  estructuralmente invisible en cualquier otra vista (no cae en ningún tablero de
  proyecto ni en ninguna "Mi lista"). Pasa cuando algo dictado por voz no menciona
  proyecto ni responsable Y el auto-asignado falló (ver "Reglas y restricciones").

## Cómo hacer las acciones comunes

**Ver mis pendientes**: entra a `/tasks`, clic en "Mi lista" — agrupa automáticamente
por proyecto (más un grupo "Sin proyecto"), no es una lista plana.

**Ver el tablero de un proyecto específico**: clic en su recuadro en el overview.
Muestra solo las tareas NO personales de ese proyecto (las marcadas `is_personal` de
ese proyecto solo se ven en "Mi lista" de quien las tenga asignadas).

**Crear una tarea puntual**: botón "+ Nueva Tarea" (arriba a la derecha, en overview
o dentro de un proyecto). Si se crea desde `/tasks`, se puede elegir el proyecto (o
dejarla sin proyecto); si se crea desde dentro de un proyecto, ya queda ligada a ese
proyecto automáticamente.

**Volcar varios pendientes de golpe (Captura rápida)**: botón "Captura rápida" en el
overview. Escribe/dicta libremente mencionando proyectos, personas, fechas — el
sistema separa automáticamente tareas vs. notas de bitácora por proyecto. Revisa la
vista previa (proyecto/responsable/alcance de cada item, todo editable), descarta lo
que no aplique, y confirma. El panel se puede minimizar (clic afuera, o el botón de
colapsar) sin perder lo escrito — solo "Cancelar" descarta de verdad.

**Agregar descripción/SOP/checklist a una tarea desde Captura rápida**: clic en "Más
detalles" dentro de la tarjeta de esa tarea (antes de confirmar) — despliega
descripción, selector de SOP y un editor simple de checklist (texto + toggle
bloqueante). Se guarda junto con el resto al confirmar esa tarjeta.

**Expandir todo un tablero de golpe**: botón "Expandir todo"/"Colapsar todo" en la
barra de cada tabla de tareas. En "Mi lista" hay un botón adicional arriba que
expande TODAS las tablas de todos los proyectos a la vez.

**Crear una tarea por voz (Telegram/Vowen)**: dicta de forma natural, mencionando
proyecto/responsable si aplica — no hace falta decir "crea una tarea", cualquier
pendiente implícito ya se clasifica como tarea. Para marcarla personal por voz, hay
que decirlo explícito ("que esto quede solo para mí", "no es para el equipo") —
nunca se infiere del contenido.

## Reglas y restricciones

- **Sin proyecto mencionado por voz → se auto-asigna a quien dictó**, vía la
  variable de entorno `TELEGRAM_BOT_AUTHOR_ID`. Si esa variable no está configurada
  (o apunta a un perfil inválido), la tarea queda huérfana — invisible en cualquier
  parte del dashboard. El overview de `/tasks` muestra un aviso admin-only si esto
  llega a pasar, con una tabla editable para asignarlas ahí mismo.
- **`is_personal` por voz solo aplica si hay proyecto mencionado.** Sin proyecto, el
  flag no tiene efecto (ya es personal por sí sola).
- **Una nota de bitácora SIEMPRE necesita proyecto.** No existe "nota personal
  suelta" — si no se puede resolver el proyecto, Captura rápida bloquea la
  confirmación hasta que se elija uno o se descarte esa nota.
- **El toggle "Personal" NO aparece dentro del hub de un proyecto** (solo en
  `/tasks`) — es intencional: dentro de un proyecto estandarizado, cualquier tarea
  que un empleado cree ahí se espera que sea del tablero compartido, sin la opción
  de sacarla de ahí sin querer.
- **La vista de auditoría "Equipo" (admin-only) es editable, no de solo lectura**:
  se puede eliminar una tarea de un empleado directamente ahí (con confirmación), o
  marcarla como hecha en un clic sin tener que rastrear a la persona — pensado para
  limpiar/resolver pendientes mal dictados por voz sin ensuciarle la lista a nadie.
- Cambiar de proyecto (crear uno nuevo, mover una tarea) **no tiene una acción de
  "cambiar el project_id de una tarea existente"** todavía — solo se define al
  crearla.

## Quién puede ver/hacer qué

- **Empleado**: ve su propia "Mi lista" y los proyectos donde es miembro. No ve la
  sección "Equipo" del overview.
- **Admin**: ve todos los proyectos activos (sea miembro o no), más la sección
  "Equipo" — chips con el conteo de pendientes de cada persona, que llevan a una
  tabla editable (eliminar tarea) de esa persona. También ve el aviso de tareas
  huérfanas si existen.

## Dónde vive esto en el código

- `components/tasks/tasks-client.tsx` — overview, detalle por proyecto, "Mi lista"
  agrupada, auditoría de Equipo, aviso de huérfanas.
- `components/tasks/task-table.tsx` — tabla de tareas reusable (agrupación por
  estado/fase, modal de detalle, checklist, toggle Personal).
- `components/tasks/task-form.tsx` — formulario de creación/edición.
- `components/tasks/standup-dump.tsx` — Captura rápida.
- `lib/actions/tasks.ts` — `createTask` (acepta `sop_id` y `checklist_items_json`
  opcionales, además de los campos base), `updateTask`, `deleteTask`,
  `updateTaskPinged`, `getMyPendingTaskCount`, etc. `finalizeTaskDone` es el único
  punto que marca Done + dispara Ping — usado por `updateTaskStatus`,
  `syncTaskStatusFromChecklist`, y `markTaskDoneFromBot` (Telegram).
- `lib/telegram-bot/handlers/tareas.ts` — `handleTareaCompletada` resuelve quién
  completa la tarea por `profiles.telegram_chat_id` (fallback `TELEGRAM_BOT_AUTHOR_ID`)
  y llama `markTaskDoneFromBot`.
- `supabase/migrations/075_task_ping_flag.sql` — renombra `tasks.is_urgent` →
  `tasks.is_pinged`. Solo afecta la tabla `tasks` — `task_set_tasks` y las tablas de
  Ops Lab conservan su propio `is_urgent` sin tocar (concepto de plantilla, no de
  tarea viva; nunca se hereda al crear una tarea real desde una plantilla).
- `supabase/migrations/076_task_ping_targeting.sql` — `tasks.ping_recipient_ids`
  (destinatarios específicos, opcional) + `task_set_tasks.is_pinged`/
  `ping_position_ids` (default de Ping en plantillas de Operaciones).
- `components/tasks/ping-recipients-picker.tsx` — selector "Todo el equipo" /
  "Personas específicas", reusado en `task-form.tsx` y el modal de detalle de
  `task-table.tsx`. Llama `getProjectMembers` (`lib/actions/projects.ts`) para listar
  al equipo real del proyecto.
- `components/operations/operations-lab.tsx` — `EditTaskModal` trae el mismo
  concepto para plantillas, pero por puesto (`positions`) en vez de personas.
- `lib/actions/projects.ts` — `resolvePingRecipients` (junto a `resolveAssignment`,
  mismo `positionToMembers`) resuelve los puestos de una plantilla contra el equipo
  real al aplicar un task set (`copyTaskSetsToProject`).
- `lib/actions/standup.ts` — clasificación de Captura rápida (`processStandup`).
- `lib/telegram-bot/handlers/tareas.ts` — creación/completado de tareas por voz.
- `lib/telegram-bot/classify.ts` — clasificador de mensajes (incluye el campo
  `personal` para el flag por voz).
- `supabase/migrations/070_task_personal_scope.sql` — columna `tasks.is_personal`.
- `lib/notifications/` — `task_assigned` se dispara al asignar (por dashboard o por
  voz a alguien más, no en auto-asignación a uno mismo).

## Quitar fases de un proyecto — 2026-10-14

Botón **"Editar fases"** en el Hub Proyecto (admin/subadmin, junto a "Agregar
fase"): lista las fases con su número de tareas; al quitar una con tareas se
elige moverlas a otra fase, dejarlas sin fase o eliminarlas
(`deleteProjectPhase(phaseId, projectId, tasksTo)`). Las fases restantes se
renumeran. Se reordenan arrastrando (asa a la izquierda; `reorderProjectPhases`). Para reemplazar fases: quitar aquí y agregar con "Agregar fase".

## "Notificar al equipo" al agregar/aplicar fases — 2026-10-14

"Agregar fase" y "Aplicar fases" en proyectos existentes traen el interruptor
**Notificar al equipo**, apagado por defecto. Apagado: las tareas de plantilla
se crean y se asignan por puesto igual, pero nadie recibe el aviso
`project_phase_tasks_assigned`. Encendido: un aviso por persona con su total.
(`notifyTeam` en `importPhasesToProject` / `applyPhaseSetToProject` /
`copyTaskSetsToProject`; crear proyecto sigue avisando siempre.) Reordenar o
quitar fases nunca avisa.

**Quitar varias fases (2026-10-16):** en "Editar fases" cada fase tiene
checkbox; al marcar una o más aparece un panel con un selector por cada fase
con tareas (mover a una fase que se queda / dejar sin fase / eliminarlas) y el
botón "Quitar N fases" (`deleteProjectPhases`). Si se eliminan tareas pide
confirmación.

## Equipo → persona (admin) — 2026-10-16

`components/tasks/team-member-view.tsx`. Pestañas **Pendientes** (agrupadas:
Vencidas / Esta semana / Después / Sin fecha) y **Hechas** (últimos 14 días,
con "Reabrir"). Marcar como hecha ya no la desaparece: se queda tachada con
"Deshacer" y pasa a Hechas. Clic en la tarea abre el mismo `TaskDetailModal`
de los proyectos (con el proyecto de esa tarea): editar todo, reasignar,
fecha, checklist, entregable. Cada fila muestra proyecto, checklist x/y, si
pide entregable, aviso, "sin movimiento N d" (≥7 días) y la primera línea de
la descripción. En el resumen, el número rojo es solo de **vencidas**.
Fechas: migración 117 (`tasks.updated_at` automático y `completed_at` al pasar
a Done; se limpia al reabrir).

**Entregable en Captura rápida (2026-10-20):** la IA marca `requiere_entregable`
(+ instrucciones) cuando el texto pide que se entregue/suba/adjunte un
resultado; en "Más detalles" hay un botón "Pide entregable" con campo de qué
se entrega. Antes siempre se creaban sin entregable. Igual en el MCP
`captura_rapida` (📎 en la vista previa).

## Por MCP: editar y eliminar tareas — 2026-11-17

Claude puede editar una tarea ya creada (`editar_tarea`: título, descripción, estado, fecha, responsable, ping, entregable, checklist) y borrarla (`eliminar_tarea`, solo admin). Mismas acciones y reglas que la UI; detalle en `mcp-server.md` ("editar_tarea y eliminar_tarea"). **Regla del servidor:** borrar una tarea es solo de admin (antes solo lo escondía el botón; `deleteTask` ahora lo exige).

## "Recordar" (buzz) desde el modal de la tarea — 2026-11-26

En el encabezado del modal de detalle (junto a cerrar) hay un botón **Recordar**
(campana). Le manda al responsable un aviso de que la tarea sigue pendiente
(evento `task_reminder`: Telegram + bandeja del inicio), con quién lo envía,
proyecto y fecha límite si la hay. Reglas (las valida el servidor,
`sendTaskReminder` en `lib/actions/tasks.ts`): solo aparece si la tarea tiene
responsable y no está Hecha; no se puede recordar a uno mismo; **máximo uno por
hora por tarea** (si no, dice a qué hora se puede de nuevo). Lo puede usar
cualquiera con permiso de tareas sobre ese proyecto. El modal muestra cuándo fue
el último recordatorio (`tasks.last_reminded_at`, migración 129). Es manual:
no hay recordatorios automáticos.

**Desde Claude (MCP, 2026-12-09):** `recordar_tarea` hace lo mismo que el botón
(misma action y reglas) y acepta un `mensaje` opcional que va en el aviso.
Detalle en `mcp-server.md` ("recordar_tarea").
