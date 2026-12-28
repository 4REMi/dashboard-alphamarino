-- 154_arturo_comandos.sql
-- Arturo bajo comando: un admin puede pedirle, desde cualquier IA conectada al
-- MCP, lo que haría con el celular en la mano (escribirle a una persona, crear
-- un grupo, mandar un archivo…). Ver docs/agent-guides/agentes-autonomos.md.
--
-- - agent_wa_commands: cada orden. Nace 'propuesto' (se le enseña a la
--   persona), pasa a 'pendiente' cuando confirma y el gateway la ejecuta UNA
--   vez. Queda como registro de quién pidió qué.
-- - agent_wa_direct: chats individuales del número de los agentes. Van aparte
--   de whatsapp_chats, que es de los chats de la extensión (otro número).
--
-- Idempotente. No toca datos existentes.

CREATE TABLE IF NOT EXISTS agent_wa_commands (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action       TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
  preview      TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'propuesto' CHECK (status IN ('propuesto', 'pendiente', 'corriendo', 'hecho', 'error')),
  result       JSONB,
  error        TEXT,
  chat_id      UUID REFERENCES whatsapp_chats(id) ON DELETE SET NULL, -- grupo que creó o al que entró
  requested_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agent_wa_commands_open_idx ON agent_wa_commands(confirmed_at) WHERE status IN ('pendiente', 'corriendo');
CREATE INDEX IF NOT EXISTS agent_wa_commands_who_idx ON agent_wa_commands(requested_by, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_wa_direct (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  jid         TEXT NOT NULL,
  phone       TEXT,                 -- solo dígitos; vacío si WhatsApp no da el número
  sender_name TEXT,                 -- como se llama la persona en WhatsApp (solo entrantes)
  wa_msg_id   TEXT NOT NULL,
  direction   TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  body        TEXT NOT NULL DEFAULT '',
  media_kind  TEXT,
  media_path  TEXT,
  media_mime  TEXT,
  transcript  TEXT,
  sent_at     TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (jid, wa_msg_id)
);
CREATE INDEX IF NOT EXISTS agent_wa_direct_jid_idx ON agent_wa_direct(jid, sent_at DESC);
CREATE INDEX IF NOT EXISTS agent_wa_direct_sent_idx ON agent_wa_direct(sent_at DESC);

ALTER TABLE agent_wa_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_wa_direct   ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS agent_wa_commands_admin_read ON agent_wa_commands;
CREATE POLICY agent_wa_commands_admin_read ON agent_wa_commands FOR SELECT USING (is_admin());
DROP POLICY IF EXISTS agent_wa_direct_admin_read ON agent_wa_direct;
CREATE POLICY agent_wa_direct_admin_read ON agent_wa_direct FOR SELECT USING (is_admin());

-- Un grupo recién creado por Arturo cuenta como suyo aunque nadie haya escrito.
CREATE OR REPLACE FUNCTION agent_wa_chat_ids()
RETURNS TABLE (chat_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.chat_id FROM agent_wa_messages m
  UNION
  SELECT c.chat_id FROM agent_wa_commands c WHERE c.chat_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION agent_wa_chat_ids() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION agent_wa_chat_ids() TO service_role;

NOTIFY pgrst, 'reload schema';
