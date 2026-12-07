-- Registro de llamadas al MCP: una fila por cada herramienta que llama
-- cualquier persona (Claude, ChatGPT…) a través de /api/mcp. Lo escribe el
-- servidor en lib/mcp/call-log.ts antes de que corra cualquier herramienta,
-- así que no depende del cliente y no se puede saltar. Solo admin lo ve en
-- /actividad-ia → "Llamadas MCP". Retención: 180 días (la purga corre en
-- /api/cron/check-cycles).
CREATE TABLE IF NOT EXISTS mcp_tool_calls (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  profile_id     UUID REFERENCES profiles(id) ON DELETE SET NULL,
  tool           TEXT NOT NULL,
  args           JSONB,                -- recortados y con secretos tapados
  ok             BOOLEAN NOT NULL,
  error          TEXT,                 -- mensaje recortado si falló
  duration_ms    INTEGER,
  via            TEXT,                 -- "API key: <nombre>" o "OAuth: <cliente>"
  api_key_id     UUID REFERENCES mcp_api_keys(id) ON DELETE SET NULL,
  oauth_grant_id UUID REFERENCES mcp_oauth_grants(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS mcp_tool_calls_created_idx ON mcp_tool_calls (created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tool_calls_profile_idx ON mcp_tool_calls (profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tool_calls_tool_idx    ON mcp_tool_calls (tool, created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tool_calls_errors_idx  ON mcp_tool_calls (created_at DESC) WHERE NOT ok;

-- Solo admin lee; nadie escribe con sesión (el servidor usa el cliente admin).
ALTER TABLE mcp_tool_calls ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mcp_tool_calls_admin_read ON mcp_tool_calls;
CREATE POLICY mcp_tool_calls_admin_read ON mcp_tool_calls FOR SELECT USING (is_admin());

NOTIFY pgrst, 'reload schema';
