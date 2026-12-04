-- 136_whatsapp_client_context.sql
-- Piloto de WhatsApp: "Contexto del cliente" por chat. Texto libre que escribe
-- el dueño (quién es cada quien en el chat, qué tanto sabe de lo técnico, cómo
-- se expresa, cómo funcionan de verdad las cosas) para que el piloto matice lo
-- que dice el cliente en vez de copiar su interpretación. Ver
-- docs/agent-guides/piloto-whatsapp.md.
ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS client_context TEXT;
