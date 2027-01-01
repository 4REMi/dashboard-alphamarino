# Guías de uso para agentes

Documentación portátil, pensada para entregarse **de antemano** a quien (persona o
agente de IA) vaya a operar una sección del dashboard — para que llegue con el
modelo mental correcto en vez de aprenderlo a prueba y error dentro del producto.

Esto es infraestructura, no un experimento: es la referencia autoritativa de cómo
funciona cada apartado, en el mismo nivel de seriedad que el código que describe.
Vive versionada junto al código a propósito, para que nunca se desincronice de la
realidad del producto.

## Para quién es esto

- **Un nuevo empleado** (ej. un media buyer) que va a ejecutar algo en el dashboard
  sin haber estado en las conversaciones donde se diseñó.
- **Un agente de IA** al que se le da acceso o contexto del dashboard para operar
  una sección por su cuenta (ej. ejecutar un payload de lanzamiento, clasificar
  tareas dictadas por voz, generar un reporte).
- **Claude** (esta misma sesión u otra futura) — antes de tocar una sección, leer su
  guía primero evita relearn-by-grepping y mantiene el diseño original a la vista en
  vez de reinventarlo cada vez.

No reemplaza las SOPs (`/sops`, dentro del producto) — esas son procedimientos
operativos de un proyecto específico para humanos que ya están dentro del dashboard.
Esto es la capa anterior: cómo funciona el sistema en sí.

## Regla dura: mantenerlo sincronizado

**Cualquier cambio sustancial a una sección documentada aquí se refleja en su guía
en el mismo commit que el cambio de código** — no después, no "cuando haya tiempo".
Un cambio sustancial es: se agrega/quita una función visible, cambia una regla de
negocio, cambia dónde vive algo, cambia quién puede hacer qué. Un refactor interno
sin cambio de comportamiento no necesita tocar la guía.

Si no existe guía todavía para la sección que se está tocando, no es obligatorio
crearla en ese momento — pero si ya existe, se actualiza, sin excepción.

## Formato — una plantilla, sin variaciones

Cada archivo es `kebab-case.md` suelto en esta carpeta (sin subcarpetas por ahora).
Todos siguen esta misma estructura, en este orden:

```markdown
# [Apartado] — Guía para agentes

**Ruta:** /ruta/en/el/dashboard
**Para quién:** admin | empleado | ambos (con las diferencias, si aplica)
**Actualizado:** YYYY-MM-DD

## Qué es y para qué sirve
Uno o dos párrafos. El problema real que resuelve esta sección, no una lista de
características.

## Conceptos y vocabulario clave
Los nombres EXACTOS que usa el sistema (ej. "ciclo", "concepto", "asset", "fase",
"Mi lista", "personal") con su definición precisa. Un agente que use el término
equivocado va a confundir a quien lo lea o a fallar en el sistema.

## Cómo hacer las acciones comunes
Pasos concretos y verificables, no exploración. Si una acción tiene una forma
"correcta" y una forma que técnicamente funciona pero no es la ideal, se dice cuál
es cuál.

## Reglas y restricciones
Qué NO se debe hacer, y qué se rompe si se hace de todos modos. Casos límite reales
que ya se descubrieron (bugs, decisiones de diseño deliberadas), no hipotéticos.

## Quién puede ver/hacer qué
Diferencias entre admin y empleado, si las hay. Omitir esta sección si no aplica.

## Dónde vive esto en el código
Referencias rápidas a archivos clave (acciones, componentes, migraciones) — para
que un agente de IA que sí pueda tocar código sepa dónde empezar sin tener que
grep-ear todo el repo desde cero.
```

## Índice

| Archivo | Apartado | Actualizado |
|---|---|---|
| [tareas.md](./tareas.md) | Tareas (`/tasks`) | 2026-12-18 |
| [guiones-por-voz.md](./guiones-por-voz.md) | Bot Telegram/Vowen — guiones (🚧 borrador, sin construir) | 2026-09-11 |
| [entregables-de-servicio.md](./entregables-de-servicio.md) | Servicios / Proyectos — alcance del servicio | 2026-09-11 |
| [ciclos-paid-media.md](./ciclos-paid-media.md) | Proyectos — Ciclo Activo (Paid Media) | 2026-09-23 |
| [ventas.md](./ventas.md) | Ventas (`/ventas`, solo admin): una ficha por venta, cotizaciones, cierre, espejo con GHL, chats y Arturo | 2026-12-28 |
| [ad-lab-crear-desde-cero.md](./ad-lab-crear-desde-cero.md) | Ad Lab — Crear desde cero (`/ad-lab/scratch`) | 2026-09-15 |
| [ad-lab-ad-nodes.md](./ad-lab-ad-nodes.md) | Ad Lab — Ad Nodes (`/ad-lab/nodes`) | 2026-09-15 |
| [mcp-server.md](./mcp-server.md) | Servidor MCP (`/api/mcp`) — acciones de IA con permisos reales; Actividad de IA (cambios, llamadas MCP y costos de APIs) | 2026-12-23 |
| [creative-tracker.md](./creative-tracker.md) | Creative Tracker — producción, revisión de cliente, pipeline, importar desde Drive | 2026-12-10 |
| [nomina.md](./nomina.md) | Equipo — Nómina y compensación (solo admin) | 2026-12-23 |
| [ad-lab-analisis.md](./ad-lab-analisis.md) | Ad Lab — Análisis de concepto (`/ad-lab/analisis` + "Analizar concepto") | 2026-10-12 |
| [extension-chrome.md](./extension-chrome.md) | Extensión de Chrome/Firefox — guardar anuncios de Ads Manager / Ad Library en boards; actualización por Chrome Web Store | 2026-12-06 |
| [auditorias.md](./auditorias.md) | Ad Lab — Auditorías de cuentas publicitarias (`/ad-lab/auditorias`) | 2026-11-26 |
| [piloto-whatsapp.md](./piloto-whatsapp.md) | Extensión de Chrome — Piloto de WhatsApp Web (tipos de chat: clientes, prospectos, equipo, proveedores; tareas, bitácora, ventas y propuestas; bandeja) | 2026-12-28 |
| [wp-bridge.md](./wp-bridge.md) | WP Bridge (`/bridge`, solo admin) — compuerta del plugin de WordPress, accesos por empleado, bitácora y versiones | 2026-12-30 |
| [agentes-autonomos.md](./agentes-autonomos.md) | Agentes autónomos (Fase 1) — servicio en Railway, número de WhatsApp de agentes, cola, corridas, alta por script | 2026-12-17 |
| [finanzas.md](./finanzas.md) | Finanzas (`/finances`) — mes, cuotas por cobrar, movimientos, gastos fijos | 2027-01-01 |
| [equipo.md](./equipo.md) | Equipo — suspender, reactivar y eliminar personas (solo admin) | 2027-01-01 |
| [accesos.md](./accesos.md) | Accesos (`/accesos`, solo admin) — qué tiene cada persona dentro y fuera del dashboard | 2027-01-01 |

Actualiza esta tabla cada vez que agregues un archivo nuevo.
