-- 150_arturo_mensajes.sql
-- Arturo como puente: una persona (o la IA de una persona, por el MCP) le pide
-- a Arturo que mande un mensaje a un grupo desde el número de los agentes
-- (tool mensaje_por_arturo, lib/mcp/watcher-tools.ts). El mensaje entra a la
-- misma bandeja de salida que vacía el gateway; requested_by deja registro
-- de quién lo pidió. Los mensajes de los agentes autónomos lo dejan vacío
-- (los identifica agent_id).

ALTER TABLE agent_wa_outbox ADD COLUMN IF NOT EXISTS requested_by UUID REFERENCES profiles(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS agent_wa_outbox_requested_idx ON agent_wa_outbox(requested_by, created_at DESC) WHERE requested_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_wa_outbox_chat_idx ON agent_wa_outbox(chat_id, created_at DESC);

NOTIFY pgrst, 'reload schema';
