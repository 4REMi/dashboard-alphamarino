# Entregables del servicio — Guía para agentes

**Ruta:** dentro de `/projects/[id]` — tarjeta "Alcance del servicio"
**Para quién:** ambos, gateado por permiso (ver "Quién puede ver/hacer qué")
**Actualizado:** 2026-09-26

## Qué es y para qué sirve

Rastrea si un proyecto está cumpliendo lo que el cliente contrató — cuántas
unidades de cada entregable (videos, reportes, juntas, lo que sea) se debieron
entregar este periodo, contra cuántas realmente se han entregado. Nace de un hueco
real: con servicios recurrentes (paid media y cualquier otro de naturaleza
recurrente), a veces se entregan 4 videos cuando tocaban 3, o 5 cuando tocaban 10, y
no había ningún tracking de eso.

**Distinción conceptual — no confundir con nada más que se llame "entregable" en
este sistema.** Esto es sobre lo que el **cliente tangiblemente recibe**. Es un
sistema completamente separado de:
- `tasks.requires_deliverable` / `deliverable_instructions` — un flag en una tarea
  interna, ligado a evidencia subida por tarea (`components/projects/deliverables-
  section.tsx`, tabla `deliverables`). Eso es trabajo interno, no algo del cliente.
- `task_set_tasks` en Ops Lab — plantillas de tareas internas de onboarding/
  producción, sin ningún vínculo con esto.

**Es 100% interno.** No existe ningún portal, link o vista de cliente para esto —
nunca se expone fuera del dashboard. Es control interno del equipo, punto.

## Barra de avance y alcance obligatorio (2026-10-12)

- **La barra de la tarjeta de proyecto mide entregables, no fases.** Recurrente:
  `hechos/esperados` del periodo actual + marca de "hoy" (qué parte del periodo
  ya pasó). Color por ritmo (`scopeTone` en `lib/utils/project-signals.ts`):
  verde si va al día (o ≤10 pts detrás del tiempo), ámbar si va algo atrasado,
  rojo si va muy atrasado o el periodo anterior cerró incompleto. Si el
  proyecto solo tiene entregables "una vez", mide esos hitos (sin marca de
  tiempo). Si no hay ni ofertas ni entregables propios: estado punteado
  "Sin alcance definido" → cuenta como atención y tiene filtro propio.
  Proyecto **interno** (`projects.is_internal`, migración 114): sin barra.
- Si tiene alcance pero el periodo aún no se generó (se genera al abrir el
  proyecto), la barra queda neutra con "el periodo se abre al entrar".
- **Crear proyecto exige alcance** (admin/subadmin, que son quienes pueden
  definirlo): sección "Alcance" del modal con las ofertas del catálogo —
  solo nombre, categoría y textos de control, **nunca precios** (el subadmin
  no debe verlos) —, entregables propios, o "Proyecto interno". `createProject`
  valida en servidor y adjunta todo. Mismo requisito en MCP `crear_proyecto`.

## Rediseño 2026-09-26 (lo más reciente manda sobre lo de abajo)

- **Periodo por proyecto, no calendario** (migración 102, `lib/utils/scope-periods.ts`):
  regla en `projects.scope_period_mode` — `cycles` (los ciclos de paid media),
  `monthly` (mensual desde el día de `scope_period_anchor`), `weeks` (cada
  `scope_period_weeks` semanas desde el ancla) o `calendar`. `NULL` = automático:
  ciclos si el proyecto tiene, si no, mensual desde su fecha de inicio. Se cambia
  con el engrane de la tarjeta (admin/subadmin).
- **Cadencias**: `once` = Arranque (hito único), `monthly` = **por periodo**,
  `quarterly`/`biannual` = cada 3/6 periodos (bloques contados desde que la línea
  entró), `continuous` = parte del alcance sin conteo (se muestra como chips).
- **Texto de control** (`control_text` en cada línea de la oferta): corto, es lo que
  se ve en el proyecto. `text` queda como texto de venta (solo en hover). Viaja en
  el JSON de exportar/importar ofertas, lo propone el autollenado con IA y lo
  muestra la herramienta MCP de detalle de oferta; se edita desde Claude con `oferta_entregables` (y `crear_oferta` con `entregables`).
- **Cambios a una oferta ya adjunta**: cada línea tiene id fijo, así que editar
  texto/cantidad/cadencia nunca duplica filas. Cantidad: el periodo en curso queda
  congelado (se edita con el lápiz); los siguientes usan la nueva. Una línea
  **nueva** cuenta desde su `added_at` (fecha en que se agregó a la oferta), no
  desde que se adjuntó la oferta → no aparece en periodos pasados (y las filas en 0
  que se hubieran creado ahí se limpian solas). Una línea **quitada** deja de
  generarse pero sus periodos pasados se conservan en el historial con la etiqueta
  "ya no está en la oferta" (los hitos únicos solo si se entregaron).
  **Versiones viejas no se muestran (2026-12-03):** si la oferta se editó y una
  línea cambió de id, sus filas viejas duplicarían a la vigente. Se ocultan los
  hitos únicos viejos de una oferta que está adjunta (o con el mismo texto que una
  línea vigente) y las filas por periodo con el mismo texto que una línea vigente
  en ese periodo. Antes reaparecían al volver a adjuntar la oferta porque, sin
  ofertas, la tarjeta no mostraba nada y parecían borradas. Para lo que quede, la
  × de la fila (admin/subadmin, `deleteRemovedLineHistory`) la borra del historial
  en todos los periodos; nunca borra una línea vigente.
- **Edición manual explícita** (migración 109): el lápiz marca `text_overridden` /
  `quantity_overridden` en ese periodo. Sin la marca, la fila muestra siempre el
  texto de control actual de la oferta, y el periodo en curso (y los hitos únicos)
  toman la cantidad actual de la oferta mientras no se haya entregado nada. Antes se
  adivinaba comparando textos y un cambio en la oferta se confundía con una edición.
- **Revisión de control** (`/services/control`, botón en Servicios, admin/subadmin):
  lista de ofertas con su cobertura (control X/Y, también como insignia en cada
  tarjeta) y, por oferta, la IA propone texto de control (2-6 palabras,
  verificable), cadencia y cantidad por línea (`lib/actions/offer-control.ts`). Si el
  mismo texto de venta ya tiene control aprobado en otra oferta, se reutiliza (las
  ofertas de Paid Media comparten casi todo). Nada se guarda sin "Aplicar y seguir";
  solo cambia control_text/cadencia/cantidad, nunca el texto de venta.
- **Historial**: fila de puntos arriba, uno por periodo (máx. 12) desde que la línea
  entró al proyecto. Verde = completo, ámbar = parcial (≥50%), rojo = menos, contorno
  azul = periodo actual. Hover = qué faltó; click = ver/corregir ese periodo. Los
  pendientes de periodos pasados **solo se marcan** (no se arrastran al actual).
- **Marcar después**: marcar en un periodo ya terminado guarda `marked_late`.
- **Sobre-entrega**: sin tope ("4/3 +1"); el porcentaje del periodo no deja que la
  sobre-entrega de una línea tape lo que falta en otra.
- **Escala**: grupos plegables "Por periodo" / "Arranque" / "Continuo"; lo pendiente
  arriba y lo completo colapsado; acciones (sumar, editar, eliminar) solo al hover;
  ofertas como chips al pie, cada una con su × siempre visible para quitarla del proyecto (antes solo aparecía al hover).
- Al cambiar la regla, las filas en 0 que ya no caen en la cuadrícula se borran y se
  regeneran; las que tienen algo marcado se conservan en la base.

## Conceptos y vocabulario clave

- **Oferta de servicio** (`service_offers`, sección Servicios): define QUÉ se
  entrega — cada línea de su campo `deliverables` (JSONB) tiene `text`, `cadence`
  (once/monthly/quarterly/biannual), y ahora también `quantity` (cuántas unidades
  por periodo de esa cadencia; `null` = sin cantidad definida).
- **Oferta adjunta a un proyecto** (`project_service_offers`): un proyecto puede
  tener **varias ofertas independientes** adjuntas a la vez (muchos a muchos) — no
  una sola oferta base. Los addons (`service_addons`) no tienen entregables propios,
  quedan fuera de este tracking.
- **Periodo** (`project_deliverable_periods`): una fila por (proyecto, oferta, línea
  de entregable, periodo de calendario) — se genera sola (perezosamente) la primera
  vez que se abre la tarjeta, con la cantidad esperada precargada desde la oferta.
  El periodo es **siempre por calendario** (mes/trimestre/semestre, o un único
  periodo para "once") — deliberadamente igual para cualquier tipo de proyecto, no
  se ancla a `paid_media_cycles` ni a ningún concepto de ciclo propio de un tipo de
  proyecto en particular.
- **Cantidad esperada ajustable por periodo**: el default viene de la oferta, pero
  se puede sobreescribir para un periodo puntual sin afectar los demás ni la
  definición original en Servicios.
- **Línea sin cantidad (`quantity: null`)**: se trata como 1 unidad implícita — sí
  se rastrea, como una casilla simple de entregado/no entregado.
- **Entregable personalizado** (`project_custom_deliverables`): un entregable
  puntual de UN proyecto en particular, sin pasar por ninguna oferta del catálogo —
  para proyectos cuyo alcance no es común/repetible y no vale la pena formalizar
  como oferta reusable. Genera periodos exactamente igual que uno de catálogo, solo
  que `project_deliverable_periods.service_offer_id` queda en `null` para esas filas.
- **Edición por periodo (texto y cantidad)**: el lápiz junto a cada entregable edita
  el texto Y la cantidad esperada de **ese periodo únicamente** — nunca modifica la
  oferta del catálogo ni ningún otro proyecto. Importante: no es una sobreescritura
  permanente — la próxima vez que ese periodo se regenere (el siguiente mes/
  trimestre/etc.), vuelve a jalar el texto original de la fuente (la oferta, o la
  definición del entregable personalizado). Es deliberadamente el mismo
  comportamiento que ya tenía la edición de cantidad, no un modelo nuevo.

## Cómo hacer las acciones comunes

**Agregar cantidad a un entregable de una oferta**: en Servicios, al editar/crear
una oferta, cada línea de "Entregables" ahora tiene un campo de cantidad junto al
texto y la cadencia.

**Adjuntar una oferta a un proyecto**: botón "Agregar oferta" en la tarjeta "Alcance
del servicio" del proyecto (admin/subadmin).

**Marcar algo como entregado**: click en las casillas de la fila del entregable —
cada clic avanza/retrocede el contador de cumplido (admin/subadmin, o cualquiera con
el permiso `manage_tasks`).

**Ajustar el texto o la cantidad esperada de un periodo específico**: ícono de lápiz
junto al entregable (solo admin/subadmin) — cambia SOLO ese periodo, no la oferta ni
la definición del entregable personalizado.

**Agregar un entregable personalizado**: botón "Entregable personalizado" en la
tarjeta del proyecto (admin/subadmin) — texto, cadencia y cantidad libres, sin
ninguna oferta de por medio. Para eliminarlo, la X junto al entregable en su propia
sección "Entregables personalizados".

## Reglas y restricciones

- Quitar una oferta de un proyecto (o eliminar un entregable personalizado) **no
  borra el historial** de periodos ya generados — solo detiene la generación de
  periodos nuevos para esa línea.
- El periodo vigente se calcula siempre por calendario, para todos los tipos de
  proyecto por igual — nunca se acopla a un concepto de ciclo específico de un tipo
  de proyecto (ej. Paid Media).
- No hay cron — los periodos se generan al vuelo cuando alguien abre la tarjeta.

## Quién puede ver/hacer qué

- **Ver la tarjeta**: gateado por el permission key `view_service_deliverables`
  (`lib/permissions.ts`) — default `true` para todos los roles, pero es un override
  real: un admin puede apagarlo para una persona específica desde su perfil, igual
  que cualquier otro permission key del sistema.
- **Adjuntar/quitar oferta, agregar/eliminar entregable personalizado, editar
  texto/cantidad de un periodo**: solo admin/subadmin — es una decisión de
  alcance/contrato.
- **Marcar como entregado**: admin/subadmin, o cualquiera con `manage_tasks` — misma
  gente que ya toca el avance operativo día a día del proyecto.

## Dónde vive esto en el código

- `supabase/migrations/072_project_service_offers.sql` — tabla de ofertas adjuntas.
- `supabase/migrations/073_project_deliverable_periods.sql` — tabla de periodos.
- `supabase/migrations/074_project_custom_deliverables.sql` — entregables
  personalizados + `service_offer_id` nullable en periodos.
- `lib/actions/service-deliverables.ts` — todas las acciones (attach/detach,
  entregables personalizados, generación perezosa de periodos, marcar entregado,
  editar texto/cantidad por periodo).
- `components/projects/hub/service-deliverables-card.tsx` — la tarjeta del hub.
- `lib/actions/services.ts` — `parseDeliverables` (id/quantity por línea).
- `components/services/service-catalog-manager.tsx` — `DeliverablesEditor` (input
  de cantidad).
- `lib/types.ts` — `ServiceDeliverable`, `ProjectServiceOffer`,
  `ProjectDeliverablePeriod`, `ProjectCustomDeliverable`.
- `lib/permissions.ts` — `view_service_deliverables`.


## Por MCP
Claude puede ver el periodo actual (`entregables_proyecto`; con `completo: true` todo el alcance: continuos, hitos cumplidos e historial de periodos), palomear avance (`marcar_entregable`), ajustar cantidad/texto del periodo (`ajustar_entregable`) y agregar extras (`agregar_entregable_extra`). Mismas funciones y permisos que el Hub; queda en la bitácora.

**Bug corregido (2026-10-16):** `getScopeOverview` leía ofertas y entregables
propios con la sesión del navegador; desde el MCP (sin sesión) salían vacíos y
`entregables_proyecto` decía "no tiene entregables" aunque sí existían. Ahora
usa el mismo cliente que el resto de la función.

**Quitar por MCP (2026-10-16):** `quitar_entregable` quita un entregable propio
(por número de `entregables_proyecto` o texto; si hay varios iguales pide el
número) y borra sus filas sin avance — pensado para duplicados o cargas por
error. Lo de una oferta no se quita ahí: `quitar_oferta_de_proyecto` la
desasigna. Ambos con vista previa y solo admin/subadmin; lo ya entregado queda
como historial.

**Catálogo por MCP (2026-11-12):** además de `oferta_entregables`, el chat puede editar los demás campos de la oferta (`editar_oferta`), duplicarla como variante, ordenarla, desarchivarla y vincular add-ons — ver "Catálogo de ofertas completo" en `mcp-server.md`. Editar nombre o precio de una oferta no toca los entregables ni los periodos de los proyectos que la tienen.

**Ver y completar un periodo pasado (2026-12-02):** en proyectos de paid media, el
**Historial de Ciclos** va arriba de esta tarjeta; «Ver este ciclo» coloca toda la
página en ese ciclo (`?ciclo=…`) y esta tarjeta abre su periodo (`focus` →
`getScopeOverview(…, { focusDate })`, aunque quede fuera de los 12 visibles). Lo que
se marque ahí queda como «marcado después». Si ese periodo no tiene registrados
entregables mensuales de una oferta (o personalizados) porque se agregaron después,
aparece «Este periodo no tiene registrados N entregables de X» con el botón
**«Registrarlos en este periodo»** (admin/subadmin; `backfill: true`). Una vez
registrados, la línea cuenta desde su primer periodo con filas (historial), así que
no se borran al volver al ciclo activo. El reporte del periodo toma estos
entregables por fecha: «Actualizar datos» en el reporte los recoge.
Al volver a adjuntar una oferta que ya estuvo en el proyecto, recupera su primer
periodo (`project_service_offers.starts_on`, migración 133) y su historial.
