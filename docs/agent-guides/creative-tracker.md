# Creative Tracker — Guía para agentes

**Ruta:** dentro de un proyecto (`/projects/[id]`), pestaña de Creativos — más la
página pública de revisión de cliente, `/share/concepts/[projectId]`
**Para quién:** ambos (ver "Quién puede ver/hacer qué")
**Actualizado:** 2026-12-10

## Qué es y para qué sirve

Sistema para producir, entregar y trackear el desempeño de los creativos
publicitarios de un proyecto — conceptos → briefs (guiones adaptados con IA) →
assets (el video/imagen final subido) → aprobación del cliente → resultados/
verdict post-lanzamiento. Cuatro conceptos separados que a veces se confunden
entre sí:

- **`production_status`** (`creative_assets`) — el pipeline de producción interno:
  `Pending → In Production → In Review → Approved → Published`.
- **`client_status`** (`creative_assets.client_status`/`client_feedback`, o
  `creative_briefs.script_reviews` por script) — si el CLIENTE lo aprobó o pidió
  cambios. Independiente de `production_status`.
- **`creative_concepts.status`** — ciclo de vida del concepto, no del asset.
  Desde 2026-12-03 la tabla NO tiene columna de status: solo se marcan las
  excepciones junto al nombre (`CONCEPT_STATUS_LABELS`): "Archivado" (fila
  atenuada; además no se ofrece en Ad Lab y avisa si sigue corriendo en Meta) y
  "⭐ Evergreen" (etiqueta manual). `Active` es el normal ("Normal" en el modal) y
  no se pinta. `Transmuted` ya no se ofrece; un concepto viejo con ese valor se ve
  como normal.
- **`verdict`** — llamada de desempeño post-lanzamiento (Winner/Scale/Iterate/
  Archive), admin/subadmin only.

## Portal del cliente (`/share/concepts/[projectId]`)

**Revamp 2026-12-02** (`components/share/portal/`; los datos los sigue armando `app/share/concepts/[projectId]/page.tsx`, sin cambios):
- **Un solo layout responsivo** (`portal-app.tsx`): barra superior con progreso y botón "Revisar (n)"; navegación lateral en escritorio, barra inferior en celular; el botón "atrás" del navegador cierra la revisión/concepto en vez de salir del portal. Tokens de color propios `p-*` en `globals.css` (valores literales: el modo oscuro del sistema no afecta al portal).
- **Portada = "qué te toca hoy"** (`home.tsx`): héroe con el conteo de piezas por revisar y "Empezar revisión", carrusel de pendientes, resultados de Meta del ciclo, "El equipo está ajustando" (con el comentario del cliente), conceptos y aprobadas.
- **Modo revisión** (`review-mode.tsx`): pantalla completa, una pieza a la vez, segmentos de progreso clicables, volver a una pieza anterior y cambiar la decisión, atajos (← → · A aprobar · C cambios · Esc), resumen final. La cola es una foto de lo pendiente al abrir.
- **Pedir cambios** (`feedback-form.tsx`): motivos rápidos combinables por tipo de pieza + detalle opcional; se manda como un solo texto a `client_feedback`.
- **Guardado robusto** (`use-portal.ts`): decisión optimista; si el servidor falla se revierte esa pieza y sale un aviso (antes se quedaba "aprobada" sin guardarse).
- **Co-branding:** la barra superior muestra el logo de Alpha Marino (`workspace_settings.logo_url`, sobre ficha blanca para que un logo oscuro no se pierda) y, si el Brand Brain del proyecto tiene logo (`logo_square_url` → `logo_url` → `logo_horizontal_url`), `Alpha Marino × Cliente` con el logo del cliente. Sin logo del cliente, solo el nombre. Cambiar el logo del cliente = editarlo en su Brand Brain.
- **Inversión y reportes** (fase 2, reducido a propósito): el cliente ve solo cuánto se ha **invertido en el ciclo** (suma de `spend` de Meta; ya no impresiones, clics ni resultados) y sus **reportes entregados** (portada + sección "Reportes", con PDF/Word). Ver "Portal del cliente" en `ciclos-paid-media.md`. `PortalData.metricas` = `{ inversion, moneda }` y `PortalData.reportes` salen de `page.tsx`.
- **Vista de concepto (2026-12-02):** «Por qué esta idea» + una mini historia deslizable «La idea en tres pasos» (*A quién le hablamos* → *El problema* → *La transformación*), con la misma base que la del brief (`components/share/story-carousel.tsx`, tamaño `sm`). Se quitaron del cliente el panel de pestañas Identificación / Teoría del ángulo / Mecanismo y «Lo que prometemos» (jargon de marketing; los datos siguen en el dashboard y en el brief). En celular esta columna va **antes** de las piezas.
- **Revisión rápida:** la línea de producto se ve con su color como rótulo encima del título en el panel de decisión y en la barra superior, para que el cliente sepa de qué línea es cada pieza.
- **Barra lateral:** el estado de cada concepto es un icono, no un punto, para no confundirse con el color de la línea de marca: ojo (por revisar), lápiz (en ajustes), palomita (aprobado), hoja (sin piezas).
- **El cliente edita el guion:** en la revisión rápida y en la tarjeta del concepto, cada línea de un guion pendiente se puede editar (se marca en ámbar con el original y «Restaurar»). Con ediciones, el botón pasa a «Enviar mis cambios» y aprobar queda desactivado (también la tecla A). Se envía como un «pedir cambios» normal: el comentario lleva «Línea N: «antes» → «después»» (`components/share/portal/script-edits.ts`), más un comentario opcional; el equipo aplica las líneas editando el guion como siempre.
- **Referencias en el panel (por proyecto, migración 131 `projects.client_portal_show_references`, apagado por defecto):** interruptor junto a «Panel del cliente» (solo admin/subadmin, visible aunque el ciclo esté cerrado; acción `setClientPortalReferences`). Encendido, cada guion muestra miniaturas de su anuncio de referencia (el tropicalizado; en guiones antiguos de un solo bloque, todos los videos del brief) y de las imágenes de formato del brief, más «Ver brief completo» (`/share/brief/[token]`). Apagado, `page.tsx` no manda nada de esto al navegador. Solo se pueden abrir las que tienen copia propia en Storage (`cached_*`, no caducan); el resto es miniatura sin botón, y si no carga se quita. Si la columna no existe aún, el portal sigue igual y el interruptor avisa «Falta correr la migración 131».
- `MediaLightbox` va en `z-[80]` (antes quedaba detrás de la revisión rápida) y la revisión ignora el teclado mientras hay un visor abierto (Esc cierra solo el visor).
- Sin avisos/recordatorios al cliente (decisión de producto). Pendiente: comentarios sobre el segundo/punto de la pieza y línea de tiempo de versiones por pieza.

Rediseño 2026-09-26 (histórico; los archivos `client-portal-app.tsx`, `portal-parts.tsx` y `pieza-card.tsx` ya no existen):
- **Portada = resumen del ciclo** (escritorio y celular): fechas y días restantes,
  **métricas de Meta del ciclo** (inversión, resultados según el objetivo, costo por
  resultado, impresiones, clics — el cliente sí las ve), barra de aprobadas / en
  ajustes / pendientes, tres columnas "Te toca revisar" (ámbar), "El equipo está
  ajustando" (rojo, con su comentario recortado) y "Aprobado" (verde, galería), y
  tarjetas de los conceptos del ciclo.
- **Menú**: "Resumen del ciclo", solo líneas con conceptos del ciclo (punto de color
  por concepto según su estado) y un único **"Ciclos anteriores"** agrupado por
  ciclo, con el resumen manual (inversión/resultados) si existe.
- **Concepto**: tira del flujo (Guiones x/y → Piezas x/y · n en ajustes); piezas
  pendientes completas arriba; "en ajustes" y "aprobado" colapsados (aprobado en
  cuadrícula 9:16 con lightbox; guiones aprobados como una línea). El panel de
  estrategia se queda como estaba.
- Nombres de pieza: brief + número de pieza (antes "Video / Video"); guiones con su
  título. Aún no se muestra qué piezas están publicadas en Meta (pendiente de decidir).
- Pendiente a futuro: vista del mapa de relaciones para el cliente.

## Página pública del brief (`/share/brief/[token]`)

Para editores y creadores (y el equipo, que con sesión de admin/subadmin puede editar). Mismo sistema visual que el portal del cliente (tokens `p-*`, `components/share/portal/brand-mark.tsx` para el sello `Alpha Marino × Marca`, con el logo del Brand Brain del brief: `logo_square_url` → `logo_url` → `logo_horizontal_url`). Estructura: título + etiquetas de la idea (con la **Línea de marca**: encima del título, como etiqueta y como panel en Contexto con descripción, USPs, dolores y palabras clave de la línea), **Notas importantes** (editables por el equipo), **Para quién es este video** (`components/share/brief-story.tsx`): una mini historia que se desliza (dedo, trackpad, flechas, barra de progreso o ← →) con hasta cinco capítulos, cada uno con su color: *A quién le hablamos* (persona) → *Lo que le duele* → *A dónde queremos llevarlo* → *Por qué va a funcionar* → *Quién lo dice* (marca con logo, línea, producto, tono y hasta 3 frases de venta de la línea, con botón «Ver las referencias»). Solo salen los capítulos que tengan datos. Altura fija para no empujar las referencias; el texto baja de tamaño si es largo. **Referencias** en maestro-detalle (lista a la izquierda, video fijo + guion a la derecha; ← → cambian de referencia; "Comparar con original"; copiar guion). Funciones del equipo sin cambios: editar líneas, renombrar, eliminar referencia, "Aprobar automáticamente" y generar guion de un video. Ancho máximo 1680px.

## Carruseles (Clonar carrusel completo → asset de carrusel)

En Ad Lab, el visor de un carrusel guardado tiene "Clonar carrusel completo"
(`components/ad-lab/carousel-clone-modal.tsx`): elegir slides → adaptar la
**narrativa completa** con marca + concepto (una sola llamada que ve todos los
slides en orden) → una dirección visual compartida → generar 1 imagen por slide
(regenerar suelto) → guardar → "Enviar a proyecto" como **un solo asset**.
Cada slide es un `image_clones` hijo (`batch_id`, `slide_index`,
`source_image_url`); el asset guarda `creative_assets.carousel_urls` (migración 103;
`asset_url` = la primera). El Creative Tracker y el portal del cliente muestran los
slides en tira.

## Ver/editar guiones desde el concepto

En el modal del concepto, las pastillas "Guión #n · estado" (y el feedback del
cliente) se pueden clickear: abren `script-quick-view.tsx`, una vista ligera con la
lista de guiones del brief, el guion a todo lo ancho, "Comparar" con el original,
copiar y editar (admin/subadmin). Guardar usa `updateBriefScript` y regresa ese guion
a "pendiente" del cliente. Los borradores se conservan al cambiar de guion.

## Crear brief (modal)

`components/projects/hub/creatives/brief-creator.tsx` — pantalla casi completa en
dos columnas. Izquierda: concepto, nombre, **cerebro de marca del proyecto (fijo;
solo se elige si el proyecto no tiene)** y la bandeja de referencias elegidas, donde
cada video tiene su interruptor escrito "Tropicalizar guion" / "Solo visual".
Derecha: biblioteca por **Boards** (mosaico de 4 miniaturas, click entra al board;
se puede usar el board completo como inspiración) o por Videos / Imágenes, con
buscador, miniaturas 9:16 que se reproducen al hover y vista en grande. Si el texto
del brief falla, los videos se tropicalizan igual y se avisa
(`lib/utils/ai-json.ts` da el motivo: respuesta cortada, vacía o formato inválido).

## Conceptos y vocabulario clave

- **Revisión de un asset (`revises_asset_id`)**: subir una versión corregida de
  un asset ya NO es "crear un asset nuevo sin relación + ocultar el viejo a
  mano" — al subir, se puede elegir "¿es una revisión de otro asset?" y esa
  versión anterior se oculta del cliente automáticamente al guardar
  (`createAsset`, `lib/actions/creatives.ts`). Mismo patrón que
  `asset_copies.parent_copy_id` (el banco de copies) — la fila nueva apunta
  hacia atrás a la que reemplaza, nunca se muta la original. En la tabla
  (`assets-table.tsx`) solo se muestra la versión ACTUAL de cada cadena por
  default, con un "N revisiones anteriores" colapsable debajo — el historial
  nunca se pierde, solo se colapsa.
- **Fila de concepto, columna final (2026-12-03):** el chip de guiones (📄 N) se
  queda; el de assets ahora es un mini deck de cartas (`CreativeDeck` en
  `concepts-table.tsx`) con las miniaturas de los 3 creativos más recientes (solo
  la versión vigente de cada pieza) y el número de piezas.
- **Avisar al equipo cuando el cliente comenta**: antes, `submitClientReview`/
  `submitBriefClientReview` (`lib/actions/client-review.ts`) no avisaban a
  nadie — el equipo solo se enteraba si alguien abría el proyecto. Ahora
  disparan `notify()` (eventos `creative_client_approved`/
  `creative_client_changes_requested`, `lib/notifications/events.ts`) a TODO
  el equipo del proyecto — no hay un "asignado" por asset/script (ese campo no
  existe), así que no hay forma de dirigirlo a alguien en particular como Ping
  en tareas.
- **La página de revisión del cliente NO tiene autenticación real**:
  `/share/concepts/[projectId]` es pública, sin token firmado — solo el
  `projectId` en la URL. `client-review.ts` corre con el cliente admin sin
  ningún chequeo más allá de `client_visible = true`. Es una limitación
  preexistente, no algo que se haya tocado al agregar las notificaciones —
  vale la pena resolverla en algún momento, pero es un cambio aparte.

- **Vista inversa del link a Meta ("corriendo en vivo")**: desde que existe
  `creative_asset_meta_ads` (Hub Paid Media, migración `088`), un asset puede
  estar vinculado a un ad real de Meta que está gastando dinero HOY. La
  mayoría de los assets NUNCA se lanzan — son candidatos para revisión del
  cliente que se quedan en eso — así que esto no es "mostrar spend en todos",
  es un badge puntual (🟢 con el monto) solo en los que sí tienen link activo.
  Se calcula con `getAssetMetaLinkStatus` (`lib/actions/paid-media-performance.ts`)
  y se ve en tres lugares: la fila compacta de la tabla de conceptos (ícono
  junto al status), el grid de assets dentro del detalle de un concepto
  (badge verde en la esquina de la miniatura), y un rollup en el header
  "Assets (N)" de ese mismo detalle.
- **Alerta "archivado pero sigue corriendo"**: si un concepto está
  `Archived` y alguno de sus assets sigue con un ad ACTIVO de Meta, es una
  inconsistencia real (el cliente probablemente cree que ese material ya no
  aplica, mientras su dinero sigue gastándose) — se marca con un ícono rojo
  de alerta en la fila y un banner en el modal de detalle. No bloquea nada,
  solo avisa.
- **Las revisiones (`revises_asset_id`) NO tocan el link a Meta**: si el
  asset viejo (el que se está revisando) ya estaba corriendo como ad, ese
  vínculo se queda pegado a él — la versión nueva nace sin ningún link. El
  Hub Paid Media seguirá mostrando esa tarjeta apuntando al concepto/asset
  viejo hasta que alguien la vincule manualmente a la revisión (o la
  desvincule). Nada lo hace automático hoy.

## Cómo hacer las acciones comunes

**Subir una revisión de un asset existente**: al crear un asset nuevo (no al
editar uno existente), si ya hay otros assets en ese mismo concepto aparece un
selector "¿Es una revisión de otro asset?" — elegirlo enlaza ambos y oculta la
versión anterior del cliente automáticamente, sin pasos manuales aparte.

**Importar un video desde Google Drive (en vez de subirlo)**: «Subir asset» →
pestaña **«Desde Google Drive»** → pegar el link del archivo (o de su carpeta y
elegir el archivo) → «Revisar» (nombre, peso, duración, si ya se importó antes)
→ «Importar». Para varios a la vez: «Crear desde asset existente» (clasificador) → «O desde
Google Drive» → link de carpeta → palomear → «Importar N y clasificar». Ver la
sección «Importar desde Google Drive».

**Ver el historial de revisiones de un asset**: en la tabla de assets, el badge
"N revisiones anteriores" bajo el nombre del asset actual — clic para
expandir/colapsar, clic en una versión anterior para abrirla.

**El equipo se entera de un comentario del cliente**: automático, sin acción —
en cuanto el cliente aprueba o pide cambios desde su página de revisión, todo
el equipo del proyecto recibe la notificación por Telegram (si la tienen
vinculada).

## Reglas y restricciones

- Un asset "revisión de" solo se puede establecer AL CREAR, no editando uno ya
  existente — expresar una revisión es subir una fila nueva que apunta hacia
  atrás, no reescribir la identidad de una fila existente.
- Ocultar la versión anterior al marcar una revisión usa el mismo cliente/
  permiso ya verificado por `assertCanManageAssets` en `createAsset` — NO pasa
  por `toggleClientVisible` (que es admin/subadmin-only) para no imponer una
  restricción más estricta de la que ya tenía subir un asset.
- La notificación de comentario de cliente siempre es broadcast a todo el
  equipo del proyecto — no hay manera de dirigirla a alguien específico
  (no existe un campo de "asignado" en `creative_assets`/`creative_briefs`).

- Un asset que se sigue importando desde Drive (o cuya importación falló) no se
  puede publicar al cliente (`toggleClientVisible` lo rechaza) ni usar en Meta
  (`meta_crear_anuncio` / `meta_editar_anuncio` lo rechazan; `creativos_listos`
  lo marca).

## Quién puede ver/hacer qué

- Conceptos/briefs: admin/subadmin only.
- Assets (crear/editar/eliminar, incluyendo marcar una revisión): admin/
  subadmin, o cualquier miembro del proyecto (`assertCanManageAssets`).
- Ocultar/mostrar un asset al cliente (`toggleClientVisible`), y ver
  performance/verdict: admin/subadmin only.
- Comentar como cliente: cualquiera con el link de `/share/concepts/[projectId]`
  — sin autenticación real, ver la limitación arriba.

## Dónde vive esto en el código

- `supabase/migrations/017_creative_tracker.sql` — tablas base.
- `supabase/migrations/037_brief_client_review.sql` — `client_visible`/
  `client_status`/`client_feedback`.
- `supabase/migrations/083_creative_asset_revisions.sql` —
  `creative_assets.revises_asset_id`.
- `supabase/migrations/088_creative_performance_hub.sql` —
  `creative_asset_meta_ads` (el puente hacia el Hub Paid Media).
- `lib/actions/paid-media-performance.ts` — `getAssetMetaLinkStatus`
  (vista inversa "corriendo en vivo").
- `components/projects/hub/creatives/concepts-table.tsx` —
  `conceptLiveRollup`, el badge en el grid de assets, y el ícono/banner de
  "archivado pero sigue corriendo".
- `lib/actions/creatives.ts` — `createAsset`, `updateAsset`, `toggleClientVisible`,
  `assertCanManageAssets`, `moveAssetsToConcept` (mover un creativo con todas
  sus versiones a otro concepto sin re-subir; el brief solo se conserva si es
  del concepto destino). UI: botón "Mover" en el pie del visor del creativo (junto a Eliminar).
- `lib/actions/client-review.ts` — `submitClientReview`,
  `submitBriefClientReview`, `notifyClientReview`.
- `lib/notifications/events.ts` — `creative_client_approved`,
  `creative_client_changes_requested`.
- `components/projects/hub/creatives/assets-table.tsx` (`buildAssetChains`,
  historial colapsable) y `asset-modal.tsx` (selector "¿es una revisión de…?").
- `app/share/concepts/[projectId]/page.tsx` — la página pública de revisión.
- Importar desde Google Drive: `lib/drive/client.ts` (API de Drive),
  `lib/drive/import-jobs.ts` (cola y trabajador), `app/api/drive-import-worker/route.ts`,
  `lib/actions/drive-import.ts` (actions de la UI), `lib/mcp/drive-tools.ts` (MCP),
  migración `141_creative_assets_drive_import.sql`.

## Medalla "En Meta" por concepto
En la columna Status de cada concepto: medalla verde con punto y el **logo de cada
plataforma** donde corre hoy (Meta con # de anuncios activos; canales de campañas
manuales con su logo) — al pasar el mouse: campañas y gasto del ciclo. Logos de
`components/ui/platform-icon.tsx` (paquete @icons-pack/react-simple-icons, el mismo de Ad Lab; LinkedIn cae a la inicial).
Depende del vínculo anuncio↔creativo (`creative_asset_meta_ads`): lo subido
directo en Ads Manager sin vincular no cuenta. `conceptLiveRollup`/`LiveMedal`
en `concepts-table.tsx`.

## Barra del Creative Tracker y alta de conceptos
Junto a "Panel del cliente" (copia el link del panel del cliente) está el interruptor **«Referencias en el panel»** (admin/subadmin; ver «Portal del cliente»). Después: **"Nuevo concepto"** (modal con selector de línea y
"describe la idea → la IA llena todo") y **"Crear desde asset existente"** (el
embudo de abajo). Ya no hay acciones por línea (Nuevo/Generar) ni "Generar con
IA": el autorrelleno del modal lo reemplaza. En las filas solo quedan los
contadores de briefs/assets; subir un asset o crear un brief se hace dentro del
concepto (o con "Crear desde asset existente").

## Crear desde asset existente (videos sin brief)
Abre el embudo sin línea fija: la IA también propone la línea. Cada tarjeta
tiene **"Ver análisis completo"**: la misma ventana por capas de Ad Lab
(`ConceptAnalysisModal` en modo `asset`: sin marca inferida, "Cómo mejorarlo" en
vez de "Cómo adaptarlo", sin acciones de librería). El desglose sale en la misma
llamada de clasificación (`breakdown` en `ai_analysis`) y queda guardado: en el
visor del creativo dentro del concepto aparece **"Ver análisis"** si existe. Acepta **videos e
imágenes estáticas**: en imágenes no hay transcripción y Gemini lee la imagen y su
texto (formato, composición, gancho visual, texto literal). Por video: se sube a Storage como asset **borrador sin
concepto** (`registerUploadedAsset`), se transcribe (AssemblyAI) y Gemini 2.5
Flash lo "ve" (`lib/ai/video-understanding.ts`: escenas con tiempos, visual,
audio, texto en pantalla, formato, música, tono, efectos, gancho). Proveedor: API oficial de Gemini
(`GEMINI_API_KEY`; video embebido ≤18 MB o por Files API si es más grande; modelo:
`GEMINI_MODEL` si está definido, si no `gemini-3.8-flash`, `gemini-flash-latest` y
`gemini-3-flash-preview`; reintenta si Google está saturado).
Si falla, la tarjeta muestra el motivo exacto. APIMart
se probó y no pasa el video al modelo. Si Gemini falla, se clasifica solo con la
transcripción. Claude compara contra los conceptos del proyecto y propone
hasta 3 coincidencias con % de confianza y un concepto nuevo pre-llenado
(editable). Nada se asigna sin un clic: `assignAssetToConcept` o
`createConceptFromAsset`. Transcripción y análisis quedan en
`creative_assets.transcript` / `ai_analysis` (migración 112) para reusarlos.

## Sección «Sin concepto» (2026-12-11)
Los creativos con `concept_id` nulo (importados de Drive por MCP sin concepto,
o subidos al clasificador y nunca asignados) antes no aparecían en ninguna
parte: la tabla solo pinta creativos dentro de un concepto, y el clasificador
solo muestra lo subido en esa misma ventana. Ahora, para quien puede manejar
assets, arriba de los grupos de conceptos aparece una caja ámbar **«Sin
concepto»** (`unassigned-assets.tsx`) con sus miniaturas: se palomean y se
mueven a un concepto (`moveAssetsToConcept`, la misma acción de «Mover a otro
concepto»), o **borrar** (`deleteAssets`, con confirmación; solo del proyecto;
no toca anuncios ya creados en Meta, y su vínculo con ellos se borra en
cascada). Siguen siendo borradores ocultos al cliente. Por MCP:
`asignar_concepto_assets` (sin `asset_ids` lista los que no tienen concepto).

## Aprobación interna (sin cliente) — 2026-10-13

Para conceptos donde el cliente final no revisa, admin/subadmin aprueban desde
el modal del concepto, sin pasar por el panel del cliente:
- **Piezas**: botón "Aprobar" en cada tarjeta (`setAssetInternalApproval` en
  `lib/actions/creatives.ts`). Pone `client_status = approved` sin cambiar la
  visibilidad. Una pieza oculta y aprobada se muestra "Aprobado por el equipo"
  (verde), ya no cuenta como borrador ni como "sin publicar"; "Quitar
  aprobación" la regresa a borrador. Si luego se publica al cliente, vuelve a
  "En revisión" como siempre.
- **Guiones**: "Aprobar" / "Aprobar guiones" junto a las pastillas del brief
  (`autoApproveBriefScripts`, ahora acepta claves específicas).
- **"Aprobar todo"** en la cabecera de Assets: aprueba todas las piezas vigentes
  y todos los guiones de los briefs del concepto (pide confirmación).

## Nombres de concepto (2026-11-02)

Toda IA que propone un concepto ("Rellenar con IA", borradores, desde
creativos de Meta, clasificar un asset, Análisis de Ad Lab) usa la misma regla
(`CONCEPT_NAME_RULE`, `lib/ai/concept-naming.ts`), basada en el Creative
Strategy Engine de Motion: un concepto = Dolor/Deseo × Persona expresado con
un ángulo. Formato de control: **"<Dolor o deseo> × <Persona> — <Ángulo>"**,
concreto y buscable; sin hook, formato ni etapa de awareness (van en sus
campos). Ej.: "Miedo a empezar de cero × Principiante absoluto — Tu primera
clase es de prueba y sin compromiso" en vez de "Primera Clase Sin Experiencia".

## Constructor de guion de video paso a paso (2026-11-02)

"Agregar guión → Guión con IA" abre `ScriptBuilderModal`
(`components/projects/hub/creatives/script-builder-modal.tsx`). Basado en
runneth (Creative Strategy Engine, Hook Writing, Creative Mechanics). Pasos:
0 Base (concepto: Dolor × Persona — Ángulo, awareness, Brand Brain) → 1
Mecánica (la IA sugiere 3 de las 8: Reframe, Implied Answer, Social Witness,
Overheard, Borrowed Enemy, Trojan Horse, Contrast Without Comment, This and
a…; cada una define los beats del cuerpo) → 2 Hooks (6 con disparadores
distintos según la etapa; cada uno DICE / SE VE / TEXTO; se eligen uno o
varios = un guion por hook con el mismo cuerpo) → 3 Cuerpo (beat por beat, 2
opciones cada uno; cambiar un beat invalida los siguientes) → 4 Cierre (3
opciones según la etapa) → 5 Revisión (duración ~2.5 palabras/s y
`lintScript`: abre con la marca, frases de anuncio, sin datos concretos,
disparador repetido) y guardar al brief. "Armar todo con IA" completa lo que
falte con la opción recomendada. Acciones: `lib/actions/script-builder.ts`;
conocimiento del framework: `lib/scripts/framework.ts`. Solo video.
Se guarda como `AdCloneLine[]` con `speaker` = sección + 🎬 visual + 📝 texto.

**Vista rápida del guion (2026-11-02):** las notas de producción van aparte de
la etiqueta: `AdCloneLine.visual` (🎬 qué se ve) y `.overlay` (📝 texto en
pantalla). `lineParts()` (`lib/types.ts`) también separa el formato viejo
(todo metido en `speaker`). En la vista rápida las notas están ocultas por
defecto (botón "Notas de toma") y la sección se muestra corta, sin mayúsculas;
en la página pública del brief se ven discretas debajo de cada línea. CRUD:
editar sección y notas, agregar línea (debajo o al final), borrar y reordenar
líneas (al pasar el mouse), y borrar el guion completo del brief
(`deleteBriefReference`). Guardar regresa el guion a "pendiente".

**Duración objetivo del guion (2026-11-02):** lo primero del paso 0 es un
control de 10–90 s (atajos 15/30/45/60). A ~2.5 palabras/s (≈150 por minuto,
ritmo de anuncio) se arma un presupuesto (`wordBudget` en
`lib/scripts/framework.ts`): hook ~15 %, cierre ~20 % y el resto repartido entre
los beats de la mecánica. Cada generador recibe su máximo de palabras. Las
opciones muestran palabras y segundos; el guion en vivo tiene un medidor
contra el objetivo (verde / ámbar >100 % / rojo >115 %), y la revisión avisa si
un guion se pasa más de 15 %.

**Mecánicas completas en el constructor (2026-11-04):** cada mecánica
(`MECHANICS` en `lib/scripts/framework.ts`) trae la ficha completa de la
biblioteca Creative Mechanics: por qué funciona, etapas de awareness donde
funciona mejor, forma del hook que la abre, beats reales con **modo**
(`spoken` / `visual` sin voz / `chat` = mensajes "Nombre: mensaje"), tipo de
cierre (`cta` o `natural`: Implied Answer, Social Witness, Overheard, Trojan,
Contrast y This and a… cierran sin CTA hablado) y reglas (p. ej. Borrowed Enemy
nunca nombra al competidor; Trojan Horse muestra el producto solo en el último
20 %; Contrast sin voz). `mechanicBrief()` la pasa completa a cada prompt. Los
6 hooks comparten la forma de entrada de la mecánica y varían el disparador.
La sugerencia prioriza mecánicas de la etapa del concepto y la UI marca las
que están fuera de etapa. Beats solo visuales no gastan palabras (el
presupuesto se reparte entre los hablados); en mecánicas sin voz la duración
la marcan las tomas. Las líneas sin voz se guardan como "(sin voz)" con su toma.

**Constructor: salida estructurada y errores claros (2026-11-04):** las
llamadas de IA del constructor usan *tool use* forzado con esquema (no JSON en
texto), así no se rompen por bloques de código o comillas. Las acciones
devuelven `{ ok, data | error }` (`BuilderResult`) porque en producción Next
oculta el mensaje de los errores lanzados; la UI muestra el mensaje real.

## Briefs sin creativo — 2026-11-05

Un brief está "sin creativo" si ningún `creative_assets.brief_id` apunta a él (`briefsWithoutAssets` en concepts-table.tsx; derivado, sin campo en BD).
- Renglón del concepto: pastilla violeta clicable "Sin creativo: <brief> · N guiones →" por cada brief pendiente; abre el concepto con ese brief resaltado y centrado.
- Dentro del concepto, cada brief muestra "Sin creativo todavía" + "Subir creativo de este brief" (crea el asset ya ligado), o "N creativos ligados".

## Referencias de video del modal "Nuevo brief" — 2026-11-17

Al tropicalizar un guion desde un video de la biblioteca, los videos de los boards a veces no cargaban en el modal aunque en Ad Lab → Boards sí.
- **Causa:** un anuncio guardado puede tener su media en tres lugares: `cached_*` (copia en Storage), columnas planas `video_url`/`image_url` y, para los guardados antes del arreglo de "varias formas de Apify", **solo en `ad_snapshot`**. Boards ya leía los tres; el modal, la transcripción del brief y la página compartida solo leían los dos primeros → esos anuncios salían sin miniatura, sin reproducir, contados como imagen y sin poder transcribirse.
- **Ahora:** `lib/ad-lab/saved-ad-media.ts` (`resolveSavedAdMedia`: cached → plano → snapshot, misma prioridad que Boards) lo usan: el modal (vía `getBriefReferenceAds` / `getBoardReferenceAds` en `lib/actions/ad-lab.ts`, que resuelven en el servidor y NO mandan el snapshot al navegador — antes `getSavedAds()` traía todos los anuncios con su snapshot completo), `generateBriefContent` (transcripción), `generateReferenceScript` y `getBriefByToken` (página compartida).
- El modal ya no se queda en "Cargando…" si una carga falla: muestra el error con "Reintentar"; y si el video de la vista previa no se puede reproducir (enlace vencido de Meta) lo dice.
- Si un anuncio se guardó sin copia en Storage y su enlace original ya venció, no hay video que mostrar en ningún lado; habría que volver a guardarlo desde Discovery.

## Vista rápida de guiones: cambios que no se reflejaban — 2026-11-17

En el modal del concepto, al abrir un guion en la vista rápida (`script-quick-view.tsx`), guardar o borrar no se veía hasta recargar la página.
- **Causa:** el `brief` que recibe el visor vive en el estado del hub (`creatives-hub.tsx`), que solo se vuelve a pedir con `reload()` (llega como `onRefresh`). El visor llamaba a `router.refresh()`, que no toca ese estado: al guardar volvía a leer el texto viejo y el guion borrado seguía en la lista del padre y reaparecía al reabrir.
- **Ahora:** el visor recibe `onRefresh` (desde `BriefScriptStatus`) y lo llama tras guardar y tras borrar; además muestra al instante lo guardado (`savedLines`) sin esperar a que el hub termine de recargar. Sin `onRefresh` cae a `router.refresh()`.
- **Regla para vistas nuevas dentro del hub:** si cambian briefs, conceptos o creativos, llamar a `onRefresh` del hub — `router.refresh()` solo revalida lo renderizado en el servidor, no el estado de cliente del hub.

## Frameworks clásicos en el constructor de guiones — 2026-11-18

El paso 1 del constructor ahora se llama **Método** y ofrece dos familias con la misma forma, así que hooks, beats, cierres, presupuesto de palabras y revisión funcionan igual para las dos:
- **Frameworks clásicos** (`FRAMEWORKS` en `lib/scripts/framework.ts`, 7): Hook–Cuerpo–CTA, PAS (Problema–Agitar–Solución), AIDA (Atención–Interés–Deseo–Acción), BAB (Antes–Después–Puente), HSO (Hook–Historia–Oferta), 4 P (Promesa–Imagen–Prueba–Empujón) y Testimonio / Arco de historia. El hook cumple el primer rol del framework, los beats son los intermedios y el cierre es el CTA (su tono lo decide la etapa de awareness). Todos hablados y con CTA.
- **Mecánicas creativas** (`MECHANICS`, 8): sin cambios.
- `METHODS` / `MethodKey` / `METHOD_KEYS` es el registro unificado (cada ficha tiene `kind: "mechanic" | "framework"`). `methodBrief` arma el texto para los prompts y `methodFlow` la línea "Hook → Agitar → Solución → CTA" que muestra la pantalla.
- La IA recomienda 3 entre los 15 (`suggestMethods`) y procura incluir al menos un framework y una mecánica, para comparar un camino probado con uno creativo. El catálogo completo se despliega agrupado ("Ver los 15 métodos"); cada tarjeta lleva su etiqueta de familia, la estructura completa y en qué etapa de awareness rinde.
- **Regla en todos los frameworks: no inventar datos.** Piden pruebas, cifras y testimonios, y la IA no debe fabricarlos: si el contexto no trae el dato, deja un marcador `[así]` para que quien graba ponga el real (importante en Testimonio y HSO, que se graban con una persona de verdad).
- Para agregar un framework: una ficha más en `FRAMEWORKS` (y su clave en `FrameworkKey`); la pantalla y los prompts lo toman solos. "Crear rápido" (`SCRIPT_STRUCTURES`, `lib/constants/creatives.ts`) es otro flujo, de un solo disparo, y no cambia.
- No expuesto por MCP: el constructor paso a paso solo vive en la pantalla (`generar_guiones_ia` usa las estructuras de "Crear rápido").

## Ajustes del hook en el constructor — 2026-11-18

Dentro del constructor de guiones, el hook ahora se puede dirigir antes de generarlo. Panel "Ajustes del hook" (en el paso Método, antes de "Escribir hooks", y en el paso Hooks; se cierra al generar y su resumen queda en el encabezado). Lógica pura en `lib/scripts/hook-dials.ts`; la pantalla es `HookDialsPanel` en `script-builder-modal.tsx`; el prompt lo arma `generateHooksImpl` (`lib/actions/script-builder.ts`).
- **5 sliders (1–5; el 3 = automático):** especificidad de persona (amplia ↔ una persona y su escena), intensidad emocional (suave ↔ cruda), concretud (evocador ↔ muy concreto), curiosidad (directo ↔ misterioso) y longitud (mínima ↔ usa todo el presupuesto de palabras). Cada posición muestra su significado en vivo.
- **Disparadores** (chips, vacío = varía entre todos) y **forma de la primera frase** (pregunta, afirmación, dato, escena, demostración).
- **"Debe funcionar sin sonido":** el `overlay` lleva el hook completo (la mayoría ve el video en silencio).
- **Atajos:** Call-out a una persona, Rompe-scroll, Empático, Directo al grano (parten de automático y mueven solo lo suyo).
- **Refinar un hook:** además de "Más como este", cada hook tiene Más específico / Más corto / Más fuerte / Más curioso (`HookRefine`).
- **Regla de oro:** con todo en automático el prompt es IDÉNTICO al de antes (`hookDialsBrief` devuelve ""); solo lo que se mueve entra al prompt. "Armar todo con IA" y "Otros 6" usan los ajustes actuales; si los cambias después de generar, aparece el aviso "Cambiaste los ajustes" con botón para regenerar.
- **Los ajustes llegan del navegador:** `sanitizeDials` los vuelve a limpiar en el servidor (niveles 1–5, solo disparadores/formas válidos), así que nadie puede colar texto en el prompt.
- **Seguridad de anuncios:** con persona ≥ 4 o intensidad ≥ 4 el prompt pide encuadre condicional ("Si eres…", "Para quien…"), no afirmar ni insinuar atributos personales del espectador (salud, deudas, edad exacta, identidad, etc. — la política de atributos personales de Meta rechaza esos anuncios) y no humillar ni culpar. Con concretud ≥ 4: detalles de escena sí, estadísticas o testimonios inventados no (marcador `[dato]`).
- No se guardan en el brief: son ajustes de la sesión del constructor. No expuesto por MCP.

## Anti-tics de redacción de IA — 2026-11-18

Tres muletillas de la IA están prohibidas en todo el copy que genera el dashboard: **paralelismo negativo** («no es X, es Y», «no solo X, sino también Y», «más que un X, es un Y»), **antítesis simétrica** («menos X, más Y») y **frases cortas sueltas para dar peso** («Sin excusas. Sin vueltas.»).
- **Módulo único:** `lib/ai/writing-tics.ts` (puro, sin imports). `WRITING_RULES` es el bloque de prompt (con alternativa positiva y un ejemplo ✗/✓); `findWritingTics(texto)` es el detector por regex; `ticsFeedback` arma la corrección.
- **Dónde se aplica:** el constructor de guiones (`RULES` de `script-builder.ts`), `adaptWithClaude` y `writeScriptFromConcept` (`ad-clone.ts`), copy de assets y refinados (`generateCopyText`, `creatives.ts`) e ideas estáticas desde cero (`ad-scratch.ts`). No se aplica a los análisis (`ad-analysis`, `creative-classify`): ahí «no es X, es Y» puede ser una observación legítima.
- **Reintento automático (solo constructor de guiones):** `ask()` revisa `spoken` y `overlay` de la respuesta; si hay tics, hace UNA segunda llamada citando las frases exactas y se queda con la que tenga menos tics (si el reintento falla, devuelve la primera). Cuesta una llamada extra solo cuando hay tics.
- **Revisión:** `lintScript` avisa (warn) de los tics en hooks, cuerpo y cierre. En el texto en pantalla (`overlay`) no se revisan las frases cortas, porque ahí son normales.
- **Falsos positivos cuidados:** «antes… ahora» (BAB), «menos de 5 minutos, más de 20», «no es barato, pero…», chats «Nombre: mensaje» y CTAs cortos sueltos («Pruébalo hoy.») no se marcan. Frase suelta = ≥3 frases de ≤4 palabras seguidas, o ≥2 con una de arranque retórico (sin/solo/nada/cero/así…), o un remate así tras una oración larga.
- Para sumar un patrón: una regex más en `writing-tics.ts` y un caso en la prueba. No expuesto por MCP.

## Detalle y edición de la línea de producto en Conceptos — 2026-11-18

Para distinguir líneas parecidas (mismo cliente, servicios casi iguales) antes de crear un ángulo:
- **Encabezado de cada grupo de línea** (tabla de conceptos): ícono ℹ junto al nombre. Hover = resumen (descripción, primeros USPs y dolores); clic = ficha completa (descripción, USPs, pain points, keywords) con botón **Editar línea**.
- **Modal de un concepto:** fila "Línea" bajo el título con un chip de color + nombre de su línea (o "General"), con el mismo hover/clic.
- **Editar** abre el mismo formulario que Brand Brains (`BrandLineForm`, ahora en `components/brand-brains/brand-line-form.tsx`, con autorrelleno por IA). Solo admin/subadmin ven el botón (la RLS de `brand_lines` también lo exige). Al guardar, el cambio se ve al instante y se hace `router.refresh()`.
- Componentes: `components/projects/hub/creatives/brand-line-info.tsx` (`BrandLineInfoIcon`, `BrandLineChip`, `BrandLineDialog`). El grupo "General" no tiene línea, así que no lleva ℹ. No expuesto por MCP (ya existen `editar_brand_line` / `detalle_brand_brain`).

**Línea de marca en el brief:** `creative_briefs.brand_line_id` se hereda del concepto al crear el brief (`createBrief`). Si está vacío (briefs viejos o creados cuando el concepto aún no tenía línea), `getBriefByToken` y la generación con IA (`generateBriefContent`, `generateReferenceScript`) usan la del concepto. La migración `130_backfill_brief_brand_line.sql` rellena los briefs existentes; hay que correrla en Supabase.

## Creativos nuevos del ciclo (2026-12-02)

Para cumplir el mínimo mensual de creativos de paid media (distinto por cliente)
y no confundirlos con lo que se arrastra de meses anteriores:
- **Regla** (`lib/utils/new-creatives.ts`): una pieza (versión original + sus
  correcciones) es **nueva** en el ciclo donde nació su versión original
  (`creative_assets.cycle_id` de la original). Las versiones corregidas
  (`revises_asset_id`) **no** cuentan; una variante nueva (otro gancho/corte
  subido como asset aparte) sí.
- **Etiqueta** en cada creativo del modal del concepto: «Nuevo del ciclo»,
  «De 1–30 nov» o «Versión corregida».
- **Mover de ciclo a mano** (admin/subadmin): el selector «Producido en…» de cada
  creativo cambia el ciclo de origen de su versión original y lo registra
  también en ese ciclo (no lo quita de los ciclos donde ya aparece). Acción
  `setAssetOriginCycle`. Útil cuando se produjo a fin de mes y se subió al inicio
  del siguiente.
- **Contador** junto a «Panel del cliente»: «Creativos nuevos: 3 de 4» (verde
  si se cumplió, ámbar si falta). Tocarlo filtra el tracker a **solo nuevos**.
  La meta es por proyecto (`projects.new_creatives_goal`, migración 132; lápiz
  para editarla, vacío = sin meta; acción `setNewCreativesGoal`).
- Pendiente: mostrarlo en el repaso de cierre y llenar con este conteo el
  entregable correspondiente de «Alcance del servicio».

## Importar desde Google Drive (2026-12-10)

En vez de subir el archivo desde la computadora, se pega un link de Google Drive
y **el servidor** copia el video/imagen a Storage (`creative-assets`). El
resultado es idéntico a una subida a mano (`file_path`, `thumbnail_path`,
`asset_url`), así que transcripción, clasificación, portal del cliente y Meta
funcionan igual.

- **Dónde**: modal «Subir asset» → pestaña «Desde Google Drive» (un archivo, con
  concepto/brief/plataforma/«nueva versión de…» como siempre), y el clasificador
  «Crear desde asset existente» → «O desde Google Drive» (carpeta completa →
  borradores sin concepto que luego se clasifican con IA). También por MCP (ver la guía del MCP).
- **En segundo plano**: el asset se crea al instante como borrador con
  `import_status = 'pending'`; la tarjeta dice «Importando de Drive» y el
  Creative Tracker se refresca solo cada 5 s. El trabajador
  (`/api/drive-import-worker`, con `CRON_SECRET`, mismo patrón que la cola de
  auditorías) toma 2 a la vez y se re-despierta si quedan más. Errores
  temporales (red, límite de Google) se reintentan hasta 3 veces; si falla de
  plano, la tarjeta queda «No se pudo importar» con el motivo y **Reintentar**.
  Una importación colgada más de 6 min vuelve a la cola sola.
- **Límites**: **2 GB por video** (ajustable con `DRIVE_MAX_VIDEO_MB`; 2 GB es lo
  que acepta la Files API de Gemini para el análisis), 20 MB por imagen. La subida
  a mano desde la computadora sigue en 150 MB. Carpetas: no se recorren
  subcarpetas (se avisan), máx. 50 archivos por importación desde la UI y 30 por
  llamada del MCP.
- **Videos grandes, por trozos**: la copia Drive → Storage va en trozos de 6 MB
  con la subida reanudable (TUS) de Supabase (`lib/storage/resumable-upload.ts`),
  nunca con el archivo entero en memoria. Cada vuelta del trabajador copia hasta
  ~230 s; si no terminó, guarda el avance (`import_bytes_done`, la URL de subida
  y la ruta) y vuelve a la cola; la siguiente vuelta pide a Drive desde ese byte
  (`Range`). Un corte de red a la mitad tampoco empieza de cero, y si hubo avance
  no gasta intento. La tarjeta muestra «Importando de Drive · 45% de 1.2 GB».
  Un video de 1-2 GB puede tardar 5-10 min.
- **Supabase debe aceptar el tamaño**: Supabase → Storage → Settings → «Upload
  file size limit» (y el límite del bucket `creative-assets`, si tiene) debe ser
  ≥ el límite de arriba. Si no, la importación falla con un mensaje que lo dice.
- **Análisis con IA de videos grandes**: `describeVideo`
  (`lib/ai/video-understanding.ts`) manda los videos de más de 100 MB a la Files
  API de Gemini por trozos de 8 MB mientras los descarga (antes cargaba el video
  entero en memoria). Si no alcanza el tiempo, el análisis sigue solo con la
  transcripción, como siempre.
- **Duplicados**: se guarda `drive_file_id`; al revisar un link se avisa «Ya se
  importó a este proyecto (concepto X)». Se puede importar otra vez a propósito.
- **Miniatura**: la que genera Drive (`thumbnailLink`). Si Drive aún no la tiene
  (video recién subido), el asset queda sin miniatura.
- **Columnas** (migración 141): `source_kind` ('drive'), `drive_file_id`,
  `drive_resource_key`, `drive_file_name`, `import_status`
  (NULL = listo · pending · importing · error), `import_error`,
  `import_attempts`, `import_started_at`, y para continuar copias a medias
  `import_upload_url`, `import_target_path`, `import_bytes_done`,
  `import_bytes_total`.
- **Permiso**: el mismo que subir un asset (admin/subadmin o miembro del proyecto).

### Configuración (una sola vez, admin)

Variables de entorno en Vercel (con una basta):
- `GOOGLE_SERVICE_ACCOUNT_JSON` — la llave `.json` de una **cuenta de servicio** de
  Google Cloud con la **API de Google Drive** activada (el JSON tal cual o en
  base64). Es gratis. Ve lo que se comparta con su correo (`client_email`, lector)
  y también los archivos «cualquiera con el enlace». Si los clientes/editores
  trabajan en una Unidad compartida de la agencia, basta con agregar ese correo a
  la Unidad una vez.
- `GOOGLE_DRIVE_API_KEY` (opcional) — clave de API como respaldo para archivos
  «cualquiera con el enlace».
- `CRON_SECRET` (ya existe) — para despertar al trabajador; sin ella, la
  descarga corre en la misma petición que importó.

Si falta todo, el modal y el MCP responden «La importación desde Google Drive no
está configurada». Si un archivo es privado y no está compartido con la cuenta de
servicio, el error dice con qué correo compartirlo.

