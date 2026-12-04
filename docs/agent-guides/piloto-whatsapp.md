# Piloto de WhatsApp (extensión de Chrome) — Guía para agentes

**Ruta:** extensión de navegador (`extension/`) en `web.whatsapp.com` → rutas `/api/extension/inbox*` → tareas (`/tasks`), bitácora y tarjeta «Chats de WhatsApp» del proyecto
**Para quién:** admin y subadmin
**Actualizado:** 2026-12-04

## Qué es y para qué sirve

Gran parte del día se va en escuchar audios y leer chats de clientes, muchos en
el WhatsApp personal del dueño, lo que lo vuelve cuello de botella. El piloto,
dentro de WhatsApp Web, **escucha las notas de voz y lee los mensajes** de un chat
o grupo y cierra el ciclo completo:

1. **Llega el mensaje** → la barra del piloto (arriba de la caja de escribir)
   dice «N nuevos» y se procesa con un clic, o se eligen a mano los mensajes.
2. **Decide pasos** según la configuración del chat: tarea nueva, **agregar lo
   nuevo a una tarea que ya existe** (no duplica), **marcar una tarea como hecha**
   o nota de bitácora. Todo queda **para aprobar o editar**; solo con
   **Autopiloto** activo en el chat lo seguro se hace solo.
3. **El equipo trabaja**: el responsable recibe el aviso de tarea asignada y la
   tarea trae el **texto literal** de lo que dijo el cliente.
4. **Se termina la tarea** → al abrir ese chat, la barra propone **avisarle al
   cliente** con un mensaje redactado (no se envía solo).
5. **Red de seguridad**: resumen diario por Telegram de lo que hizo, lo que espera
   aprobación y lo terminado sin avisar.

También puede **revisar el historial** de una conversación ya empezada (últimos N
días) y sacar bitácora y/o tareas de lo que ya pasó.

## Conceptos y vocabulario clave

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
  (`client_notice = pending`). Cuando la tarea está `Done`, la barra de ese chat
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
- **Mensajes ignorados**: «Ignorar» en la barra los quita de «nuevos» sin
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

**La interfaz (v0.10):** una barra delgada arriba de la caja de escribir y una
hoja que se abre encima de ella. Ya no hay botón flotante, panel lateral ni 🤖
junto a cada nota de voz.

**Configurar un chat:** abrirlo → **Configurar este chat** en la barra →
proyecto, modo, responsable por default, contexto del cliente, Autopiloto →
Guardar. Después, **⚙️** en la barra.

**Procesar:** **Procesar** (los nuevos; si son más de 15, los últimos 15).
**Elegir mensajes** → casillas junto a los mensajes no usados (Shift+clic marca
un rango) → **Procesar**; o **Últimos días…** para revisar historial.
**Ignorar** quita los nuevos sin procesarlos.

**Resultado:** resumen, una tarjeta por paso (Aprobar / Editar / Descartar;
editar: tipo, título, detalle, lo que se dijo, proyecto, responsable, fecha),
**Aprobar todo / Descartar todo** y la respuesta sugerida (Pegar en el chat /
Copiar). Lo que queda pendiente sigue en el chip **⏳ N por aprobar**; los avisos
al cliente en **📣 N por avisar**. Con Autopiloto la barra muestra el chip
«Autopiloto».

**En la lista de chats:** 🤖 = chat configurado; 🤖• = además tiene mensajes sin leer.

## Reglas y restricciones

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
  no se manda si no hay nada.

## Quién puede ver/hacer qué

La API key personal identifica a la persona. Las rutas `/api/extension/inbox*`
exigen rol admin o subadmin (`withExtensionAuth(..., "inbox")`). Tareas y notas se
crean con las actions reales (`createTask`, `updateTaskStatus`, `addLogEntry`) a
nombre de esa persona. La tarjeta del proyecto (`getProjectWhatsappChats`) y las
políticas RLS de las tablas: solo admin/subadmin.

## Dónde vive esto en el código

- `extension/content/whatsapp.js` — barra y hoja, configuración, lectura de
  mensajes, selección, marcas 🤖✓ y transcripciones, marcas en la lista,
  historial, aprobar, avisos. La barra se ancla a `#main footer`.
- `extension/content/whatsapp-main.js` — captura del audio (mundo de la página).
- `app/api/extension/inbox/route.ts` — GET opciones (proyectos, equipo, chats) / POST procesar.
- `app/api/extension/inbox/chat/route.ts` — GET estado de un chat (config, pendientes,
  avisos, mensajes usados y etiquetas por `run_id`) / POST guardar configuración.
- `app/api/extension/inbox/commit/route.ts` — aprobar (editado) o descartar un paso.
- `app/api/extension/inbox/notice/route.ts` — redactar / cerrar el aviso al cliente.
- `app/api/extension/inbox/transcribe/route.ts` — transcribir una tanda (historial).
- `lib/inbox/whatsapp.ts` — interpretación, tareas conocidas, seguro vs. dudoso,
  ejecución y `whatsapp_items`. `lib/inbox/chats.ts` — configuración, estado,
  avisos y resumen diario. `lib/inbox/transcribe.ts` — Groq, con Gemini de respaldo. Sin `"use server"`.
- `lib/actions/whatsapp-chats.ts` + `components/projects/hub/whatsapp-chats-card.tsx`
  — tarjeta del proyecto.
- `supabase/migrations/134_*` (source del log), `135_whatsapp_pilot.sql` (tablas) y
  `136_whatsapp_client_context.sql` (contexto del cliente) y
  `137_whatsapp_messages.sql` (mensajes usados, `run_id`, autopiloto apagado).
