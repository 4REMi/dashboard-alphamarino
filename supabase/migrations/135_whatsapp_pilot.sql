-- 135_whatsapp_pilot.sql
-- Piloto de WhatsApp (extensión de Chrome → lib/inbox/*). Ver
-- docs/agent-guides/piloto-whatsapp.md.
--
-- whatsapp_chats: configuración de cada chat (antes vivía solo en el
-- navegador). La llave es el id de WhatsApp del chat (jid: …@c.us en
-- individuales, …@g.us en grupos), que no cambia aunque cambie el nombre.
--
-- whatsapp_items: cada paso que propone el piloto (tarea, nota, actualizar o
-- completar una tarea), con su estado. Sirve para: aprobar lo dudoso desde
-- cualquier computadora, ligar tareas con su chat (avisar al cliente cuando
-- se completan) y el resumen diario por Telegram.

CREATE TABLE IF NOT EXISTS whatsapp_chats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  jid TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  is_group BOOLEAN NOT NULL DEFAULT false,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  mode TEXT NOT NULL DEFAULT 'auto' CHECK (mode IN ('auto', 'bitacora', 'tareas')),
  default_assignee_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  auto_create BOOLEAN NOT NULL DEFAULT true,   -- crear lo seguro sin preguntar
  auto_process BOOLEAN NOT NULL DEFAULT false, -- procesar solo al abrir el chat
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS whatsapp_chats_project_idx ON whatsapp_chats(project_id);

CREATE TABLE IF NOT EXISTS whatsapp_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id UUID NOT NULL REFERENCES whatsapp_chats(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('tarea', 'nota_proyecto', 'actualizar_tarea', 'completar_tarea')),
  payload JSONB NOT NULL,          -- el paso tal cual se propuso (o se aprobó editado)
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'discarded', 'error')),
  duda TEXT,
  task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
  -- Tareas ligadas al chat: avisar al cliente cuando se completen.
  client_notice TEXT CHECK (client_notice IN ('pending', 'sent', 'skipped')),
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS whatsapp_items_chat_status_idx ON whatsapp_items(chat_id, status);
CREATE INDEX IF NOT EXISTS whatsapp_items_task_idx ON whatsapp_items(task_id);
CREATE INDEX IF NOT EXISTS whatsapp_items_created_idx ON whatsapp_items(created_at DESC);

-- Escribe solo el servidor (cliente admin, después de validar la API key).
-- Lectura con sesión: admin/subadmin (tarjeta de chats ligados en el proyecto).
ALTER TABLE whatsapp_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wa_chats_select" ON whatsapp_chats FOR SELECT USING (is_admin_or_subadmin());
CREATE POLICY "wa_items_select" ON whatsapp_items FOR SELECT USING (is_admin_or_subadmin());
