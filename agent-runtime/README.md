# agent-runtime — agentes autónomos (Railway)

Un solo servicio que hace dos cosas:

1. **Gateway de WhatsApp** (Baileys): mantiene la sesión del número de los
   agentes, guarda los mensajes de los grupos y envía lo que los agentes
   dejan en la bandeja de salida.
2. **Runner**: toma trabajos de la cola (`agent_jobs`) y ejecuta a cada agente
   con Claude y las herramientas del dashboard (por el MCP, con la API key del
   propio agente).

Los agentes no son procesos: son filas en la tabla `agents`. Sumar un agente
no requiere desplegar nada. Guía completa: `docs/agent-guides/agentes-autonomos.md`. Para que una sesión local de Claude Code haga todo el despliegue: `DESPLIEGUE-SESION-LOCAL.md`.

## Desplegar en Railway (primera vez)

1. **Base de datos:** aplica `supabase/migrations/143_agentes_autonomos.sql`
   en Supabase (SQL Editor → pegar → Run).
2. **Dashboard:** despliega en Vercel la rama con este cambio (trae las
   herramientas `enviar_mensaje_grupo` e `historial_grupo` del MCP).
3. **Railway:** New Project → Deploy from GitHub repo → este repositorio.
   - Settings → **Root Directory**: `agent-runtime`
   - Settings → **Replicas**: 1 (un número de WhatsApp admite una sola sesión)
4. **Volumen:** en el servicio, *Add Volume* con mount path `/data`. Ahí vive
   la sesión de WhatsApp; sin volumen habría que escanear el QR en cada deploy.
5. **Variables** (ver `.env.example`):
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`: Supabase → Project Settings → API.
   - `ANTHROPIC_API_KEY`: Claude Console → API Keys.
   - `DASHBOARD_URL`: la URL pública del dashboard, sin `/` al final.
   - `RUNTIME_ADMIN_TOKEN`: un texto largo y aleatorio inventado por ti.
   - `AUTH_DIR`: `/data/wa-auth`.
   - Para el primer arranque conviene `AGENTS_PAUSED=true` (vincula el número
     sin que ningún agente actúe todavía).
6. **Dominio:** Settings → Networking → *Generate Domain*.
7. **Vincular el número:** abre `https://<tu-dominio>/qr?token=<RUNTIME_ADMIN_TOKEN>`
   y escanéalo desde WhatsApp del teléfono del número de agentes
   (Dispositivos vinculados → Vincular un dispositivo). `/health` debe decir
   `"whatsapp":"conectado"`.

## Dar de alta un agente

Desde esta carpeta, con `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` en el entorno
(`npm ci` la primera vez):

```bash
node scripts/agente.mjs crear --nombre "Marina" --rol pm --email marina.pm@agentes.alphamarino.com
```

1. Agrega el número de los agentes al grupo de WhatsApp del proyecto. Cuando
   llegue el primer mensaje, el gateway registra el grupo en el dashboard.
2. Liga ese grupo a su proyecto en el dashboard (igual que con la extensión).
3. Asigna y enciende:

```bash
node scripts/agente.mjs asignar --agente Marina --grupo 1203630xxxxxxxx@g.us
```

```bash
node scripts/agente.mjs encender --agente Marina
```

El jid del grupo está en `whatsapp_chats` (Supabase → Table Editor).
`node scripts/agente.mjs lista` muestra todos los agentes y sus grupos.

## Apagar

- Un agente: `node scripts/agente.mjs apagar --agente Marina`.
- Todos: variable `AGENTS_PAUSED=true` en Railway. Los mensajes se siguen
  guardando, así que nadie pierde contexto al volver a encender.

## Cambiar de número (si bloquean el actual)

1. En Railway borra la carpeta de sesión: apaga el servicio, borra el
   contenido del volumen (o cambia `AUTH_DIR` a `/data/wa-auth-2`) y vuelve a
   encenderlo.
2. Vincula el número nuevo con `/qr`.
3. Agrega el número nuevo a los grupos. Los grupos, su historial y los agentes
   asignados siguen en la base de datos (van por el jid del grupo, no por el
   número), así que no hay que reasignar nada.

## Correr en tu computadora

```bash
npm ci
```

```bash
npm run build && node --env-file=.env dist/index.js
```

Usa `AUTH_DIR=./wa-auth` en tu `.env`. **No** lo corras al mismo tiempo que
Railway con el mismo número: WhatsApp cierra una de las dos sesiones.
