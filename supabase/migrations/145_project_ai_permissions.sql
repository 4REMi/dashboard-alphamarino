-- Interruptor por proyecto: ¿la IA (MCP) puede MODIFICAR las campañas de Meta
-- de este proyecto? Leer sigue permitido para admin/subadmin. Admin siempre
-- puede; para subadmin (y cualquier otro rol que algún día opere Meta) hace
-- falta meta_write = true. Sin fila = apagado.
--
-- Tabla aparte de project_integrations a propósito: esa la puede editar un
-- subadmin (conectar/cambiar cuenta), y este permiso solo lo mueve admin.
CREATE TABLE IF NOT EXISTS project_ai_permissions (
  project_id  UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  meta_write  BOOLEAN NOT NULL DEFAULT false,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  UUID REFERENCES profiles(id) ON DELETE SET NULL
);

ALTER TABLE project_ai_permissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS project_ai_permissions_select ON project_ai_permissions;
CREATE POLICY project_ai_permissions_select ON project_ai_permissions
  FOR SELECT USING (is_admin_or_subadmin());

DROP POLICY IF EXISTS project_ai_permissions_insert ON project_ai_permissions;
CREATE POLICY project_ai_permissions_insert ON project_ai_permissions
  FOR INSERT WITH CHECK (is_admin());

DROP POLICY IF EXISTS project_ai_permissions_update ON project_ai_permissions;
CREATE POLICY project_ai_permissions_update ON project_ai_permissions
  FOR UPDATE USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS project_ai_permissions_delete ON project_ai_permissions;
CREATE POLICY project_ai_permissions_delete ON project_ai_permissions
  FOR DELETE USING (is_admin());

NOTIFY pgrst, 'reload schema';
