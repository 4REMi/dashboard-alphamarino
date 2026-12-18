-- Registro de costos de APIs externas: una fila por cada llamada que el
-- dashboard hace a un proveedor que cobra (Claude, Gemini, Groq, APIMart,
-- Replicate…). Lo escribe el servidor en lib/api-costs/log.ts después de
-- responder (after()), nunca el navegador. Solo admin lo ve en
-- /actividad-ia → "Costos".
--
-- El costo es una ESTIMACIÓN: unidades que reporta el proveedor (tokens,
-- segundos de audio, imágenes) × la tarifa de lib/api-costs/pricing.ts en el
-- momento de la llamada. NULL = no hay tarifa para ese modelo (no se adivina).
-- Sin purga: es historial de gasto.
CREATE TABLE IF NOT EXISTS api_calls (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  provider           TEXT NOT NULL,         -- anthropic | gemini | groq | apimart | replicate | openai
  model              TEXT,                  -- el que respondió (p. ej. claude-sonnet-4-6)
  feature            TEXT NOT NULL,         -- qué parte del dashboard la hizo (lib/api-costs/features.ts)
  profile_id         UUID REFERENCES profiles(id) ON DELETE SET NULL,  -- quién la provocó, si había sesión
  project_id         UUID REFERENCES projects(id) ON DELETE SET NULL,
  ok                 BOOLEAN NOT NULL,
  http_status        INTEGER,
  error              TEXT,
  duration_ms        INTEGER,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  units              JSONB,                 -- otras unidades: { audio_seconds, images, video_seconds, … }
  cost_usd           NUMERIC(12, 6)         -- NULL = sin tarifa conocida
);

CREATE INDEX IF NOT EXISTS api_calls_created_idx  ON api_calls (created_at DESC);
CREATE INDEX IF NOT EXISTS api_calls_feature_idx  ON api_calls (feature, created_at DESC);
CREATE INDEX IF NOT EXISTS api_calls_provider_idx ON api_calls (provider, created_at DESC);
CREATE INDEX IF NOT EXISTS api_calls_profile_idx  ON api_calls (profile_id, created_at DESC);

-- Solo admin lee; nadie escribe con sesión (el servidor usa el cliente admin).
ALTER TABLE api_calls ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS api_calls_admin_read ON api_calls;
CREATE POLICY api_calls_admin_read ON api_calls FOR SELECT USING (is_admin());

-- Vista unificada para la pestaña "Costos": las llamadas del dashboard más
-- las corridas de los agentes autónomos (agent-runtime en Railway ya guarda
-- su costo en agent_runs). security_invoker: respeta el RLS de cada tabla.
CREATE OR REPLACE VIEW api_call_costs WITH (security_invoker = true) AS
SELECT
  c.id, c.created_at, c.provider, c.model, c.feature, c.profile_id, c.project_id,
  c.ok, c.http_status, c.error, c.duration_ms,
  c.input_tokens, c.output_tokens, c.cache_read_tokens, c.cache_write_tokens,
  c.units, c.cost_usd
FROM api_calls c
UNION ALL
SELECT
  r.id, r.started_at, 'anthropic', r.model, 'agentes.corrida', a.profile_id, ch.project_id,
  r.status <> 'error', NULL, r.error,
  CASE WHEN r.finished_at IS NULL THEN NULL ELSE (EXTRACT(EPOCH FROM (r.finished_at - r.started_at)) * 1000)::INTEGER END,
  r.input_tokens, r.output_tokens, r.cache_read_tokens, r.cache_write_tokens,
  jsonb_build_object('agente', a.name), r.cost_usd
FROM agent_runs r
JOIN agents a ON a.id = r.agent_id
LEFT JOIN whatsapp_chats ch ON ch.id = r.chat_id;

NOTIFY pgrst, 'reload schema';
