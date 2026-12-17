-- 143_agentes_autonomos.sql
-- Agentes autónomos, Fase 1 (MVP técnico). Ver docs/agent-guides/agentes-autonomos.md.
--
-- Un agente NO es un proceso: es una fila en `agents` con su propio profile
-- (aparece en equipos y tareas como cualquier empleado) y su propia API key
-- del MCP (cada acción queda en mcp_tool_calls con su profile_id). Un solo
-- servicio en Railway (agent-runtime/) mantiene la sesión de WhatsApp
-- (Baileys) y ejecuta a todos los agentes desde una cola en esta base.
--
-- Flujo:
--   mensaje en grupo → agent_wa_messages → enqueue_agent_job (con debounce)
--   → runner reclama el trabajo (claim_agent_job) → Claude + MCP del dashboard
--   → enviar_mensaje_grupo (tool del MCP) → agent_wa_outbox → gateway lo envía.
--
-- Todo lo escribe/lee el servidor con la service role. Solo admin lee desde
-- el dashboard; los secretos (`agent_secrets`) no tienen política: nadie con
-- sesión los puede leer.

-- ── Agentes ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS agents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id   UUID NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  role         TEXT NOT NULL,                       -- 'pm', 'client_success', … (plantilla de rol)
  instructions TEXT NOT NULL DEFAULT '',            -- instrucciones propias del agente (se suman a las del rol)
  model        TEXT NOT NULL DEFAULT 'claude-opus-5-5',
  effort       TEXT NOT NULL DEFAULT 'medium' CHECK (effort IN ('low', 'medium', 'high', 'xhigh', 'max')),
  tools        TEXT[],                              -- herramientas del MCP permitidas; NULL = todas
  enabled      BOOLEAN NOT NULL DEFAULT false,      -- interruptor de apagado del agente
  limits       JSONB NOT NULL DEFAULT '{"max_msgs_per_hour": 10, "debounce_seconds": 20}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Secretos del agente (la API key del MCP en texto plano, para que el
-- runtime se autentique como el agente). RLS sin políticas = solo service role.
CREATE TABLE IF NOT EXISTS agent_secrets (
  agent_id    UUID PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  mcp_api_key TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- En qué grupos vive cada agente. El proyecto sale de whatsapp_chats.project_id.
CREATE TABLE IF NOT EXISTS agent_chats (
  agent_id   UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  chat_id    UUID NOT NULL REFERENCES whatsapp_chats(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, chat_id)
);
CREATE INDEX IF NOT EXISTS agent_chats_chat_idx ON agent_chats(chat_id);

-- ── Mensajes de los grupos (con texto: es la memoria del agente) ──
-- Distinta de whatsapp_messages (la de la extensión, que no guarda texto).
CREATE TABLE IF NOT EXISTS agent_wa_messages (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id     UUID NOT NULL REFERENCES whatsapp_chats(id) ON DELETE CASCADE,
  wa_msg_id   TEXT NOT NULL,
  direction   TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  sender_jid  TEXT,
  sender_name TEXT,
  body        TEXT NOT NULL DEFAULT '',
  media_kind  TEXT,                                 -- 'imagen', 'nota_de_voz', 'documento', …
  agent_id    UUID REFERENCES agents(id) ON DELETE SET NULL, -- si lo envió un agente
  sent_at     TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (chat_id, wa_msg_id)
);
CREATE INDEX IF NOT EXISTS agent_wa_messages_chat_idx ON agent_wa_messages(chat_id, sent_at DESC);

-- ── Bandeja de salida (la llena el MCP, la vacía el gateway) ─────
CREATE TABLE IF NOT EXISTS agent_wa_outbox (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id    UUID NOT NULL REFERENCES whatsapp_chats(id) ON DELETE CASCADE,
  agent_id   UUID REFERENCES agents(id) ON DELETE SET NULL,
  body       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'enviado', 'error')),
  error      TEXT,
  wa_msg_id  TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agent_wa_outbox_pending_idx ON agent_wa_outbox(created_at) WHERE status = 'pendiente';
CREATE INDEX IF NOT EXISTS agent_wa_outbox_agent_idx ON agent_wa_outbox(agent_id, created_at DESC);

-- ── Cola de trabajos ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS agent_jobs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id    UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  chat_id     UUID REFERENCES whatsapp_chats(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('mensaje', 'horario', 'manual')),
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  status      TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'corriendo', 'hecho', 'error')),
  run_after   TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts    INTEGER NOT NULL DEFAULT 0,
  locked_at   TIMESTAMPTZ,
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agent_jobs_ready_idx ON agent_jobs(run_after) WHERE status = 'pendiente';
-- Debounce: a lo más UN trabajo pendiente por agente y chat. Varios mensajes
-- seguidos se juntan en una sola corrida.
CREATE UNIQUE INDEX IF NOT EXISTS agent_jobs_one_pending_idx
  ON agent_jobs(agent_id, chat_id) WHERE status = 'pendiente' AND chat_id IS NOT NULL;

-- ── Corridas (qué hizo cada agente, cuánto costó) ────────────────
CREATE TABLE IF NOT EXISTS agent_runs (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id           UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  job_id             UUID REFERENCES agent_jobs(id) ON DELETE SET NULL,
  chat_id            UUID REFERENCES whatsapp_chats(id) ON DELETE SET NULL,
  status             TEXT NOT NULL DEFAULT 'corriendo' CHECK (status IN ('corriendo', 'hecho', 'error', 'rechazado')),
  model              TEXT,
  tools_used         TEXT[] NOT NULL DEFAULT '{}',
  summary            TEXT,                          -- texto final del agente (sus notas, no lo que envió)
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd           NUMERIC(10, 4),
  error              TEXT,
  started_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agent_runs_agent_idx ON agent_runs(agent_id, started_at DESC);

-- ── Funciones de la cola ──────────────────────────────────────────

-- Encola (o pospone, si ya hay uno pendiente) el trabajo de un agente en un chat.
CREATE OR REPLACE FUNCTION enqueue_agent_job(p_agent_id UUID, p_chat_id UUID, p_kind TEXT, p_delay_seconds INTEGER)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO agent_jobs (agent_id, chat_id, kind, run_after)
  VALUES (p_agent_id, p_chat_id, p_kind, now() + make_interval(secs => p_delay_seconds))
  ON CONFLICT (agent_id, chat_id) WHERE status = 'pendiente' AND chat_id IS NOT NULL
  DO UPDATE SET run_after = EXCLUDED.run_after;
$$;

-- Reclama el siguiente trabajo listo (o uno que se quedó "corriendo" más de
-- 15 min porque el proceso se cayó). SKIP LOCKED: varias réplicas del runner
-- nunca toman el mismo trabajo.
CREATE OR REPLACE FUNCTION claim_agent_job()
RETURNS SETOF agent_jobs LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE agent_jobs SET status = 'corriendo', locked_at = now(), attempts = attempts + 1
  WHERE id = (
    SELECT id FROM agent_jobs
    WHERE (status = 'pendiente' AND run_after <= now())
       OR (status = 'corriendo' AND locked_at < now() - interval '15 minutes' AND attempts < 3)
    ORDER BY run_after
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  RETURNING *;
$$;

REVOKE ALL ON FUNCTION enqueue_agent_job(UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION claim_agent_job() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION enqueue_agent_job(UUID, UUID, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION claim_agent_job() TO service_role;

-- ── RLS: solo admin lee; nadie escribe con sesión ────────────────
ALTER TABLE agents            ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_secrets     ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_chats       ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_wa_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_wa_outbox   ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_jobs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_runs        ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agents_admin_read ON agents;
CREATE POLICY agents_admin_read ON agents FOR SELECT USING (is_admin());
DROP POLICY IF EXISTS agent_chats_admin_read ON agent_chats;
CREATE POLICY agent_chats_admin_read ON agent_chats FOR SELECT USING (is_admin());
DROP POLICY IF EXISTS agent_wa_messages_admin_read ON agent_wa_messages;
CREATE POLICY agent_wa_messages_admin_read ON agent_wa_messages FOR SELECT USING (is_admin());
DROP POLICY IF EXISTS agent_wa_outbox_admin_read ON agent_wa_outbox;
CREATE POLICY agent_wa_outbox_admin_read ON agent_wa_outbox FOR SELECT USING (is_admin());
DROP POLICY IF EXISTS agent_jobs_admin_read ON agent_jobs;
CREATE POLICY agent_jobs_admin_read ON agent_jobs FOR SELECT USING (is_admin());
DROP POLICY IF EXISTS agent_runs_admin_read ON agent_runs;
CREATE POLICY agent_runs_admin_read ON agent_runs FOR SELECT USING (is_admin());

NOTIFY pgrst, 'reload schema';
