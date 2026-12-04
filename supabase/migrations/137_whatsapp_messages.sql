-- 137_whatsapp_messages.sql
-- Piloto de WhatsApp v0.10: memoria de mensajes usados en el dashboard (antes
-- vivía solo en el navegador y se perdía con recargas, errores u otra
-- computadora). Un renglón por mensaje que ya entró a un procesamiento: cuándo,
-- en qué corrida (run_id → whatsapp_items.run_id = qué generó) y, si era nota
-- de voz, su transcripción (para mostrarla y no volver a transcribir). El texto
-- de los mensajes NO se guarda.
--
-- Además: todo queda para aprobar salvo que el chat tenga el autopiloto
-- (auto_create) encendido; los chats ya configurados lo dejan apagado.

CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id UUID NOT NULL REFERENCES whatsapp_chats(id) ON DELETE CASCADE,
  msg_id TEXT NOT NULL,             -- data-id del mensaje en WhatsApp Web
  transcript TEXT,                  -- solo notas de voz
  run_id UUID,                      -- corrida en la que se usó
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  UNIQUE (chat_id, msg_id)
);
CREATE INDEX IF NOT EXISTS whatsapp_messages_chat_idx ON whatsapp_messages(chat_id, processed_at DESC);

ALTER TABLE whatsapp_items ADD COLUMN IF NOT EXISTS run_id UUID;
CREATE INDEX IF NOT EXISTS whatsapp_items_run_idx ON whatsapp_items(run_id);

ALTER TABLE whatsapp_chats ALTER COLUMN auto_create SET DEFAULT false;
UPDATE whatsapp_chats SET auto_create = false, auto_process = false;

ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "wa_messages_select" ON whatsapp_messages;
CREATE POLICY "wa_messages_select" ON whatsapp_messages FOR SELECT USING (is_admin_or_subadmin());
