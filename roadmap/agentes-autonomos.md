# Agentes autónomos — roadmap completo

**Estado:** mapeado (Fase 1 construida y desplegada)
**Área:** Infra / Proyectos / WhatsApp
**Agregado:** 2026-12-17 · **Actualizado:** 2026-12-18

## Estrella del norte

Un equipo de agentes de IA **100 % autónomos**, cada uno con un rol dentro de los
proyectos y del negocio, que trabajan solos en los grupos de WhatsApp de cada
proyecto y dentro del dashboard. La meta es llegar a 10–20 agentes (o más) sin
perder de vista dónde está cada cosa: el equipo humano gestiona **por excepción**,
solo lo que los agentes escalan.

Roles previstos: Project Manager, Client Success, Media Buyer / Analista,
Creative Strategist, QA / Brand Guardian, Reporting, Onboarding, Competitive
Intel, Ventas / Propuestas, Finanzas, Ops / SOPs y Chief of Staff (el agente
del dueño, que junta lo de los demás).

## Principios (decididos)

- **Un agente es una fila, no un proceso.** Un servicio en Railway los ejecuta a
  todos; sumar un agente no requiere desplegar nada.
- **Un agente es un miembro del equipo:** su profile, sus proyectos, sus tareas,
  las mismas herramientas del MCP que una persona y con sus mismos permisos.
- **El dashboard es la fuente de verdad** (bitácora, tareas, contexto, historial).
- **WhatsApp: solo grupos de proyecto**, con un número dedicado por Baileys. Si lo
  bloquean, se vincula otro y se agrega a los grupos; el historial vive en la base.
- **La autonomía se gana por acción, con historial**, no se enciende de golpe.
- **Nada se dibuja a mano:** toda vista sale de los datos.
- **Medir antes de optimizar** (costo, modelos, frameworks).

## Fase 1 — Infraestructura mínima ✅ (2026-12-18)

- Migración 143: agentes, grupos, mensajes, cola, bandeja de salida, corridas.
- Servicio `agent-runtime` en Railway: gateway de WhatsApp + runner con Claude y
  el conector MCP del dashboard.
- Tools `enviar_mensaje_grupo` e `historial_grupo`; límite de mensajes por hora.
- Script de alta / asignación / encendido.
- Prueba de punta a punta: Arturo (PM) respondió en el grupo piloto real
  (0.0546 USD). Quedó **apagado**.

## Fase 2 — Arturo listo para el cliente (piloto)

- Ajustar el rol PM: presentarse como Arturo, respuestas cortas, hablar del
  avance en términos de cliente (qué está listo, qué sigue) y no en métricas
  internas, no prometer acciones a futuro que no puede hacer.
- Escenarios de prueba automáticos (promptfoo): estado del proyecto, pedido de
  cambio, descuento, cliente molesto, intento de manipulación, "gracias" suelto.
  Se corren antes de cada cambio de instrucciones.
- Encender en 2–3 grupos piloto.
- Revisiones programadas (pg_cron → trabajos `horario`): standup diario en la
  bitácora y seguimiento de pendientes del cliente.
- Escalar a humanos por Telegram (además de la bitácora).
- Transcribir notas de voz (reusar `lib/inbox/transcribe.ts`).
- Activar el plan Hobby de Railway.
- **Sale de la fase cuando:** varias semanas en los pilotos sin incidentes y con
  respuestas que el equipo no tuvo que corregir.

## Fase 3 — Control y visibilidad

- **Centro de control:** solo excepciones (escalaciones, errores, límites
  alcanzados) y un pulso verde / amarillo / rojo por agente.
- **Ficha del agente:** línea de tiempo (`agent_runs` + `mcp_tool_calls`),
  costo por agente y por cliente, grupos, instrucciones y botón de apagado.
- Alta, asignación e instrucciones desde el dashboard (reemplaza el script).
- Agentes visibles en el equipo de cada proyecto, junto a los humanos.
- Cambio de número guiado (QR desde el dashboard, aviso en los grupos).
- Opcional: trazas técnicas con Langfuse.

## Fase 4 — Autonomía ganada

- Catálogo de acciones con nivel por acción: observa → propone → actúa y avisa →
  actúa solo (patrón de la compuerta del WP Bridge).
- Bandeja de aprobaciones única para lo que los agentes proponen.
- Graduación automática: una acción sube de nivel tras N propuestas aprobadas sin
  cambios, y baja si empieza a fallar.
- Límites duros que se quedan aunque todo sea autónomo: presupuesto de Meta por
  día, mensajes por cliente, gasto de tokens por agente; reversibilidad.
- Autoevaluación: el agente revisa el resultado de lo que hizo y lo anota.

## Fase 5 — Más roles

- Plantillas de rol con *playbooks* por tipo de proyecto (`ops_tipo_proyecto`):
  el PM de Paid Media no tiene los mismos objetivos que el de un sitio web.
- Siguientes roles, en orden sugerido: Client Success (health score,
  renovaciones, upsell), Reporting, Media Buyer (con límites de presupuesto),
  Creative Strategist (Brand Brain + skills de hooks y formatos), QA / Brand
  Guardian, Onboarding.
- Modelo por rol y filtro barato (Haiku) antes del modelo principal, si los
  datos de `agent_runs` muestran muchas corridas "Sin acción".

## Fase 6 — Equipo de agentes a escala

- Traspasos entre agentes mediante tareas (Strategist → QA → PM).
- Chief of Staff: brief diario para el dueño con decisiones pendientes.
- Mapa de agentes generado automáticamente (clientes ↔ proyectos ↔ agentes ↔ humanos).
- Separar gateway y runner en dos servicios y subir réplicas del runner.
- Revisar entonces si conviene Evolution API (varios números), una cola más
  robusta (pg-boss / Supabase Queues) o un framework (Mastra).
