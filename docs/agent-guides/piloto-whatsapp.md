# Piloto de WhatsApp (extensión de Chrome) — Guía para agentes

**Ruta:** extensión de navegador (`extension/`) en `web.whatsapp.com` → rutas `/api/extension/inbox*` → tareas (`/tasks`), bitácora, tarjeta «Chats de WhatsApp» del proyecto y hub de cotizaciones (`/cotizaciones`)
**Para quién:** admin y subadmin
**Actualizado:** 2026-12-20

## Qué es y para qué sirve

Gran parte del día se va en escuchar audios y leer chats de clientes, muchos en
el WhatsApp personal del dueño, lo que lo vuelve cuello de botella. El piloto,
dentro de WhatsApp Web, **escucha las notas de voz y lee los mensajes** de un chat
o grupo y cierra el ciclo completo. El número de WhatsApp del negocio no solo
atiende clientes: también prospectos, el equipo y proveedores. Por eso cada chat
tiene un **tipo** (v0.11) y el tipo decide qué hace el piloto; la **📥 Bandeja**
junta lo que te toca en todo el número. Ciclo de un cliente:

1. **Llega el mensaje** → el panel del piloto (a la derecha de WhatsApp)
   dice «N nuevos» y se procesa con un clic, o se eligen a mano los mensajes.
2. **Decide pasos** según la configuración del chat: tarea nueva, **agregar lo
   nuevo a una tarea que ya existe** (no duplica), **marcar una tarea como hecha**
   o nota de bitácora. Todo queda **para aprobar o editar**; solo con
   **Autopiloto** activo en el chat lo seguro se hace solo.
3. **El equipo trabaja**: el responsable recibe el aviso de tarea asignada y la
   tarea trae el **texto literal** de lo que dijo el cliente.
4. **Se termina la tarea** → al abrir ese chat, el panel propone **avisarle al
   cliente** con un mensaje redactado (no se envía solo).
5. **Red de seguridad**: resumen diario por Telegram de lo que hizo, lo que espera
   aprobación y lo terminado sin avisar.

Con un **prospecto** el ciclo es de ventas: el piloto mantiene su ficha (etapa,
qué necesita, siguiente paso y fecha de seguimiento) y, cuando pide precio o
propuesta, lo manda al **hub de cotizaciones** para que no se olvide (muchos
prospectos no vienen de campañas y no están en el pipeline de GHL).

También puede **revisar el historial** de una conversación ya empezada (últimos N
días) y sacar bitácora y/o tareas de lo que ya pasó.

**Sin Chrome (Watcher, 2026-12-20):** el mismo análisis (`processInbox`)
también corre sobre los grupos donde está el número de los agentes, pedido
desde el MCP (`revisar_grupos`). Sus pasos llegan a esta misma bandeja y se
pueden aprobar aquí o con `resolver_paso`. Ver `docs/agent-guides/agentes-autonomos.md`.

## Conceptos y vocabulario clave

- **Tipo de chat** (`whatsapp_chats.kind`, migración 139): qué es el chat para el
  negocio. Los chats configurados antes de v0.11 quedaron como cliente.
  - 🟢 **Cliente**: proyecto, tareas, bitácora, avisos al cliente (todo lo de abajo).
  - 🟡 **Prospecto**: ventas (ver «Ficha de ventas»). Sin proyecto ni bitácora.
  - 🔵 **Equipo**: tareas internas; sin avisos al cliente.
  - 🟣 **Proveedor**: encargos (tareas con fecha); sin avisos al cliente.
  - ⚪ **Otro**: personal o nada del negocio; el piloto no lo procesa.
  La IA recibe reglas distintas por tipo (`kindRules` en `lib/inbox/whatsapp.ts`).
- **Sugerencia de tipo**: un chat sin configurar muestra «¿Qué es este chat?» con
  los 5 tipos y uno resaltado. `suggestKind` (`lib/inbox/board.ts`) busca primero
  coincidencias claras del nombre del chat con el equipo, proyectos, clientes
  (`customers`; si está como Prospect → prospecto) y leads abiertos del hub de
  cotizaciones (entonces lo liga al lead); si no hay, la IA lee los últimos 15
  mensajes (Claude Haiku, `WA_CLASSIFY_MODEL` para cambiarlo). Es solo sugerencia.
- **Ficha de ventas** (prospectos, migración 139): etapa (`nuevo`, `conversando`,
  `propuesta`, `negociacion`, `ganado`, `perdido`), negocio, qué necesita,
  presupuesto, origen (campaña GHL, recomendación, orgánico…), siguiente paso y
  fecha de seguimiento (`follow_up_at`). Pasos de la IA solo para prospectos:
  - `prospecto`: cambia la ficha; casi siempre propone siguiente paso + fecha.
  - `propuesta`: crea un lead en `quote_leads` con `source = 'whatsapp'` y
    estado `nuevo` (aparece en el hub de cotizaciones) y lo liga al chat
    (`quote_lead_id`); si ya tenía uno abierto, agrega lo nuevo a sus notas.
  - `tarea`: algo interno concreto (preparar demo); sin responsable → quien procesa.
  Lo que pasa después con la propuesta (enviada, ganada, perdida) se lee del lead:
  el panel muestra «📄 Propuesta por hacer / lista sin enviar / enviada». Lead
  ganado o perdido cierra la ficha. «🎉 Ganado → convertir en cliente» cierra la
  ficha como ganada y cambia el chat a cliente para elegirle proyecto.
- **Actividad** (`last_in_at` / `last_out_at`): con un chat configurado abierto, la
  extensión manda cada pocos segundos cuándo fue el último mensaje del contacto y
  el último mío (solo si cambió). La bandeja la usa para «esperan tu respuesta» y
  «se enfrían». Solo se sabe de chats que se abren en WhatsApp Web.
- **Bandeja** (`getBoard`; portada del panel sin chat abierto y botón 📥 abajo del panel): 📅 seguimientos
  de hoy o vencidos, 💬 esperan tu respuesta (el contacto escribió después que tú,
  más los chats configurados con mensajes sin leer), 📄 propuestas pendientes en
  el hub, 🧊 prospectos sin movimiento en 5 días y sin seguimiento, ⏳ por aprobar
  o avisar, 🆕 chats sin clasificar con mensajes sin leer. Clic = abre el chat
  (por nombre en la lista; si no se ve, lo escribe en el buscador). El número del
  botón suma hoy + esperan + propuestas + sin clasificar.
- **Chat configurado** (`whatsapp_chats`, migración 135): se identifica por el
  **jid** de WhatsApp cuando la página lo expone (formato viejo: 2ª parte del
  `data-id`, `…@c.us` individual, `…@g.us` grupo). La versión de WhatsApp Web de
  dic 2026 ya no lo pone en ningún lado: ahí la llave es `name:<nombre del chat>`,
  así que **renombrar el chat en WhatsApp lo desconecta** de su configuración
  (hay que configurarlo de nuevo). Campos:
  - **Proyecto**: todo va a ese proyecto salvo que el mensaje nombre otro.
  - **Modo**: `Decidir solo` (todo), `Todo a la bitácora` (solo notas),
    `Solo tareas` (tarea nueva / actualizar / completar).
  - **Tareas sin responsable van a**: p. ej. Leandro. Sin esto, una tarea sin
    responsable queda dudosa.
  - **Contexto del cliente** (migración 136): texto libre del dueño sobre las
    personas del chat (quién es quién, qué tanto sabe de lo técnico, cómo se
    expresa, cómo funcionan de verdad las cosas). Va en el prompt con más peso que
    el encuadre del contacto: tareas y notas se redactan según lo que de verdad
    hay que hacer o revisar, en lenguaje neutral; lo que es percepción del cliente
    se dice como tal («X reporta que…») y su texto literal queda en la cita.
    También ajusta la respuesta sugerida y el aviso al cliente. No es una regla
    fija (p. ej. de urgencia): sin contexto, el piloto se comporta como antes.
  - **Autopiloto: crear lo seguro sin preguntar** (`auto_create`, default no;
    la migración 137 lo apagó en todos los chats). «Procesar al abrir» se quitó
    en v0.10 (la columna `auto_process` queda, siempre en falso).
  Se guarda en el dashboard: sirve en cualquier computadora y el proyecto muestra
  sus chats en la tarjeta «Chats de WhatsApp» (solo lectura). La configuración de
  v0.8 (guardada en el navegador por nombre) se sube sola la primera vez que se
  abre ese chat.
- **Pasos** (`whatsapp_items`): cada cosa que propone el piloto, con estado
  `pending` / `done` / `discarded`. Lo pendiente vive en el dashboard: se aprueba
  desde cualquier computadora y no se pierde al recargar.
  - `tarea`: nueva. Descripción = detalle + «Lo que se dijo en WhatsApp» (cita
    textual con quién y cuándo) + `— Desde WhatsApp («chat»)`.
  - `actualizar_tarea`: lo nuevo se agrega al final de la descripción de la tarea
    existente (`— Actualización desde WhatsApp (…)`); las tareas no tienen
    comentarios.
  - `completar_tarea`: la marca como hecha (`updateTaskStatus`, respeta checklist
    obligatorio).
  - `nota_proyecto`: bitácora, categoría `Cliente`, con la fecha en que pasó.
- **No duplicar**: a la IA se le pasan las tareas del proyecto (abiertas y
  terminadas en los últimos 14 días) con referencias T1, T2…; si ya existe, debe
  actualizarla en vez de crear otra, y la respuesta sugerida usa el estado real.
- **Seguro vs. dudoso**: se ejecuta solo si la IA lo marcó con confianza `alta`,
  se resolvieron proyecto, persona y (si aplica) la tarea, y el chat tiene
  Autopiloto activo (la revisión de historial nunca lo usa). Si no (ambigüedad, dinero/precios/alcance, tarea no
  encontrada, actualizar una tarea ya terminada…), queda pendiente con la duda.
- **Aviso al cliente**: tareas creadas o actualizadas desde un chat quedan ligadas
  (`client_notice = pending`). Cuando la tarea está `Done`, el panel de ese chat
  muestra el chip «📣 N por avisar»: **Redactar aviso** (Claude, sin
  inventar links ni fechas, sin dinero) → **Pegar en el chat** (lo marca avisado),
  **Ya avisé** o **No avisar**.
- **Autor y grupos**: cada burbuja trae una etiqueta oculta con el autor
  (`<span aria-label="Calixto Serna:">`, o `You:`/`Tú:` si es mío), también en
  las notas de voz. Si falta, se usa la colita (`tail-in`/`tail-out`) o el lado
  de la pantalla. Un chat es grupo si hablan dos o más personas además de mí
  (formato viejo: `@g.us`). En el formato viejo el autor de una nota de voz salía
  del participante al final del `data-id`. La IA separa equipo de cliente, no repite lo
  que alguien del equipo ya atendió y usa `completar_tarea` si alguien del equipo
  dice que algo de la lista ya quedó.
- **Revisar historial**: días hacia atrás (1–90, hoy cuenta como 1) y qué generar
  (no depende del modo del chat). Sube por el chat hasta cargar esos días, escucha
  hasta 60 notas de voz (las más recientes) con pausas variables, las transcribe por
  tandas (`/api/extension/inbox/transcribe`) y manda todo el texto (máx. 800
  mensajes). Bitácora consolidada (una nota por tema, con fecha), solo tareas aún
  abiertas al final. Todo queda para aprobar (**Aprobar todo**). En v0.10 es
  **Elegir mensajes → Últimos días…**: carga esos días y selecciona lo no usado.
- **Mensajes usados** (`whatsapp_messages`, migración 137): cada mensaje que entró
  a un procesamiento se guarda en el dashboard (id del mensaje, transcripción si
  era nota de voz, `run_id`, cuándo y quién). Vale en cualquier computadora. En el
  chat llevan un chip **🤖✓** (tooltip: cuándo y qué salió de ahí, con estado) y
  las notas de voz usadas muestran su transcripción debajo (2 líneas, clic para
  ver todo). `whatsapp_items.run_id` liga cada paso al procesamiento que lo
  generó. Solo se marcan si el procesamiento salió bien.
- **Mensajes ignorados**: «Ignorar estos mensajes» en el panel los quita de «nuevos» sin
  procesarlos; vive solo en el navegador (`chrome.storage.local → waDone[jid]`).
  Al configurar un chat, lo ya cargado se ignora salvo los últimos 5.
- **Qué se manda al procesar**: los mensajes elegidos (o los últimos 15 nuevos)
  son lo que se procesa. Los ya usados de alrededor (hasta 20 antes y los que
  quedan en medio) van con `context: true` y su transcripción guardada, sin audio:
  el prompt los pone como «CONVERSACIÓN PREVIA» y no saca pasos de ellos.
- **Escuchar una nota de voz**: WhatsApp descifra el audio en el navegador y lo
  reproduce desde un `blob:`. `content/whatsapp-main.js` (mundo de la página)
  intercepta el siguiente `play()`, lo silencia, lee el blob y lo pausa. Se
  transcribe con Groq (Whisper `whisper-large-v3-turbo`, `GROQ_API_KEY`; muy
  rápido) y, si falta la llave o Groq falla, con Gemini (`GEMINI_API_KEY`). No se guarda.
- **Fechas de WhatsApp**: «4/12/2026» es 4 de dic o 12 de abr según el idioma de
  WhatsApp (no el de Chrome). Se deduce de las fechas del chat: si algún día pasa
  de 12 queda claro; si no, la lectura que no cae en el futuro y está más cerca de
  hoy. Al servidor se manda ya sin ambigüedad: `1:05 PM, 2026-12-04`.

## Cómo hacer las acciones comunes

**Instalar/actualizar:** es la misma extensión de Ads Manager (ver
[extension-chrome.md](./extension-chrome.md) y `extension/README.md`). Para
conservar la conexión, descomprimir la versión nueva encima de la misma carpeta y
dar ↻ en `chrome://extensions`; luego recargar WhatsApp Web.

**La interfaz (v0.12, 2026-12-11):** un **panel acoplado a la derecha**.
WhatsApp se encoge para dejarle lugar (CSS en la página: `#app` con
`width: calc(100% - 360px)`), así que no tapa ni la lista de chats ni la
conversación ni la caja de escribir. Toma los colores del tema de WhatsApp
(oscuro o claro). **⟩** lo pliega a un **riel** de 56 px con contadores
(💬 nuevos, ⏳ por aprobar, 📣 por avisar, 📥 bandeja); **aM** o **⟨** lo abre.
Plegado o abierto se recuerda en el navegador (`waPanelCollapsed`). Todo pasa
dentro del panel: configuración, resultado, por aprobar, avisos, «últimos días»
y la bandeja se abren ahí con **←** para regresar. Ya no hay barra sobre la caja
de escribir ni botón flotante de bandeja.

**Qué muestra el panel según el momento:**
- **Sin chat abierto:** la bandeja («Lo que te toca hoy»).
- **Chat sin clasificar:** «¿Qué es este chat?» con los 5 tipos como opciones
  grandes (con su explicación) y la sugerencia marcada «Sugerido» y su razón.
- **Chat configurado:** encabezado con tipo, nombre, 📁 proyecto y 👤 responsable
  (⚙️ = configurar). Debajo, en orden: mensajes nuevos (**Procesar**, Elegir
  mensajes, Últimos días…, Ignorar estos mensajes) o «✓ Al día»; **⏳ pasos por
  aprobar** → Revisar y aprobar; **📣 tareas terminadas sin avisar** → Avisar al
  cliente; **Último resultado** (para volver a verlo); en prospectos, **Ventas**
  (etapa, seguimiento, siguiente paso, propuesta); y **Lo que sabe el piloto** (el
  contexto del chat, con «Agregar contexto» si está vacío) y el chip Autopiloto.
- **Procesando:** el progreso (escuchando notas, transcribiendo, decidiendo).
- **Sin conexión con el dashboard:** qué configurar y «Reintentar».

**Configurar un chat:** abrirlo → «¿Qué es este chat?» en el panel → elegir el tipo
(la sugerencia viene marcada; **Otro** guarda directo) → completar: cliente =
proyecto, modo, responsable, contexto, Autopiloto; prospecto = etapa, negocio,
origen, qué necesita, presupuesto, siguiente paso, fecha (Mañana / En 3 días /
En 1 semana), contexto; equipo / proveedor = proyecto opcional, modo,
responsable, contexto → Guardar. Después: **⚙️** en el encabezado del panel.

**Bandeja:** portada del panel cuando no hay chat abierto, o **📥 Bandeja** abajo
del panel → ↻ para actualizar; se refresca sola cada 2 minutos. Clic en un chat
lo abre.

**Procesar:** **Procesar** (los nuevos; si son más de 15, los últimos 15).
**Elegir mensajes** → casillas junto a los mensajes no usados (Shift+clic marca
un rango) → **Procesar lo elegido**; o **Últimos días…** para revisar historial.
**Ignorar estos mensajes** quita los nuevos sin procesarlos.

**Resultado:** resumen, una tarjeta por paso (Aprobar / Editar / Descartar;
editar: tipo, título, detalle, lo que se dijo, proyecto, responsable, fecha),
**Aprobar todo / Descartar todo** y la respuesta sugerida (Pegar en el chat /
Copiar). Lo pendiente sigue en «⏳ pasos esperan tu visto bueno»; los avisos al
cliente en «📣 tareas terminadas sin avisar».

**En la lista de chats:** el punto del tipo (🟢 🟡 🔵 🟣; los «otro» sin marca), con
• si tiene mensajes sin leer; «?» = mensajes sin leer en un chat sin clasificar.

**Versión nueva:** si la del repo es más nueva que la instalada, el pie del panel
muestra «⬆ vX» (si no, la versión instalada). Con la extensión publicada en la
Chrome Web Store se actualiza sola (ver [extension-chrome.md](./extension-chrome.md)).

## Reglas y restricciones

- **Lo procesado lo leen los agentes (MCP, 2026-12-11):** `contexto_cliente`,
  `mensajes_cliente` y `briefing_cliente` (solo admin/subadmin, solo lectura)
  exponen el contexto del chat, el texto de lo procesado y el estado del
  cliente. Ver «Contexto de WhatsApp para agentes» en
  [mcp-server.md](./mcp-server.md). Lo que nadie procesó con el piloto no
  existe para ellos.

- **«No reconozco los mensajes de este chat»** (v0.11.3): hay un chat abierto
  pero `rows()` no encuentra mensajes (antes la barra se quedaba en «🤖 …» para
  siempre). Primero recargar la pestaña (tras actualizar la extensión, la página
  sigue con el script viejo). Si sigue, WhatsApp cambió su página: «Copiar
  diagnóstico» copia conteos y formas de los `data-id` (dígitos cambiados por 9,
  sin texto de mensajes) para ajustar `SEL` / `rows()`.

- **Nunca envía mensajes**: respuestas y avisos solo se pegan en la caja; la
  persona presiona enviar. Es a propósito (riesgo de cuenta y control).
- **Notas de bitácora**: el prompt prohíbe mencionar lo que se le cobra al cliente
  (fee, precios, pauta, pagos), las líneas de relleno y lo vago. Si algo de dinero
  importa, sale como tarea dudosa, nunca como nota.
- **No es 100% automático**: WhatsApp personal no tiene API que un servidor pueda
  leer; todo pasa con WhatsApp Web abierto en Chrome. Lo totalmente automático
  sería WhatsApp Business API (otro proyecto).
- **Riesgo de la cuenta**: bajo, no cero. No envía nada ni se hace pasar por un
  dispositivo; solo lee la página y da play a audios como lo haría una persona.
  Los términos de WhatsApp prohíben en general el acceso automatizado; lo más
  «robótico» es la revisión de historial, que va con pausas variables.
- **Privacidad**: mensajes y audios pasan por el dashboard, Groq o Gemini (transcripción)
  y Claude (interpretación). Los audios no se guardan; lo generado sí (tareas,
  notas, citas en `whatsapp_items`).
- Límites: 40 notas de voz sin transcribir / ~3 MB de audio y 800 mensajes /
  200 000 caracteres por envío; revisión de máx. 90 días.
- **Depende del DOM de WhatsApp Web** (dic 2026): nombre del chat
  (`[data-testid="conversation-info-header-chat-title"]`, o `#main header`), filas
  `#main [data-id]` con `data-testid="conv-msg-…"` (el `data-id` ya es solo el id
  del mensaje; el formato viejo `true_/false_<jid>_…` se sigue aceptando), autor
  (`span[aria-label$=":"]`), texto (`data-pre-plain-text`), nota de voz
  (`[data-testid="ptt_audio_body"]`, botón «Play voice message», nunca el de
  velocidad), lista de chats (`#pane-side [role=listitem|row]`, `span[title]`,
  `aria-label` con «no leído/unread»). Todo junto en `SEL`, `rows`, `isMine`,
  `playBtn`, `chatJid`, `readRows`, `placeMarks` y `placeBadges` de
  `extension/content/whatsapp.js`. Si deja de leer mensajes («Este chat todavía
  no tiene mensajes cargados» con mensajes a la vista), WhatsApp cambió el DOM:
  inspeccionar una fila y ajustar ahí. Las marcas de la lista comparan por nombre (la
  lista no expone el jid).
- Registro: cada procesamiento en `automation_logs` con `source = 'whatsapp'`
  (migración 134). Resumen diario: dentro del cron de `/api/cron/check-cycles`
  (14:00 UTC = 8:00 CDMX), evento `whatsapp_digest`, a quien procesó cada paso;
  también los seguimientos de prospectos de hoy y los prospectos que esperan
  respuesta hace más de un día (a quien configuró el chat). No se manda si no hay nada.
- Las propuestas que manda el piloto entran al hub como cualquier lead (estado
  `nuevo`); generarlas y enviarlas sigue siendo en `/cotizaciones`.

## Quién puede ver/hacer qué

La API key personal identifica a la persona. Las rutas `/api/extension/inbox*`
exigen rol admin o subadmin (`withExtensionAuth(..., "inbox")`). Tareas y notas se
crean con las actions reales (`createTask`, `updateTaskStatus`, `addLogEntry`) a
nombre de esa persona. La tarjeta del proyecto (`getProjectWhatsappChats`) y las
políticas RLS de las tablas: solo admin/subadmin.

## Dónde vive esto en el código

- `extension/content/whatsapp.js` — panel acoplado (`renderPanel` / `renderMain`
  / `renderSheet` / riel), «¿Qué es este chat?», configuración por tipo, lectura
  de mensajes, selección, marcas 🤖✓ y transcripciones, marcas en la lista,
  actividad, bandeja, historial, aprobar, avisos. El acomodo junto a WhatsApp
  está en `applyLayout` (si WhatsApp cambia su contenedor raíz `#app`, se ajusta
  ahí).
- `extension/content/whatsapp-main.js` — captura del audio (mundo de la página).
- `app/api/extension/inbox/route.ts` — GET opciones (proyectos, equipo, chats) / POST procesar.
- `app/api/extension/inbox/chat/route.ts` — GET estado de un chat (config, pendientes,
  avisos, mensajes usados y etiquetas por `run_id`) / POST guardar configuración.
- `app/api/extension/inbox/commit/route.ts` — aprobar (editado) o descartar un paso.
- `app/api/extension/inbox/notice/route.ts` — redactar / cerrar el aviso al cliente.
- `app/api/extension/inbox/transcribe/route.ts` — transcribir una tanda (historial).
- `app/api/extension/inbox/suggest/route.ts` — sugerir el tipo de un chat nuevo.
- `app/api/extension/inbox/board/route.ts` — la bandeja.
- `lib/inbox/board.ts` — `suggestKind` y `getBoard`.
- `lib/inbox/whatsapp.ts` — interpretación, tareas conocidas, seguro vs. dudoso,
  ejecución y `whatsapp_items`. `lib/inbox/chats.ts` — configuración (tipo y ficha
  de ventas), estado, `applySales`, `sendToQuotes`, actividad, avisos y resumen diario. `lib/inbox/transcribe.ts` — Groq (`verbose_json`, para registrar los segundos de audio), con Gemini de respaldo. Sin `"use server"`. Cada llamada de IA del piloto se registra con su costo en `/actividad-ia` → Costos (ver `mcp-server.md`).
- `lib/actions/whatsapp-chats.ts` + `components/projects/hub/whatsapp-chats-card.tsx`
  — tarjeta del proyecto.
- `supabase/migrations/134_*` (source del log), `135_whatsapp_pilot.sql` (tablas) y
  `136_whatsapp_client_context.sql` (contexto del cliente) y
  `137_whatsapp_messages.sql` (mensajes usados, `run_id`, autopiloto apagado) y
  `139_whatsapp_chat_kinds.sql` (tipo, ficha de ventas, actividad, pasos nuevos).
