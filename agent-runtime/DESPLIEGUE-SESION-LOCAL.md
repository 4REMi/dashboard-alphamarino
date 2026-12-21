# Despliegue de agent-runtime — instrucciones para una sesión local de Claude Code

Eres una sesión de Claude Code en la computadora de Remi. Tu trabajo es dejar
funcionando la Fase 1 de los agentes autónomos de punta a punta, **sin pedirle
nada a Remi salvo lo que solo una persona puede hacer**. Lee primero
`agent-runtime/README.md` y `docs/agent-guides/agentes-autonomos.md`.

## Cuándo hablarle a Remi (y cuándo no)

Trabaja solo. Junta lo que necesites de Remi en **un mismo mensaje** y solo
para estas cosas:

1. **Pagos:** activar el plan Hobby de Railway (pide tarjeta) o cargar saldo en
   la Claude Console si la API key no tiene crédito.
2. **Inicios de sesión en el navegador** que no puedas hacer tú (Railway,
   Supabase, Vercel, Claude Console). Lanza el comando de login y pídele solo
   que apruebe en el navegador.
3. **El teléfono:** escanear el QR y agregar el número de agentes al grupo piloto.
4. **Una decisión que cambia producción** y que no está decidida aquí (ver el paso 3).

Todo lo demás (comandos, variables, verificar, reintentar, leer logs, corregir
errores) es tuyo. Si algo falla, investiga y arréglalo antes de escribirle.

## Reglas

- Nunca escribas llaves ni tokens en el chat, en commits ni en archivos que no
  estén en `.gitignore`. Pásalos directo a las variables de Railway o a un
  `.env` local ignorado.
- No borres ni modifiques datos existentes de Supabase. La migración 143 solo
  crea tablas y funciones nuevas.
- No hagas merge a `main` ni cambies la configuración de producción de Vercel
  sin el OK de Remi.
- Al terminar cada paso, verifícalo con lo que dice la columna «Listo cuando».

## Pasos

| # | Paso | Cómo | Listo cuando |
|---|------|------|--------------|
| 0 | Código | `git fetch origin claude/youthful-curie-iypsei && git checkout claude/youthful-curie-iypsei && git pull`. En `agent-runtime/`: `npm ci && npm run build`. | Compila sin errores. |
| 1 | Herramientas | Instala lo que falte: Railway CLI (`npm i -g @railway/cli`), Supabase CLI o `psql`. Revisa `railway --help`: los comandos cambian entre versiones. | `railway whoami` responde (tras login). |
| 2 | Migración | Aplica `supabase/migrations/143_agentes_autonomos.sql` a la base del dashboard (con `psql` y la cadena de conexión de Supabase, o `supabase db query`). Si no tienes credenciales de la base, toma `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` del `.env.local` del dashboard o de Vercel (`vercel env pull`) y pide solo lo que falte. | `select count(*) from agents;` responde 0 sin error. |
| 3 | Dashboard con las tools nuevas | El runtime necesita una URL pública del dashboard que ya tenga `lib/mcp/agent-tools.ts`. Revisa si Vercel ya hizo un *preview deployment* de esta rama (`vercel ls` o la API de GitHub de deployments). Prueba `curl -s -o /dev/null -w "%{http_code}" -X POST <url>/api/mcp`: **401** = sirve (pide token). Si da 200 con una página de login de Vercel o un 403 de protección, el preview no sirve: pregúntale a Remi si hace merge de esta rama a `main` (o si desactiva la protección del preview). | Tienes `DASHBOARD_URL` que responde 401 en `/api/mcp`. |
| 4 | Proyecto en Railway | Desde `agent-runtime/`: `railway login` → `railway init` (nombre: `alphamarino-agentes`). Si pide plan o tarjeta: **pago** → Remi. | `railway status` muestra el proyecto. |
| 5 | Volumen | Volumen montado en `/data` (`railway volume add`, revisa la sintaxis con `--help`). | El servicio lista el volumen en `/data`. |
| 6 | Variables | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY` (si Remi no tiene una, pídele que la cree en la Claude Console y la pegue directo en Railway, no en el chat), `DASHBOARD_URL` (paso 3), `RUNTIME_ADMIN_TOKEN` (genera uno con `openssl rand -hex 32`), `AUTH_DIR=/data/wa-auth`, `AGENTS_PAUSED=true`. | `railway variables` las muestra (con valores ocultos). |
| 7 | Deploy | Hoy el servicio se despliega solo desde GitHub (rama `claude/gracious-meitner-yaoz82`, cuando cambia `agent-runtime/**`); en una instalación desde cero, `railway up` desde `agent-runtime/` (build, start, health check y reinicio están guardados en Railway y se definen en `.railway/railway.ts`; para cambiarlos: `npm ci` dentro de `.railway/`, `railway config plan` y luego `railway config apply`, que redespliega el servicio). Réplicas: 1. Genera dominio con `railway domain`. | `curl https://<dominio>/health` → `"ok":true`. |
| 8 | Vincular el número | Abre `https://<dominio>/qr?token=<RUNTIME_ADMIN_TOKEN>` en el navegador de Remi y pídele que lo escanee desde el teléfono del número de agentes (WhatsApp → Dispositivos vinculados). **Teléfono** → Remi. | `/health` → `"whatsapp":"conectado"`. |
| 9 | Grupo piloto | Pídele a Remi (en el mismo mensaje del QR si se puede) que agregue el número de agentes a un grupo piloto de un proyecto y que alguien escriba algo. Busca el grupo en `whatsapp_chats` (el más reciente con `is_group = true`). Si no está ligado a un proyecto, revisa con Remi cuál es y llena `project_id`. | El grupo existe en `whatsapp_chats` con `project_id`. |
| 10 | Crear el agente | En `agent-runtime/`, con las dos variables de Supabase en el entorno: `node scripts/agente.mjs crear --nombre "Alpha PM" --rol pm --email agente-pm+alphamarino@example.com`, luego `asignar --agente "Alpha PM" --grupo <jid>` y `encender --agente "Alpha PM"`. | `node scripts/agente.mjs lista` muestra ● Alpha PM con el grupo. |
| 11 | Quitar la pausa | `AGENTS_PAUSED=false` en Railway (se redespliega solo o con `railway up`). | `/health` → `"paused":false`. |
| 12 | Prueba de punta a punta | Pide a Remi que escriba en el grupo: «¿Cómo va el proyecto?». Espera ~1 min. Revisa `agent_runs` (status `hecho`, `tools_used` con `estado_proyecto` y `enviar_mensaje_grupo`), `agent_wa_outbox` (status `enviado`) y `mcp_tool_calls` del profile del agente. Si falla, lee `railway logs`, corrige y repite. | El agente respondió en el grupo con datos reales del proyecto. |

## Problemas comunes

- **`/api/mcp` da 401 en el runtime:** la API key del agente no es válida o se revocó.
  Revisa `agent_secrets` y `mcp_api_keys` (que no tenga `revoked_at`).
- **El agente no tiene permisos sobre el proyecto:** vuelve a correr `asignar` cuando el
  grupo ya tenga `project_id` (lo hace miembro del proyecto).
- **Se queda en `reconectando`:** revisa `railway logs`; si dice desvinculado, borra
  `/data/wa-auth` y vuelve a vincular (paso 8).
- **`agent_runs` en `error` con 401/403 de Anthropic:** la API key o el saldo
  (**pago** → Remi).

## Reporte final para Remi

Un solo mensaje corto con: URL del servicio, estado de `/health`, agente creado y
grupo, resultado de la prueba del paso 12 (con el mensaje que envió el agente),
costo de esa corrida (`agent_runs.cost_usd`) y cualquier cosa que haya quedado
pendiente. Nada de llaves ni tokens.
