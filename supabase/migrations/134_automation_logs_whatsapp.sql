-- 134_automation_logs_whatsapp.sql
-- El piloto de WhatsApp de la extensión (lib/inbox/whatsapp.ts) registra cada
-- procesamiento en automation_logs con source = 'whatsapp'.
ALTER TABLE automation_logs DROP CONSTRAINT IF EXISTS automation_logs_source_check;
ALTER TABLE automation_logs ADD CONSTRAINT automation_logs_source_check
  CHECK (source IN ('telegram', 'vowen', 'whatsapp'));
