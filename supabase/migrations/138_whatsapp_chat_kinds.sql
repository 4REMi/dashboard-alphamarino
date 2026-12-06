-- 138_whatsapp_chat_kinds.sql
-- Piloto de WhatsApp v0.11: cada chat tiene un TIPO (qué es para el negocio) y
-- el tipo decide qué hace el piloto:
--   cliente   → proyecto: tareas, bitácora, avisos al cliente (lo de antes)
--   prospecto → ventas: etapa, datos del negocio, siguiente paso y fecha de
--               seguimiento; cuando hace falta propuesta, entra al hub de
--               cotizaciones (quote_leads, source 'whatsapp')
--   equipo    → tareas internas (sin avisos al cliente)
--   proveedor → encargos (tareas, sin avisos al cliente)
--   otro      → el piloto lo ignora
-- Más la actividad del chat (último mensaje suyo / mío) para la bandeja:
-- quién espera respuesta y qué prospectos se enfriaron.

ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'cliente';
ALTER TABLE whatsapp_chats DROP CONSTRAINT IF EXISTS whatsapp_chats_kind_check;
ALTER TABLE whatsapp_chats ADD CONSTRAINT whatsapp_chats_kind_check
  CHECK (kind IN ('cliente', 'prospecto', 'equipo', 'proveedor', 'otro'));

-- Ventas (solo prospectos).
ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS stage TEXT;            -- nuevo | conversando | propuesta | negociacion | ganado | perdido
ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS prospect JSONB NOT NULL DEFAULT '{}'::jsonb; -- { negocio, necesidad, presupuesto, origen }
ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS next_step TEXT;
ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS follow_up_at DATE;
ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS quote_lead_id UUID REFERENCES quote_leads(id) ON DELETE SET NULL;

-- Actividad (la manda la extensión al abrir el chat).
ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS last_in_at TIMESTAMPTZ;   -- último mensaje del contacto
ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS last_out_at TIMESTAMPTZ;  -- último mensaje mío / del equipo

CREATE INDEX IF NOT EXISTS whatsapp_chats_kind_idx ON whatsapp_chats(kind, follow_up_at);

-- Pasos nuevos de ventas: 'prospecto' (etapa, datos, seguimiento) y
-- 'propuesta' (mandarlo al hub de cotizaciones).
ALTER TABLE whatsapp_items DROP CONSTRAINT IF EXISTS whatsapp_items_kind_check;
ALTER TABLE whatsapp_items ADD CONSTRAINT whatsapp_items_kind_check
  CHECK (kind IN ('tarea', 'nota_proyecto', 'actualizar_tarea', 'completar_tarea', 'prospecto', 'propuesta'));

NOTIFY pgrst, 'reload schema';
