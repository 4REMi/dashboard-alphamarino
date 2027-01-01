# Ciclos de Paid Media — Guía para agentes

**Ruta:** dentro de `/projects/[id]` — tarjeta "Ciclo Activo" (solo proyectos de tipo Paid Media)
**Para quién:** ambos, con partes admin-only (ver "Quién puede ver/hacer qué")
**Actualizado:** 2026-12-31

## Qué es y para qué sirve

Un ciclo (`paid_media_cycles`) es el periodo mensual (u otro rango) de gestión de ads de
un proyecto — estado de campañas, creativos y conceptos del periodo (los entregables
recurrentes como reporte mensual o producción creativa viven en "Alcance del servicio",
no en el ciclo). Solo hay un
ciclo activo (`is_active = true`) por proyecto a la vez; abrir uno nuevo cierra
automáticamente el anterior. Conceptos y assets del Creative Tracker
(`creative_concepts`/`creative_assets`) se ligan a un ciclo por `cycle_id` — un simple
FK fijado al crearse, nunca recalculado a partir de las fechas.

**Las métricas reales (inversión, CTR, costo/resultado, ROAS) ya NO se capturan a
mano en esta tarjeta.** Las columnas `real_spend`/`roas_real`/`cpa_real`/`cpl_real`/
`real_results` de `paid_media_cycles` siguen existiendo en la base pero quedaron
deprecadas — el formulario que las llenaba se quitó porque duplicaba trabajo: el
"real" ahora se deriva automáticamente del sync de Meta a nivel de AD individual
(`meta_ads`/`meta_ad_daily_stats`, ver el panel "Creativos" — `components/projects/
hub/creative-performance-grid.tsx` y `lib/actions/paid-media-performance.ts`). Lo
mismo con `paid_media_context.target_roas/target_cpa/target_cpl/target_leads_per_month/
monthly_ad_budget` — quedaron deprecados sin UI; el objetivo de la cuenta ahora es
solo informativo (`main_objective`), y la vigilancia de threshold real es terreno de
reglas de agente (todavía no construidas), no de un target estático comparado a mano.

**Grid creative-first ("Creativos")**: reemplazó la tabla de campañas de Meta
(`MetaCampaignsPanel`, eliminado). La unidad primaria es el AD individual, no la
campaña — cada tarjeta trae su propia miniatura + las métricas que el proyecto
configuró mostrar (`paid_media_context.display_metrics`, picker de métricas en
"Contexto de Cuenta") + un delta de tendencia (`trend_window`: los mismos presets de
Meta Ads Manager — ayer/últimos 3-7-14 días/inicio del ciclo —, con override opcional
por campaña en `campaign_trend_overrides`).
El sync (`syncMetaAds`) trae insights con `time_increment=1` — una fila por ad por
día en `meta_ad_daily_stats` — para poder calcular esa tendencia sin depender de cada
cuándo alguien sincroniza. `creative_asset_meta_ads` es el puente many-to-many entre
un `creative_assets` (con su `concept_id`, persona, ángulo) y el `ad_id` real de Meta
en el que se volvió — se vincula desde la propia tarjeta ("Vincular a concepto"),
nunca bloqueante, nunca un paso obligatorio upstream.

**Código de color del asset** (`lib/utils/asset-review-tone.ts`, el mismo del
Creative Tracker): verde = aprobado, rojo = cambios pedidos, ámbar = borrador,
neutro = en revisión del cliente. En el modal de vincular los aprobados salen
primero y son los únicos con "Vincular"; los demás dicen "Vincular sin aprobar"
y piden confirmación. En el mapa cada asset lleva ese color, su estado escrito y
"En campaña" o "Sin ad vinculado · no se ha probado".

**Escala (cuentas con muchos creativos corriendo a la vez)**: dos cosas
pensadas para cuando una cuenta tiene 80+ creativos, no solo 4-8.
- **Campañas automáticas (2026-12-31)**: toda campaña con actividad en las fechas
  del ciclo entra sola, aunque hoy esté pausada o sea nueva. Ya no se eligen
  (antes, una campaña sin elegir se quedaba fuera del gasto sin avisar;
  `synced_campaign_ids` quedó sin uso). **"Excluir campañas"** (admin/subadmin)
  saca las que no deben contar: se guarda por proyecto en
  `paid_media_context.excluded_campaign_ids` y el panel muestra cuáles son y
  cuánto dinero queda fuera. La lista la lee el servidor en `runMetaAdsSync`:
  aplica igual en el botón, el cron y "Reparar ciclos".
- **Cuadre con Meta**: cada sync compara el gasto total de la cuenta contra lo
  registrado + lo excluido (`meta_cycle_spend_checks`, `spendGap` en
  `lib/meta/campaign-scope.ts`, tolerancia 0.5 % o 1 unidad). Si no cuadra, sale un
  aviso ámbar con la diferencia. Antes de avisar, el sync pide aparte los
  anuncios archivados o eliminados, que Meta omite por defecto.
- **Ciclos cerrados**: no se recalculan; conservan lo que tenían. Solo cambian si
  se re-sincronizan (repaso pendiente o "Reparar ciclos").
- **Videos**: cada sync copia máximo 10 videos nuevos; los demás entran en los
  siguientes y mientras se ve la miniatura.
- **Barra de orden + filtro** sobre el grid ya sincronizado — ordenar por
  "peor tendencia primero" (default, calculado sobre las métricas que el
  proyecto tenga configuradas, no una fija), por inversión, o por nombre;
  filtrar por campaña, estado, o si ya tiene concepto vinculado. Todo
  client-side sobre los datos ya traídos — no dispara ningún fetch nuevo.

## Conceptos y vocabulario clave

- **Fechas erróneas al abrir un ciclo**: pasa (alguien teclea mal el mes). Es seguro
  corregirlas después, incluso con conceptos ya activos — el vínculo concepto↔ciclo es
  por `cycle_id`, nunca por fecha, así que corregir `start_date`/`end_date` no mueve
  ningún concepto de lugar.
- **Aviso preventivo** (`cycle_ending_soon`): se manda una sola vez por ciclo, ~4 días
  antes de `end_date`, a todo el equipo del proyecto.
- **Aviso de vencido** (`cycle_overdue`): se manda una sola vez, el primer día que el
  chequeo diario detecta que `end_date` ya pasó y el ciclo sigue `is_active`. No
  insiste día tras día — la idea es un aviso, no spam.
- **Auto-cierre (`projects.auto_close_cycles`)**: opt-in por proyecto, apagado en todos
  por default. Con esto activado, un ciclo vencido se cierra solo (en vez de mandar el
  aviso de vencido) y se notifica que se cerró automáticamente. Nunca es un default
  global — cada proyecto lo decide por separado.
- **Chequeo diario** (`app/api/cron/check-cycles`): la PRIMERA pieza de infraestructura
  tipo cron de este proyecto. Nada más lo dispara — necesita un scheduler externo (ver
  "Reglas y restricciones").

## Cómo hacer las acciones comunes

**Corregir las fechas de un ciclo activo**: botón "Corregir fechas" junto al
encabezado de la tarjeta (visible solo con el permiso `edit_cycle_dates`) — abre un
mini-formulario de fecha inicio/fin. Al guardar, resetea el rastro de avisos ya
mandados para ese ciclo (para que la fecha corregida tenga su propio chequeo fresco).

**Activar/desactivar auto-cierre para un proyecto**: franja arriba de la tarjeta del
ciclo, solo visible para admin/subadmin.

**Disparar el chequeo diario manualmente** (para probar): `curl` a
`/api/cron/check-cycles` con header `Authorization: Bearer <CRON_SECRET>`.

## Reglas y restricciones

- El chequeo diario **solo considera proyectos con `status = "Active"`** — un ciclo
  vencido dentro de un proyecto ya archivado/completado no genera ningún aviso
  (nadie está trabajando ahí, no es un pendiente real de nadie).
- El chequeo diario es **idempotente por ciclo** — corre las veces que sea, cada aviso
  (`end_warning_sent_at`/`overdue_notice_sent_at`) se manda una sola vez por ciclo. No
  hay riesgo de duplicar notificaciones si se dispara más de una vez el mismo día.
- **No hay scheduler dentro de este proyecto** — `vercel.json` declara el cron
  (`"0 14 * * *"`, diario) asumiendo despliegue en Vercel con Cron Jobs habilitado. Si
  el hosting cambia, hay que apuntar cualquier scheduler externo a ese mismo endpoint
  con el mismo header.
- **Variable de entorno requerida**: `CRON_SECRET` — sin ella configurada, el endpoint
  rechaza toda petición con 500 (nunca corre sin secreto, ni por accidente).
- Cerrar un ciclo (manual o automático) nunca borra nada — solo cambia `is_active`.

## Quién puede ver/hacer qué

- **Corregir fechas de un ciclo**: gateado por `edit_cycle_dates`
  (`lib/permissions.ts`) — default `true` para admin/subadmin, `false` para empleado,
  pero es un override real por persona como cualquier otro permission key.
- **Activar auto-cierre por proyecto**: admin/subadmin únicamente.
- **Avisos de ciclo** (preventivo, vencido, auto-cerrado): a todo `project_members` del
  proyecto — mismo patrón de broadcast que Ping.

## Repaso de cierre de ciclo y membresía por ciclo

- **Conceptos y assets pueden pertenecer a varios ciclos** (`creative_concept_cycles`,
  `creative_asset_cycles`, migración 098). `cycle_id` en las tablas originales es solo el
  ciclo de origen. Un trigger registra la membresía al crear cualquier concepto/asset. Las
  consultas del tracker, del selector de vincular y del mapa leen la membresía
  (`cycleMemberIds`), con fallback al `cycle_id` si la migración no se ha corrido.
- **Cerrar un ciclo = repaso de cierre** (`components/projects/hub/cycle-review-modal.tsx`,
  `lib/actions/cycle-review.ts`), 4 pasos: resumen manual multicanal → conceptos
  (Continúa / Termina, sugeridos por "corre en Meta" o Evergreen; motivo opcional al
  terminar, se guarda en `insight`) → assets (se preseleccionan los publicados o que corren
  en Meta; los borradores no) → confirmar y abrir el siguiente ciclo. Continuar agrega
  membresía al ciclo nuevo: no copia ni mueve nada.
- **Evergreen es una etiqueta manual** (status `Evergreen`), puesta en el repaso. Ya no saca
  al concepto de su ciclo ni hay botón en el modal del concepto.
- **Cerrar sin repaso** (botón en el paso 1, o el auto-cierre del cron) deja
  `review_pending = true`: la tarjeta del ciclo pide "Hacer repaso y abrir ciclo" y
  `openNewCycle` ya no cierra en silencio el ciclo activo. `next_cycle_id` guarda a dónde se
  traspasó; desde el historial se puede corregir después (`editCarryOver`).

## Resumen del ciclo por canal

El resumen manual (repaso de cierre, paso 1, y "Editar resumen" en el Historial)
se captura **por canal**: filas de canal + inversión + resultados + ROAS opcional,
guardadas en `paid_media_cycles.channel_breakdown` (migración 100). Meta Ads se
prellena con el gasto sincronizado; los demás canales van a mano. Los totales
`real_spend`, `real_results`, `cpa_real` (inversión ÷ resultados) y `roas_real`
(ponderado por inversión) se calculan de las filas. Si un ciclo viejo solo tenía
totales, aparecen como una fila "Sin desglosar". Componente:
`components/projects/hub/channel-summary-editor.tsx`.

## Campañas manuales (canales sin integración)

Para TikTok, Pinterest u otros canales que operamos pero que todavía no están
conectados. **Internas**: el portal del cliente no las lee. Nivel **campaña**
(sin conjuntos de anuncios ni anuncios).

- Viven en el **proyecto**, no en un ciclo: tienen fecha de inicio y de fin (opcional) y
  aparecen en cada ciclo que se traslapa con esas fechas.
- **Métricas**: se captura el **acumulado a una fecha** (inversión, impresiones,
  clics, resultados + tipo de resultado libre), tal como lo muestra el Ads Manager
  del canal. Una captura por día (se reemplaza). Lo de un ciclo = última captura
  dentro del ciclo − última antes del ciclo. CTR, CPC y CPA se calculan.
- **Assets**: se vinculan assets del dashboard (con su código de color).
- **Dónde se ven**:
  - Hub: panel "Campañas manuales" bajo los anuncios de Meta. Las activas sin
    captura en 7 días salen en ámbar.
  - Mapa: botón "+ Campaña manual" y nodo violeta, con líneas desde sus assets.
  - Creative Tracker: el asset dice en qué canal corre ("Meta + TikTok Ads · $…").
  - Resumen por canal del repaso: su canal se prellena con la suma.
  - Repaso de cierre: sus conceptos cuentan como corriendo y con gasto. **No se
    puede pasar del paso 1** con una campaña manual activa sin captura al cierre;
    hay que capturarla o marcarla "Terminó".
- `external_id` queda reservado para enlazarla con la campaña real cuando exista
  la integración del canal.
- Código: migración 101, `lib/actions/manual-campaigns.ts`,
  `lib/utils/manual-campaign-calc.ts`, `components/projects/hub/manual-campaigns/`.

## Reportes (bajo demanda)

Tarjeta "Reportes" en el Hub Paid Media (`components/projects/hub/reports-card.tsx`):
"Generar reporte" con cualquier rango (ciclo actual a la fecha, ciclo anterior,
últimos 14 días o personalizado) + notas del equipo (lo que el dashboard no sabe:
llamada con el cliente, inbox, calidad de leads).
- **Datos** (`lib/actions/reports.ts` → `buildReportData`, guardados como snapshot en
  `paid_media_reports.data`, migración 106): Meta por rango (gasto, impresiones,
  alcance y frecuencia pedidos en vivo a Meta y deduplicados, CPM, clics, CTR, CPC,
  resultados según objetivo y su costo, con delta vs. el período anterior de la misma
  duración), campañas manuales por canal, consolidado si hay 2+ canales, tabla por
  campaña, top 6 creativos (miniatura del asset vinculado o de
  Meta; el de más resultados es el ganador) y entregables del período.
  Alcance, audiencia y ubicaciones se piden solo para las campañas con gasto
  registrado en el rango, para que cuadren con la inversión del reporte.
- **Narrativa**: borrador de IA con reglas propias del dashboard (solo cifras que
  existan en los datos; lo cualitativo solo si viene en las notas). Se edita sección
  por sección en `/projects/[id]/reportes/[reportId]`; "Reescribir narrativa" y
  "Actualizar datos".
- **Secciones visuales (2026-12-03), cada una con interruptor en el editor
  ("Secciones del reporte", guardado en `sections.secciones`; sin valor = incluida si
  hay datos; una sección sin datos no se puede prender):** Números clave (inversión,
  resultados, costo por resultado, ROAS si hay valor de compra, con delta), Día a día
  (barras de inversión + línea de costo por resultado acumulado), Embudo (impresiones
  → clics → visitas a la página → resultados; no aplica a objetivos de alcance),
  Quién respondió (edad × género), Dónde funcionó (% inversión vs. % resultados por
  ubicación; <3% se junta en "Otras"), Calidad de los videos (gancho 3 s, retención
  ThruPlay, completo y diagnóstico de calidad de Meta en cada creativo) y Saturación
  (frecuencia + CPM primera vs. segunda mitad). Embudo/audiencia/ubicaciones/video se
  piden en vivo a Meta al generar (`lib/meta/report-insights.ts`, sin "use server";
  si una consulta falla, esa sección sale sin datos). Gráficos = SVG puro en
  `lib/reports/charts.ts` (web/PDF inline; Word los pasa a PNG con sharp), cada uno
  con una línea de "Lectura". Reportes generados antes no traen estos datos: se
  obtienen con "Actualizar datos" (conserva tablas y secciones elegidas).
- **Salidas**: DOCX con el diseño del script canónico (`lib/reports/docx.ts`,
  `/api/reports/[id]/docx`) y PDF desde `/print/report/[id]` (mismo diseño, con
  miniaturas). Estado Borrador / Entregado.
- **Portal del cliente (2026-12-02):** "Entregar al cliente" (antes "Marcar entregado", `status = delivered`) lo publica en la sección **Reportes** del portal `/share/concepts/[projectId]`: el cliente lo ve (`/share/concepts/[projectId]/reportes/[reportId]`, para guardar como PDF) y baja el Word (`/api/share/reports/[id]/docx?p=[projectId]`). Solo salen reportes **entregados** del proyecto del enlace (`lib/reports/public.ts`); un borrador nunca. "Volver a borrador" lo retira del portal. Las notas internas (`notes`) no se muestran, solo la narrativa y los números del documento. Los reportes que ya estaban "Entregado" se vuelven visibles al desplegar esto.

## Reparar ciclos mal capturados

Botón **"Reparar ciclos"** en el Historial de Ciclos, visible para cualquier
miembro del proyecto (y admins/subadmins). Sirve para arreglar traslapes,
huecos y ciclos duplicados (caso Union Padel) sin perder datos.

- **Diagnóstico**: traslapes en rojo; huecos y duraciones fuera de 25–35 días en ámbar.
- **Editar**: cada ciclo se conserva (con fechas nuevas), se fusiona en otro o
  se elimina (solo si no tiene conceptos ni assets). Se pueden agregar ciclos
  faltantes; se crean cerrados.
- **"Proponer según corte"**: conserva los ciclos limpios del principio y, desde
  el día siguiente al último, genera periodos según el día de corte hasta cubrir
  hoy; cada ciclo existente cae en el periodo donde empieza (el primero se
  conserva, los demás se fusionan en él).
- Al fusionar se elige de qué ciclo se conserva el **resumen manual**.
- **Vista previa**: días con gasto, gasto de Meta, conceptos y assets por ciclo
  final. Las métricas diarias se reasignan por fecha; conceptos, assets, notas
  del mapa y `next_cycle_id` se mueven al ciclo destino.
- **Motivo obligatorio**. Queda en la Bitácora (categoría Interno) y en `cycle_repairs`.
- Al aplicar se re-sincronizan con Meta los ciclos nuevos o con fechas cambiadas;
  si falla, la reparación queda igual y se avisa.
- **Deshacer**: solo la última reparación, y solo si los ciclos no cambiaron
  después (no se abrió, cerró ni editó ninguno).
- **Prevención**: abrir ciclo, editar fechas y el repaso de cierre rechazan
  fechas que se traslapen con otro ciclo.

Código: `supabase/migrations/099_cycle_repairs.sql` (`apply_cycle_repair`,
`undo_cycle_repair`, atómicas), `lib/actions/cycle-repair.ts`,
`components/projects/hub/cycle-repair-modal.tsx`, `lib/utils/cycle-overlap.ts`.

## Dónde vive esto en el código

- `supabase/migrations/050_paid_media_cycle_date_ranges.sql` — `start_date`/`end_date`
  originales.
- `supabase/migrations/077_cycle_dates_and_autoclose.sql` — `projects.auto_close_cycles`
  + `paid_media_cycles.end_warning_sent_at`/`overdue_notice_sent_at`.
- `lib/actions/projects.ts` — `updateCycleDates`, `updateProjectAutoCloseCycles`,
  `runDailyCycleCheck` (llamada por el endpoint de cron), `upsertPaidMediaContext`
  (ya sin target_*), `setCampaignTrendOverride`.
- `supabase/migrations/088_creative_performance_hub.sql` — `meta_ads`,
  `meta_ad_daily_stats`, `creative_asset_meta_ads`, y las columnas nuevas de
  `paid_media_context` (`display_metrics`/`trend_window`/`campaign_trend_overrides`).
- `supabase/migrations/156_campaign_exclusions.sql` — `excluded_campaign_ids` y
  `meta_cycle_spend_checks` (la 089, `synced_campaign_ids`, quedó sin uso).
- `app/api/cron/sync-meta/route.ts` + `vercel.json` — sync automático de Meta 3 veces
  al día (01:00, 13:00, 19:00 UTC) para todos los ciclos activos de proyectos
  activos, con todas las campañas menos las excluidas. El botón "Sincronizar"
  sigue disponible; el grid muestra "Última sincronización" (`getLastMetaSync`).
- **Mapa de relaciones — selector Ciclo / Máximo** en cada nodo de campaña: "Máximo"
  muestra totales de toda la vida de la campaña y de sus ads (`date_preset=maximum`,
  igual que Ads Manager, sin % de tendencia), guardados en `meta_lifetime_stats`
  por `syncLifetimeStats` en cada sync.
- **Qué cuenta como "Resultado"** (`resolveResultSpec`/`pickResults` en `meta.ts`):
  se resuelve por ad set — evento exacto de `promoted_object` para conversiones
  (compra, lead, registro, carrito, etc. o conversión personalizada), luego
  `optimization_goal`, luego el `objective` de la campaña. Alcance/Impresiones usan
  el propio campo (costo por 1,000). Un día sin la acción esperada cuenta 0 — nunca
  caer a otra acción. Alcance/frecuencia se toman deduplicados por Meta sobre todo
  el ciclo (`meta_cycle_reach`), no se derivan de filas diarias.
- `lib/actions/meta.ts` — `syncMetaAds` (sync a nivel ad, `time_increment=1`,
  sin las campañas excluidas; mirror-ea a Storage el video de cada ad de
  video UNA sola vez, nunca en cada sync, porque el `video_url` que da Meta es
  una URL firmada que expira en horas — sin esto el video dejaba de reproducirse
  y quedaba solo la miniatura).
- `lib/actions/paid-media-performance.ts` — `getCreativePerformance` (agregación +
  cálculo de tendencia; expone `display*Url` con la preferencia YA resuelta:
  el archivo del propio asset del dashboard si el ad está vinculado, si no lo
  que trajo el sync — nunca usar `image_url`/`thumbnail_url`/`video_url` crudos
  para renderizar, siempre `display*Url`), `getLinkableAssets` (picker de
  vinculación, acotado al ciclo actual, con preview real + aviso si el asset
  ya está vinculado a otro ad), `linkAssetToMetaAd`/`unlinkAssetFromMetaAd`.
- `lib/constants/paid-media-metrics.ts` — `METRIC_DEFS` (separado de las server
  actions porque un archivo `"use server"` solo puede exportar funciones async).
- `components/projects/hub/creative-performance-grid.tsx`,
  `paid-media-context-card.tsx` (reconstruido), `paid-media-cycle-card.tsx`.
- `app/api/cron/check-cycles/route.ts` — endpoint diario, autenticado por
  `CRON_SECRET`.
- `vercel.json` — declaración del cron (`"0 14 * * *"`).
- `components/projects/hub/paid-media-cycle-card.tsx` — `CycleDatesEditor`,
  `AutoCloseCyclesSetting`, badge "Vencido".
- `lib/notifications/events.ts` — `cycle_ending_soon`, `cycle_overdue`,
  `cycle_auto_closed`.
- `lib/permissions.ts` — `edit_cycle_dates`.

## Medallas de la tarjeta del proyecto (lista de proyectos)
"Cambios pedidos" (lápiz) y "en borrador" (ojo tachado) cuentan solo lo
**vigente**: versiones no reemplazadas por una más nueva y, si hay ciclo
activo, solo creativos del ciclo activo (`creative_asset_cycles` o
`creative_assets.cycle_id`). Guiones con cambios pedidos: solo briefs de
conceptos del ciclo activo. Ver `getProjects` en `lib/actions/projects.ts`.

## Cerrar sin abrir el siguiente ciclo (2026-10-18)

El repaso trae el interruptor **"Abrir el siguiente ciclo"** (encendido por
defecto). Apagado: el ciclo se cierra con su repaso (métricas y decisiones de
conceptos se guardan igual) y el proyecto queda **sin ciclo activo** — para
pausas, clientes que pagan por campaña o el último mes de un cliente. Lo
marcado "continúa" queda en `paid_media_cycles.carry_over_pending` (migración
118) y `openNewCycle` lo pasa solo al próximo ciclo que se abra (y fija
`next_cycle_id`). Sin ciclo activo no hay alertas de ciclo.

**Ciclo cerrado con repaso pendiente (2026-10-27):** sigue editable en
"Anuncios en Meta" (sincronizar, excluir campañas, vincular) hasta que se hace
el repaso — aviso azul en vez del de "solo lectura". La sincronización
automática (3 veces al día) también lo incluye. Así una campaña de los últimos
días del ciclo entra antes del repaso. Además, sin ciclo activo la página
muestra por defecto el ciclo más reciente (antes la sección desaparecía).

**Resumen por canal sin totales "forzados" (2026-10-27):** en el paso 1 del
repaso las campañas manuales van primero ("1 · Cierra las campañas
manuales") y el resumen después. Las filas de Meta (sync) y de cada canal con
campañas manuales quedan 🔒 bloqueadas (`applyLocked` en
`channel-summary-editor.tsx`): su inversión — y en canales manuales también
resultados — sale de su origen; si no cuadra se corrige capturando en la
campaña ("¿No cuadra? Revisa las campañas"). Solo canales sin campañas
registradas se escriben a mano (✎). Una campaña activa sin corte al cierre ya
**no bloquea** "Siguiente": avisa ⚠ y la fila de su canal se guarda con
`incomplete: true` en `channel_breakdown`. ROAS sigue siendo opcional a mano.

**Reportes: tablas "Por campaña" y "Entregables" editables en presentación
(2026-10-28):** en el editor del reporte hay un bloque por tabla para darle a
cada fila un nombre más claro (vacío = el original; se muestra "Original: …"),
ocultar filas (ojo) u ocultar la tabla completa. Los números no se editan.
Se guarda en `sections.tablas` (`ReportTablesConfig` en `lib/reports/types.ts`,
claves `canal|nombre` y texto del entregable); `visibleCampaigns` /
`visibleDeliverables` lo aplican en la vista, el PDF y el DOCX, y
`regenerateReport` lo conserva al reescribir o actualizar datos.

**Reportes: "Traer estado actual" de entregables (2026-12-21):** el snapshot del
reporte congela cuánto se había cumplido de cada entregable al generarlo. Si después
se marcan entregables como cumplidos, el botón "Traer estado actual" (en el bloque
"Entregables del período" del editor) vuelve a leer SOLO `data.entregables` del
dashboard (`refreshReportDeliverables` en `lib/actions/reports.ts`) sin reescribir la
narrativa ni tocar los demás números; renombres y filas ocultas se conservan (la
clave es el texto). Si la narrativa menciona los entregables (Contexto), se corrige a
mano. Por MCP: `editar_reporte` con `actualizar_entregables: true`.

## Historial de ciclos arriba y «Ver este ciclo» (2026-12-02)

El **Historial de Ciclos** se movió al inicio del proyecto (antes de «Alcance del
servicio», fuera del Hub Paid Media) y es **solo el calendario** (ya no hay lista de
ciclos debajo). Pasar el cursor por los días de un ciclo lo resalta y abre su
**menú**; un clic/toque lo deja fijo (Esc, clic fuera o desplazar lo cierran). El
menú trae fechas y días, **«Ver este ciclo»** (coloca toda la página en él,
`?ciclo=…`: alcance del servicio abre ese periodo, Creative Tracker, «Anuncios en
Meta», campañas manuales), las métricas del resumen (inversión, ROAS, CPA,
resultados y desglose por canal) y, para admin/subadmin, «Editar resumen» (ventana
con el editor por canal) y «Hacer repaso» / «Corregir lo que pasó al siguiente
ciclo». El ciclo que se está viendo queda con borde y arriba aparece «Volver al ciclo
activo». Por teclado, el primer día de cada ciclo entra al orden de tabulación. El
Creative Tracker ya no tiene desplegable de ciclo en la vista de tabla: muestra «Ciclo …» y
«Cambiar ciclo ↑», que sube al historial. Solo la vista «Mapa» (pantalla completa, donde no
se ve el historial) conserva su selector.

**Aviso «Faltan entregables en N ciclos pasados»** (en el encabezado del historial):
fondo rojo suave con un botón por ciclo («28 oct – 26 nov · 5 pendientes») que coloca
la página en ese ciclo para completarlo en «Alcance del servicio». El menú del ciclo
en el calendario también dice «Faltan N entregables de este ciclo». Cuenta solo lo
que se registró y quedó incompleto (entregado < esperado) en ciclos ya terminados, de
líneas vigentes (ofertas adjuntas y entregables personalizados); no cuenta lo nunca
registrado ni lo de ofertas quitadas. Cálculo: `lib/deliverables/pending-by-cycle.ts`
(solo si quien ve tiene `view_service_deliverables`). Al marcar en un periodo pasado,
la tarjeta de alcance refresca la página para que el aviso se actualice.
