-- 149_whatsapp_chat_access.sql
-- Watcher de WhatsApp (Arturo): en qué grupos puede usarlo cada subadmin.
-- Lo decide admin en la ficha de la persona (Empleados → Permisos):
--   - permiso personal `mcp_whatsapp` (profiles.permissions): encendido o no;
--   - `mcp_whatsapp_all_groups`: todos los grupos, incluidos los nuevos;
--   - si no es «todos», solo los grupos con fila aquí.
-- Admin siempre puede todo; employee nunca. Lo aplica requireWatcher
-- (lib/mcp/watcher-tools.ts).

CREATE TABLE IF NOT EXISTS whatsapp_chat_access (
  chat_id     UUID NOT NULL REFERENCES whatsapp_chats(id) ON DELETE CASCADE,
  profile_id  UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by  UUID REFERENCES profiles(id) ON DELETE SET NULL,
  PRIMARY KEY (chat_id, profile_id)
);
CREATE INDEX IF NOT EXISTS whatsapp_chat_access_profile_idx ON whatsapp_chat_access(profile_id);

ALTER TABLE whatsapp_chat_access ENABLE ROW LEVEL SECURITY;

-- Cada quien ve sus grupos; admin ve y cambia todo.
DROP POLICY IF EXISTS whatsapp_chat_access_select ON whatsapp_chat_access;
CREATE POLICY whatsapp_chat_access_select ON whatsapp_chat_access
  FOR SELECT USING (is_admin() OR profile_id = auth.uid());

DROP POLICY IF EXISTS whatsapp_chat_access_admin ON whatsapp_chat_access;
CREATE POLICY whatsapp_chat_access_admin ON whatsapp_chat_access
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

NOTIFY pgrst, 'reload schema';
