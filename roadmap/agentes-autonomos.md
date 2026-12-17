# Agentes autónomos — Fases 2 a 4

**Estado:** mapeado
**Área:** Infra / Proyectos / WhatsApp
**Agregado:** 2026-12-17

## Contexto

Estrella del norte: agentes 100 % autónomos con roles dentro de los proyectos
(Project Manager, Client Success, Media Buyer, Creative Strategist, QA, …) que
viven en los grupos de WhatsApp de cada proyecto y escalan a 10–20 agentes sin
perder visibilidad. La Fase 1 (infraestructura mínima) ya está construida: ver
`docs/agent-guides/agentes-autonomos.md`.

Decisiones ya tomadas:
- Los agentes viven **solo en grupos de proyecto**, con un número dedicado
  conectado por Baileys. Si lo bloquean, se vincula otro y se agrega a los
  grupos; el historial vive en la base de datos.
- Un servicio en **Railway** ejecuta a todos los agentes; un agente es una fila,
  no un proceso.
- Visualización: nada se dibuja a mano; todo se deriva de los datos.

## Fase 2 — PM en grupos piloto

- Probar el PM en 2 o 3 grupos reales y ajustar `roles.ts` con lo que se vea.
- Trabajos `horario`: *standup* diario en la bitácora y revisión de pendientes
  del cliente.
- Escalar a humanos por Telegram (ya existe el bot) además de la bitácora.
- Transcribir notas de voz (reusar `lib/inbox/transcribe.ts`).

## Fase 3 — Control

- Ficha del agente: línea de tiempo (`agent_runs` + `mcp_tool_calls`), costo,
  grupos y botón de apagado.
- Centro de control: solo excepciones (escalaciones, errores, límites alcanzados)
  y un pulso por agente.
- Alta, asignación e instrucciones de agentes desde el dashboard (reemplaza el script).
- Cambio de número guiado: QR desde el dashboard y aviso en los grupos.

## Fase 4 — Escalar

- Plantillas de rol con *playbooks* por tipo de proyecto (`ops_tipo_proyecto`).
- Segundo rol (Client Success o Media Buyer).
- Agentes que se pasan trabajo entre sí mediante tareas.
- Autonomía por acción que se gana con historial (patrón de la compuerta del WP Bridge).
- Mapa de agentes generado automáticamente.
- Separar gateway y runner en dos servicios si la carga lo pide.
