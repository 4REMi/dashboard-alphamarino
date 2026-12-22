-- Arturo por WhatsApp directo (2026-12-22).
--
-- El número de los agentes ya no solo escribe en grupos: también puede
-- escribirle directo a una persona del equipo que lo haya activado en su
-- ficha (por ahora solo admin). Primer uso: el resumen de la mañana del
-- Watcher (cron /api/cron/watcher-digest). Los mensajes que esa persona le
-- conteste siguen ignorándose (el gateway solo lee grupos).
--
-- - profiles.arturo_whatsapp: la persona aceptó que Arturo le escriba al
--   número de profiles.phone. Lo cambia la propia persona (admin) en su ficha.
-- - agent_wa_outbox.to_profile_id: destino directo. Cada fila va a un grupo
--   (chat_id) o a una persona (to_profile_id), nunca a los dos.
--
-- Idempotente. No toca datos existentes.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS arturo_whatsapp BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE agent_wa_outbox ALTER COLUMN chat_id DROP NOT NULL;
ALTER TABLE agent_wa_outbox ADD COLUMN IF NOT EXISTS to_profile_id UUID REFERENCES profiles(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_wa_outbox_destino') THEN
    ALTER TABLE agent_wa_outbox
      ADD CONSTRAINT agent_wa_outbox_destino CHECK (num_nonnulls(chat_id, to_profile_id) = 1);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS agent_wa_outbox_to_profile_idx ON agent_wa_outbox(to_profile_id, created_at DESC) WHERE to_profile_id IS NOT NULL;
