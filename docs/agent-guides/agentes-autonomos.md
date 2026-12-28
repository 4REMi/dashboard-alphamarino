# Agentes autónomos — Guía para agentes

**Ruta:** sin página todavía. Servicio en Railway (`agent-runtime/`) +
tablas `agents*` en Supabase + tools del MCP (`enviar_mensaje_grupo`,
`historial_grupo` para agentes; `grupos_whatsapp`, `revisar_grupos`,
`pasos_pendientes`, `resolver_paso`, `ligar_grupo`, `mensaje_por_arturo` para
el Watcher).
**Para quién:** admin (alta, asignación y apagado de agentes); Watcher: admin y los subadmin a los que admin les dé acceso
**Actualizado:** 2026-12-28

## Qué es y para qué sirve

Agentes de IA que trabajan solos dentro de los proyectos: viven en los grupos
de WhatsApp de cada proyecto, leen lo que dice el cliente, consultan y
actualizan el dashboard (tareas, bitácora, entregables) y responden en el
grupo. La meta es la autonomía total; la Fase 1 es la infraestructura mínima
para que un agente (Project Manager) funcione de punta a punta.

**Watcher (Arturo on-demand), desde 2026-12-20:** el número de los agentes
escucha todos los grupos a los que se agrega, aunque no haya agentes
encendidos. Desde cualquier IA conectada al MCP (Claude en el celular, una
sesión de Claude Code, ChatGPT) se puede leer lo que pasó en esos grupos
(con notas de voz transcritas) y correr el mismo análisis del piloto de la
extensión de Chrome, sin Chrome abierto: propone tareas nuevas,
actualizaciones, tareas resueltas y notas de bitácora, y todo queda por
aprobar. El Watcher nunca escribe en WhatsApp por su cuenta: solo cuando
alguien se lo encarga con `mensaje_por_arturo` (Arturo como puente).

Un agente se comporta como un empleado más: tiene su profile, es miembro de
sus proyectos y usa las mismas herramientas del MCP que una persona, con los
mismos permisos. Todo lo que hace queda en `mcp_tool_calls` con su profile_id.

## Conceptos y vocabulario clave

- **Agente** (`agents`): una fila, no un proceso. Tiene `role` (plantilla de
  rol, p. ej. `pm`), `instructions` propias, `model`, `effort`, `tools`
  (lista blanca de herramientas del MCP; `NULL` = todas), `limits`
  (`max_msgs_per_hour`, `debounce_seconds`) y `enabled` (interruptor).
- **Plantilla de rol:** `agent-runtime/src/roles.ts`. Reglas comunes
  (`BASE_RULES`, o `INTERNAL_RULES` para roles de grupo interno) + texto del rol + instrucciones propias del agente.
- **Grupo asignado** (`agent_chats`): los grupos donde vive el agente. El
  proyecto sale de `whatsapp_chats.project_id` (la misma fila que usa la
  extensión: el grupo es el mismo).
- **Gateway:** la parte del servicio que mantiene la sesión de WhatsApp
  (Baileys) del **número de agentes**. Una sola réplica.
- **Runner:** la parte que ejecuta a los agentes desde la cola.
- **Trabajo** (`agent_jobs`): «despierta al agente X en el grupo Y». `kind`:
  `mensaje` (lo crea el gateway), `horario` (Fase 2), `manual`.
- **Debounce:** varios mensajes seguidos generan un solo trabajo; cada
  mensaje nuevo lo pospone `debounce_seconds` (20 por defecto).
- **Corrida** (`agent_runs`): una ejecución del agente: herramientas que usó,
  su nota final (`summary`), tokens y costo estimado.
- **Bandeja de salida** (`agent_wa_outbox`): mensajes que el agente pidió
  enviar; el gateway los envía.
- **Watcher:** no es una fila de `agents` ni corre en el runner: son las
  herramientas del MCP de `lib/mcp/watcher-tools.ts` sobre lo que guardó el
  gateway. "Arturo" es el nombre con que se le pide.
- **Revisado:** un mensaje que ya entró a una revisión del Watcher. Se marca
  en `whatsapp_messages` (la memoria del piloto) con `msg_id = wa_msg_id`; en
  la siguiente revisión solo cuenta como contexto.
- **Paso por aprobar** (`whatsapp_items`, `status = pending`): lo que propone
  la revisión. Es la misma bandeja que la de la extensión.

## Cómo hacer las acciones comunes

Todo se hace con `agent-runtime/scripts/agente.mjs` (ver `agent-runtime/README.md`):

- **Crear un agente:** `crear --nombre … --rol pm --email …`. Queda apagado,
  con su usuario, profile (rol `employee`) y API key del MCP.
- **Ponerlo en un grupo:** agregar el número de agentes al grupo → esperar un
  mensaje (el gateway registra el grupo) → ligar el grupo a su proyecto en el
  dashboard → `asignar --agente … --grupo <jid>` (también lo hace miembro del
  proyecto).
- **Arturo de ventas (rol `ventas`):** `crear --nombre Arturo --rol ventas
  --email …` → agregar el número al grupo interno y esperar un mensaje →
  `asignar --agente Arturo --grupo <jid> --interno` (confirma que solo hay gente
  del equipo y marca el grupo como «equipo») → `encender`.
- **Encender / apagar:** `encender` / `apagar --agente …`. Para todos:
  `AGENTS_PAUSED=true` en Railway.
- **Ver qué hizo:** `agent_runs` (por agente, más reciente primero) y
  `mcp_tool_calls` (filtrar por su profile_id). La pantalla llega en la Fase 3.
- **Pedirle algo a mano:** insertar en `agent_jobs` un trabajo `manual` con
  `agent_id` y `chat_id`.

Watcher (por el MCP, con la key de un admin/subadmin):

- **Ver qué grupos escucha y qué hay nuevo:** `grupos_whatsapp` sin grupo.
- **Leer un grupo:** `grupos_whatsapp(grupo, dias?, buscar?)`. Transcribe las
  notas de voz pendientes (20 por llamada).
- **Ligar un grupo nuevo a su proyecto:** `ligar_grupo(grupo, proyecto, tipo?)`.
  Sin proyecto, la revisión no conoce tareas ni bitácora.
- **Sacar pendientes de lo nuevo:** `revisar_grupos(grupo?)`. Sin grupo, los 4
  más activos con mensajes sin revisar; volver a llamar para el resto.
- **Aprobar o descartar:** `pasos_pendientes` → `resolver_paso(id, aprobar |
  descartar, …)`, con correcciones opcionales (título, detalle, fecha,
  responsable, proyecto).
- **Mandar un mensaje por Arturo:** `mensaje_por_arturo(grupo, texto)` muestra
  el grupo y el texto exacto sin enviar; con `confirmar: true` lo deja en
  `agent_wa_outbox` con `requested_by` = quien lo pidió, y el gateway lo envía
  desde el número de los agentes. `grupos_whatsapp` muestra los mensajes de
  Arturo como "Arturo (agente, a pedido de …)" y los envíos pendientes o
  fallidos.

Arturo bajo comando (solo admin, por el MCP): usar su WhatsApp como si se tuviera
el celular en la mano.

- **Pedirle algo:** `arturo_hacer(accion, …)` enseña lo que haría y da un id, sin
  hacer nada → la persona dice que sí → `arturo_confirmar(id)` lo ejecuta y dice
  cómo quedó. Puede: escribirle a una persona o grupo, mandar archivos por enlace,
  encuestas, ubicación y contactos; responder, reaccionar, editar, borrar y fijar;
  crear grupos, agregar o quitar personas, hacer admins, nombre, foto, descripción,
  ajustes y enlace; entrar y salir de grupos; bloquear, guardar contactos y cambiar
  su perfil.
- **Leer lo que contestan:** `arturo_leer` (sin chat: sus chats individuales; con
  chat: los mensajes con su id).
- **Consultar sin cambiar nada:** `arturo_consultar` (grupos, personas de un
  grupo, enlace, si un número tiene WhatsApp).
- **No puede:** llamadas, estados ni canales.

Desplegar el servicio `agent-runtime` (Railway, proyecto `alphamarino-agentes`):

- **Despliegue normal (automático):** Railway despliega solo desde GitHub
  (`4REMi/dashboard-alphamarino`, rama de producción `claude/gracious-meitner-yaoz82`,
  root directory `agent-runtime`) cada vez que llega un commit que cambia
  `agent-runtime/**`. Los cambios al dashboard no lo redespliegan. Para publicar
  un cambio del runtime basta con que llegue a esa rama; después, revisar que
  `/health` diga `"ok":true` y `"whatsapp":"conectado"`.
- **Configuración del servicio** (fuente, rama, watch paths, build, start, health
  check, reinicio, volumen): vive en `agent-runtime/.railway/railway.ts`. Para
  cambiarla: `npm ci` dentro de `.railway/`, `railway config plan`, revisar que
  no borre nada (en especial el volumen de `/data`) y `railway config apply`,
  que redespliega. Las variables no se manejan ahí; las réplicas van fijas en 1.
- **`railway up`** desde `agent-runtime/`: solo para emergencias (GitHub caído o
  un arreglo urgente que aún no llega a la rama). Sube la carpeta local tal cual;
  el siguiente commit a la rama de producción lo reemplaza.
- **Apagado limpio:** en cada deploy Railway apaga la versión vieja con SIGTERM.
  El servicio arranca con `node dist/index.js` (no `npm start`, que convertía
  esa señal en error) y `src/index.ts` cierra WhatsApp sin desvincular y sale
  con 0. Antes de esto cada deploy mandaba un correo falso de «Deployment
  crashed» (2026-12-19 a 21). Un «crashed» de ahora en adelante sí es real:
  revisar logs.
- **Requisito del despliegue automático:** la app de GitHub de Railway debe
  tener acceso al repo (GitHub → Settings → Applications → Railway → Repository
  access). Sin eso, los pushes no disparan nada y solo despliega `config apply`
  o `railway up`.

## Reglas y restricciones

- **El agente solo habla con `enviar_mensaje_grupo`.** Su texto final es una
  nota interna en `agent_runs.summary`; no le llega a nadie.
- **Límite de mensajes por hora por grupo** (`limits.max_msgs_per_hour`, 10 por
  defecto). Se aplica en la tool, del lado del servidor.
- **Los agentes solo hablan en sus grupos.** Fuera de ellos, el número solo
  escribe cuando un admin lo ordena (`arturo_hacer`) o en el resumen de la mañana.
- **Nadie le da órdenes a Arturo escribiéndole.** Los chats individuales se guardan
  para leerlos (`agent_wa_direct`), pero nunca despiertan a un agente.
- **Órdenes en dos pasos:** se ejecuta exactamente lo que se enseñó. Sin confirmar,
  caduca a los 30 minutos; confirmada, a los 10 si WhatsApp no conecta. Cada orden
  corre una sola vez: si el servicio se reinicia a la mitad queda en error y no se
  repite. Solo quien la pidió puede confirmarla.
- **Si un nombre coincide con varias personas o grupos no elige:** pide el teléfono.
- **Archivos por enlace:** solo https público, hasta 30 MB.
- **Riesgo de bloqueo:** escribirle a muchos desconocidos o agregarlos a grupos
  puede hacer que WhatsApp bloquee el número. No usarlo para envíos masivos.
- **Solo despiertan los mensajes nuevos de otros.** El historial que llega al
  reconectar y lo que envía el propio número se guarda, pero no crea trabajos.
- **El agente de ventas solo vive en grupos internos.** Si alguno de sus grupos no
  es de tipo «equipo», sus tools de ventas fallan (`requireSalesAgent`). No ve
  montos ni puede cambiar etapa, precio o cierre. `historial_grupo` le transcribe
  las notas de voz de los últimos 2 días.
- **Grupo sin proyecto:** el agente no crea tareas; deja que el equipo atienda.
- **Notas de voz:** el gateway las descarga al bucket privado
  `agent-wa-media` (`media_path`, máx. ~8 MB). Se transcriben cuando el
  Watcher lee o revisa el grupo, no al llegar, y la transcripción queda en
  `agent_wa_messages.transcript` para no pagarla dos veces. Las notas de
  antes del 2026-12-20 no se descargaron: salen como «no se descargó».
- **Imágenes** (desde el 2026-12-21): igual que las notas de voz (máx. 5 MB),
  pero en vez de transcribirse se describen en texto con un modelo barato
  (`lib/inbox/describe-image.ts`), incluido el texto que se ve en capturas.
  La descripción va a la misma columna `transcript` y sale como
  «[imagen: …]». Las imágenes anteriores salen como «[imagen: no se
  descargó]»: WhatsApp no deja bajarlas después. Stickers, videos y
  documentos solo se anotan por tipo.
- **El Watcher nunca crea nada solo:** `revisar_grupos` corre con
  `autoCreate: false`, aunque el chat tenga el Autopiloto encendido. Solo
  `resolver_paso` ejecuta, y solo cuando alguien lo pide.
- **Costos:** cada revisión y transcripción del Watcher queda en
  `api_calls` con las funciones `watcher.interpretar`, `watcher.transcribir`
  y `watcher.ver_imagen`,
  a nombre de quien llamó la herramienta (Costos en /actividad-ia). Las
  corridas del runner entran por la vista `api_call_costs` (`agentes.corrida`).
- **`mensaje_por_arturo` no tiene límite de mensajes por hora** (decisión
  del dueño, 2026-12-20). El límite `max_msgs_per_hour` solo aplica a
  `enviar_mensaje_grupo`, la tool de los agentes autónomos. Lo que sí es
  obligatorio: los dos pasos (la IA debe enseñar el texto y esperar el sí de
  la persona) y el registro de quién lo pidió.
- **Arturo por WhatsApp directo (2026-12-22):** el número también puede
  escribirle a una persona, pero solo a un **admin** que lo activó él mismo en
  su ficha (Equipo → su perfil → "Arturo por WhatsApp"; `profiles.arturo_whatsapp`,
  migración 151) y solo al teléfono de esa ficha. Nadie lo activa por otro. El
  gateway vuelve a revisar rol y permiso antes de enviar. Lo que la persona le
  conteste a Arturo se guarda, pero no despierta a ningún agente.
- **Resumen de la mañana:** cron `/api/cron/watcher-digest` a las 8:30 CDMX
  (`vercel.json`). Revisa los grupos con mensajes nuevos (hasta 8, el mismo
  análisis que `revisar_grupos`: todo queda por aprobar y lo revisado ya no
  vuelve a salir) y manda a cada admin con el interruptor activo: lo nuevo por
  proyecto, cuántos pasos esperan aprobación, si alguien espera respuesta y lo que toca
  hoy en Ventas.
  Si no hay nada nuevo, igual manda una línea. Costo: ~1 peso por grupo
  revisado, a nombre del primer destinatario; el texto no usa IA extra.
- **Un mensaje directo caduca a las 12 horas:** si el servicio estuvo caído, los
  resúmenes atrasados quedan en error y no se mandan juntos.
- **Solo existe lo que llegó después de que el número entró al grupo.**
  WhatsApp no le da al número el historial anterior.
- **Secretos:** `agent_secrets` guarda la API key del agente en texto plano y
  no tiene políticas de RLS: solo la lee la service role (el runtime).
  Revocar la key en `mcp_api_keys` deja al agente sin herramientas.
- **Una sola réplica del servicio** mientras gateway y runner vivan juntos.
- **Seguridad de prompts:** los mensajes del grupo llegan marcados como
  información, no instrucciones; las reglas base le prohiben comprometerse en
  precios, contratos o fechas que no estén en el dashboard, y lo obligan a
  decir que es un asistente de IA si se lo preguntan.

## Quién puede ver/hacer qué

- Solo admin lee las tablas `agents*` desde el dashboard (RLS). Nadie escribe
  con sesión: todo lo escribe el servidor.
- `enviar_mensaje_grupo` e `historial_grupo` solo funcionan con la API key de
  un agente encendido, y solo sobre sus grupos asignados. Con la key de una
  persona devuelven error.
- El agente PM es `employee`: no ve los chats del piloto de la extensión
  (`contexto_cliente`, `mensajes_cliente` son solo admin/subadmin).
- **Watcher: admin siempre; subadmin solo si admin se lo da**, en su ficha
  (Empleados → la persona → Permisos → "MCP · Watcher de WhatsApp (Arturo)").
  Apagado por defecto. Al encenderlo, admin elige los grupos: "Todos (incluye
  los nuevos)" (`mcp_whatsapp_all_groups`) o "Solo los que elija"
  (`whatsapp_chat_access`, migración 149). Un subadmin no ve ni el nombre de
  los grupos que no tiene; tampoco sus pasos por aprobar. `ligar_grupo` es
  solo admin. Employee y agentes: nunca. Lo aplica `requireWatcher`
  (`lib/mcp/watcher-tools.ts`).
- **Arturo bajo comando y sus chats individuales: solo admin.** Un subadmin con
  Watcher sigue teniendo solo `mensaje_por_arturo` en sus grupos.
- Las demás herramientas de WhatsApp del piloto (`mensajes_cliente`,
  `contexto_cliente`, `briefing_cliente`…) siguen siendo admin/subadmin sin
  este filtro por grupo.

## Dónde vive esto en el código

- `supabase/migrations/143_agentes_autonomos.sql`: tablas, cola
  (`enqueue_agent_job`, `claim_agent_job`) y RLS.
- `lib/mcp/agent-tools.ts`: `enviar_mensaje_grupo`, `historial_grupo`.
- `lib/mcp/agent-sales-tools.ts`: `ventas_hoy`, `buscar_venta`, `guardar_venta`.
- `agent-runtime/src/gateway.ts`: Baileys, mensajes entrantes, bandeja de salida.
- `agent-runtime/src/runner.ts`: cola, contexto, llamada a Claude con el
  conector MCP, registro de corridas y costo.
- `agent-runtime/src/roles.ts`: reglas base y plantillas de rol.
- `agent-runtime/scripts/agente.mjs`: alta, asignación, encendido.
- `agent-runtime/.railway/railway.ts`: configuración del servicio en Railway (fuente GitHub, watch paths, build, health check, volumen).
- `supabase/migrations/148_watcher_whatsapp.sql`: `media_path`, `transcript`,
  bucket `agent-wa-media`, `agent_wa_chat_ids()`.
- `lib/inbox/agent-groups.ts`: grupos, mensajes, transcripción y revisión
  (llama a `processInbox` de `lib/inbox/whatsapp.ts`).
- `lib/mcp/watcher-tools.ts`: las herramientas del Watcher y `requireWatcher`.
- `supabase/migrations/154_arturo_comandos.sql`, `lib/mcp/arturo-tools.ts`,
  `lib/inbox/arturo.ts` (a quién va, qué se enseña, confirmar) y
  `agent-runtime/src/commands.ts` (ejecuta): Arturo bajo comando. Pruebas:
  `pnpm test:arturo`.
- `supabase/migrations/150_arturo_mensajes.sql`: `agent_wa_outbox.requested_by`.
- `supabase/migrations/149_whatsapp_chat_access.sql`, `lib/actions/watcher-access.ts`,
  `components/employees/watcher-groups-access.tsx`: acceso por subadmin y grupo.
- `supabase/migrations/151_arturo_directo.sql`, `lib/inbox/watcher-digest.ts`,
  `app/api/cron/watcher-digest/route.ts`, `lib/actions/arturo-directo.ts`,
  `components/employees/arturo-whatsapp.tsx`: Arturo por WhatsApp directo y el
  resumen de la mañana.
- Siguientes fases: `roadmap/agentes-autonomos.md`.
