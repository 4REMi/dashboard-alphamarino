# Agentes autónomos — Guía para agentes

**Ruta:** sin página todavía (Fase 1). Servicio en Railway (`agent-runtime/`) +
tablas `agents*` en Supabase + tools del MCP `enviar_mensaje_grupo` e `historial_grupo`.
**Para quién:** admin (alta, asignación y apagado de agentes)
**Actualizado:** 2026-12-17

## Qué es y para qué sirve

Agentes de IA que trabajan solos dentro de los proyectos: viven en los grupos
de WhatsApp de cada proyecto, leen lo que dice el cliente, consultan y
actualizan el dashboard (tareas, bitácora, entregables) y responden en el
grupo. La meta es la autonomía total; la Fase 1 es la infraestructura mínima
para que un agente (Project Manager) funcione de punta a punta.

Un agente se comporta como un empleado más: tiene su profile, es miembro de
sus proyectos y usa las mismas herramientas del MCP que una persona, con los
mismos permisos. Todo lo que hace queda en `mcp_tool_calls` con su profile_id.

## Conceptos y vocabulario clave

- **Agente** (`agents`): una fila, no un proceso. Tiene `role` (plantilla de
  rol, p. ej. `pm`), `instructions` propias, `model`, `effort`, `tools`
  (lista blanca de herramientas del MCP; `NULL` = todas), `limits`
  (`max_msgs_per_hour`, `debounce_seconds`) y `enabled` (interruptor).
- **Plantilla de rol:** `agent-runtime/src/roles.ts`. Reglas comunes
  (`BASE_RULES`) + texto del rol + instrucciones propias del agente.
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

## Cómo hacer las acciones comunes

Todo se hace con `agent-runtime/scripts/agente.mjs` (ver `agent-runtime/README.md`):

- **Crear un agente:** `crear --nombre … --rol pm --email …`. Queda apagado,
  con su usuario, profile (rol `employee`) y API key del MCP.
- **Ponerlo en un grupo:** agregar el número de agentes al grupo → esperar un
  mensaje (el gateway registra el grupo) → ligar el grupo a su proyecto en el
  dashboard → `asignar --agente … --grupo <jid>` (también lo hace miembro del
  proyecto).
- **Encender / apagar:** `encender` / `apagar --agente …`. Para todos:
  `AGENTS_PAUSED=true` en Railway.
- **Ver qué hizo:** `agent_runs` (por agente, más reciente primero) y
  `mcp_tool_calls` (filtrar por su profile_id). La pantalla llega en la Fase 3.
- **Pedirle algo a mano:** insertar en `agent_jobs` un trabajo `manual` con
  `agent_id` y `chat_id`.

## Reglas y restricciones

- **El agente solo habla con `enviar_mensaje_grupo`.** Su texto final es una
  nota interna en `agent_runs.summary`; no le llega a nadie.
- **Límite de mensajes por hora por grupo** (`limits.max_msgs_per_hour`, 10 por
  defecto). Se aplica en la tool, del lado del servidor.
- **Solo grupos.** El gateway ignora chats individuales a propósito: el número
  de agentes no habla con nadie fuera de los grupos de proyecto.
- **Solo despiertan los mensajes nuevos de otros.** El historial que llega al
  reconectar y lo que envía el propio número se guarda, pero no crea trabajos.
- **Grupo sin proyecto:** el agente no crea tareas; deja que el equipo atienda.
- **Notas de voz:** se guardan como `[nota_de_voz]` sin transcribir (pendiente).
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

## Dónde vive esto en el código

- `supabase/migrations/143_agentes_autonomos.sql`: tablas, cola
  (`enqueue_agent_job`, `claim_agent_job`) y RLS.
- `lib/mcp/agent-tools.ts`: `enviar_mensaje_grupo`, `historial_grupo`.
- `agent-runtime/src/gateway.ts`: Baileys, mensajes entrantes, bandeja de salida.
- `agent-runtime/src/runner.ts`: cola, contexto, llamada a Claude con el
  conector MCP, registro de corridas y costo.
- `agent-runtime/src/roles.ts`: reglas base y plantillas de rol.
- `agent-runtime/scripts/agente.mjs`: alta, asignación, encendido.
- Siguientes fases: `roadmap/agentes-autonomos.md`.
