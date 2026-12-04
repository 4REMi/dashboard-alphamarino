# Piloto de WhatsApp (extensión de Chrome) — Guía para agentes

**Ruta:** extensión de navegador (`extension/`) en `web.whatsapp.com` → rutas `/api/extension/inbox*` → tareas (`/tasks`) y bitácora de proyectos
**Para quién:** admin y subadmin
**Actualizado:** 2026-12-04

## Qué es y para qué sirve

Gran parte del día se va en escuchar audios y leer chats de clientes, y muchos
llegan al WhatsApp personal del dueño. Esto lo convierte en cuello de botella. El
piloto, dentro de WhatsApp Web, **escucha las notas de voz y lee los mensajes de
un chat**, decide los siguientes pasos según el modo que se le dio a ese chat y
los deja en el dashboard: tareas para el equipo (p. ej. Leandro) y/o notas en la
bitácora del proyecto. Lo seguro se crea solo; lo dudoso queda en el panel para
aprobarlo (editable). También sugiere una respuesta para el contacto, que **nunca
se envía sola**. Funciona en chats individuales y en **grupos**, y puede **revisar
el historial** de una conversación ya empezada (últimos N días) para generar
bitácora y/o tareas de lo que ya pasó.

## Conceptos y vocabulario clave

- **Configuración por chat** (se guarda solo en el navegador, `chrome.storage.local → waChats`,
  con el nombre del chat como llave):
  - **Proyecto de este chat**: todo lo que salga va a ese proyecto, salvo que el
    mensaje nombre otro proyecto explícitamente. Sin proyecto, las tareas quedan
    sin proyecto y no hay notas de bitácora.
  - **Modo**: `Decidir solo` (tareas y notas), `Todo a la bitácora` (solo notas),
    `Solo tareas`.
  - **Tareas sin responsable van a**: p. ej. Leandro. Sin esto, una tarea sin
    responsable explícito queda como dudosa.
  - **Crear lo seguro sin preguntar** (activado por default). Apagado = todo se
    aprueba a mano.
- **Seguro vs. dudoso** (`lib/inbox/whatsapp.ts → processInbox`): un paso se crea
  solo si la IA lo marcó con confianza `alta`, el proyecto y la persona se
  resolvieron, y (si es nota) hay proyecto. Cualquier otra cosa (ambigüedad,
  dinero/precios/alcance, persona o proyecto no encontrado) queda pendiente con
  la duda escrita.
- **Mensajes "vistos"**: cada mensaje procesado se guarda por su `data-id` de
  WhatsApp, así no se procesa dos veces. Al configurar un chat por primera vez,
  lo ya cargado cuenta como visto salvo los últimos 5. Se toman como máximo los
  últimos 15 sin procesar por envío.
- **Cómo se escucha una nota de voz**: WhatsApp descifra el audio en el navegador
  y lo reproduce desde un `blob:`. `content/whatsapp-main.js` (mundo de la página)
  intercepta el siguiente `play()`, lo silencia, lee el blob y lo pausa; la
  extensión da clic al botón de reproducir por ti. El audio se manda al dashboard,
  que lo transcribe con Gemini (`GEMINI_API_KEY`) y no lo guarda.
- **Interpretación**: Claude (`decidir_pasos`) con el contexto fijo y las notas
  recientes de la bitácora del proyecto, el equipo y el modo del chat.
- **Grupos**: se detectan por el `data-id` (`…@g.us…`). Las notas de voz no traen
  autor en la página; se toma del participante al final del `data-id` y su nombre
  de otro mensaje de texto suyo (si no hay, su número o «Alguien del grupo»). A la
  IA se le avisa que es un grupo: separa equipo de cliente y no repite lo que
  alguien del equipo ya atendió ahí mismo.
- **Revisar historial**: elige días hacia atrás (1–90, hoy cuenta como 1) y qué
  generar (bitácora y tareas / solo bitácora / solo tareas; no depende del modo
  del chat). La extensión sube por el chat hasta cargar esos días, escucha las
  notas de voz (máx. 60, las más recientes), las transcribe por tandas
  (`/api/extension/inbox/transcribe`, 8 audios o ~2.5 MB por llamada) y manda todo
  el texto junto (máx. 800 mensajes). La IA consolida la bitácora en pocas notas
  por tema/acuerdo, cada una con la fecha en que pasó, omite lo que ya está en la
  bitácora y solo propone tareas que siguen abiertas al final. Por default todo
  queda para aprobar (hay **Aprobar todo**); se puede marcar «Crear lo seguro sin
  preguntar». Al terminar, todo lo cargado cuenta como visto.
- **Fechas de WhatsApp**: «4/12/2026» puede ser 4 de dic o 12 de abr según el
  idioma de WhatsApp (no el de Chrome). Se deduce de las fechas del chat: si algún
  día pasa de 12 queda claro; si no, la lectura que no cae en el futuro y está
  más cerca de hoy.

## Cómo hacer las acciones comunes

**Instalar/actualizar:** es la misma extensión de Ads Manager (ver
[extension-chrome.md](./extension-chrome.md) y `extension/README.md`). Tras
actualizar la carpeta, en `chrome://extensions` dar ↻ y recargar WhatsApp Web.

**Configurar un chat:** abrir el chat → botón **🤖 Piloto** (abajo a la derecha) →
elegir proyecto, modo, responsable por default → Guardar.

**Procesar:**
- **Procesar N mensajes nuevos** (en el panel): todo lo no visto, texto y audios.
- **🤖 junto a una nota de voz**: solo ese audio.
- **Revisar historial** (desplegable en el panel): días + qué generar → Revisar.
  Dejar el chat abierto mientras trabaja (sube por la conversación y luego regresa
  al final).
- **Marcar todo como visto**: para que lo viejo no se procese.

**Revisar el resultado (en el panel):** resumen, ✓ lo creado, tarjetas ⚠ editables
con **Aprobar / Descartar**, respuesta sugerida (**Copiar** / **Pegar en el chat**,
que la escribe en la caja sin enviarla) y las transcripciones.

## Reglas y restricciones

- **Notas de bitácora**: el prompt prohíbe mencionar lo que se le cobra al cliente
  (fee, precios, pauta, pagos), las líneas de relleno y lo vago. Si algo de dinero
  importa, sale como tarea dudosa, nunca como nota. Las notas se crean silenciosas,
  categoría `Cliente`.
- Las tareas llevan al final `— Desde WhatsApp («chat»)`.
- Límites por envío: 40 notas de voz sin transcribir / ~3 MB de audio, 800
  mensajes / 200 000 caracteres de texto, 20 elementos al aprobar; revisión de
  máx. 90 días. Una nota de bitácora aprobada usa la fecha como «cuándo pasó».
- **Depende del DOM de WhatsApp Web** (no hay API): nombre del chat (`#main
  header`), filas `[data-id]` (`true_…` = mío), texto (`data-pre-plain-text`) y el
  botón de reproducir. Todo está junto en `SEL`/`readRow` de
  `extension/content/whatsapp.js`; si WhatsApp cambia algo, se ajusta ahí.
- La configuración y los "vistos" viven en el navegador: otra computadora empieza
  de cero.
- Cada procesamiento queda en `automation_logs` con `source = 'whatsapp'`
  (Ajustes → registro de automatizaciones). Requiere la migración
  `134_automation_logs_whatsapp.sql`; sin ella el registro falla en silencio (solo
  consola) y todo lo demás funciona.

## Quién puede ver/hacer qué

La API key personal identifica a la persona. Las rutas `/api/extension/inbox*`
exigen rol admin o subadmin (`withExtensionAuth(..., "inbox")`). Las tareas y notas
se crean con las actions reales (`createTask`, `addLogEntry`) a nombre de esa persona.

## Dónde vive esto en el código

- `extension/content/whatsapp.js` — panel, configuración por chat, lectura de
  mensajes, botones 🤖, aprobar.
- `extension/content/whatsapp-main.js` — captura del audio (mundo de la página).
- `app/api/extension/inbox/route.ts` — GET opciones (proyectos, equipo) / POST procesar.
- `app/api/extension/inbox/commit/route.ts` — crear lo aprobado a mano.
- `app/api/extension/inbox/transcribe/route.ts` — transcribir una tanda de audios (revisión).
- `lib/inbox/whatsapp.ts` — transcripción, interpretación, seguro vs. dudoso,
  creación y registro. Sin `"use server"` a propósito.
- `lib/ad-lab/extension.ts → withExtensionAuth` — acceso `"ad_lab"` (default) o `"inbox"`.
