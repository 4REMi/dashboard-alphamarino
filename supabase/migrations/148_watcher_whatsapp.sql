-- 148_watcher_whatsapp.sql
-- Watcher de WhatsApp (Arturo on-demand): el número de los agentes escucha
-- los grupos de proyecto y, cuando alguien lo pide por el MCP
-- (grupos_whatsapp / revisar_grupos), el dashboard corre sobre esos mensajes
-- el mismo análisis del piloto de la extensión, sin Chrome abierto.
--
-- - El gateway (agent-runtime) descarga las notas de voz al bucket privado
--   agent-wa-media y deja la ruta en media_path.
-- - La transcripción se hace al revisar (no al llegar) y se guarda en
--   transcript para no volver a pagarla.
-- - Qué mensajes ya se revisaron lo dice whatsapp_messages (la misma memoria
--   del piloto), con msg_id = wa_msg_id.
-- Ver docs/agent-guides/agentes-autonomos.md.

ALTER TABLE agent_wa_messages ADD COLUMN IF NOT EXISTS media_path TEXT;  -- ruta en el bucket agent-wa-media
ALTER TABLE agent_wa_messages ADD COLUMN IF NOT EXISTS media_mime TEXT;
ALTER TABLE agent_wa_messages ADD COLUMN IF NOT EXISTS transcript TEXT;  -- nota de voz transcrita

INSERT INTO storage.buckets (id, name, public)
VALUES ('agent-wa-media', 'agent-wa-media', false)
ON CONFLICT (id) DO NOTHING;
-- Sin políticas a propósito: solo el cliente de servicio (gateway y dashboard).

-- Grupos donde está el número de los agentes (los que tienen mensajes).
CREATE OR REPLACE FUNCTION agent_wa_chat_ids()
RETURNS TABLE (chat_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT m.chat_id FROM agent_wa_messages m
$$;
REVOKE ALL ON FUNCTION agent_wa_chat_ids() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION agent_wa_chat_ids() TO service_role;

NOTIFY pgrst, 'reload schema';
