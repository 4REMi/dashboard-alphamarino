-- Conexión MCP · Meta Ads: nivel por persona DENTRO de un proyecto
-- ("Sin acceso" / "Solo lee" / "Edita"), elegido por admin en el desglose
-- "Quién puede qué". Restringe además del permiso personal y de los
-- interruptores del proyecto (gana el más bajo). Sin fila = sin restricción
-- extra. Lo aplica requireMetaAccess (lib/mcp/meta-tools.ts).
CREATE TABLE IF NOT EXISTS project_mcp_meta_access (
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  profile_id  UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  level       TEXT NOT NULL CHECK (level IN ('nada', 'lee', 'edita')),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  UUID REFERENCES profiles(id) ON DELETE SET NULL,
  PRIMARY KEY (project_id, profile_id)
);

ALTER TABLE project_mcp_meta_access ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS project_mcp_meta_access_select ON project_mcp_meta_access;
CREATE POLICY project_mcp_meta_access_select ON project_mcp_meta_access
  FOR SELECT USING (is_admin_or_subadmin());

DROP POLICY IF EXISTS project_mcp_meta_access_insert ON project_mcp_meta_access;
CREATE POLICY project_mcp_meta_access_insert ON project_mcp_meta_access
  FOR INSERT WITH CHECK (is_admin());

DROP POLICY IF EXISTS project_mcp_meta_access_update ON project_mcp_meta_access;
CREATE POLICY project_mcp_meta_access_update ON project_mcp_meta_access
  FOR UPDATE USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS project_mcp_meta_access_delete ON project_mcp_meta_access;
CREATE POLICY project_mcp_meta_access_delete ON project_mcp_meta_access
  FOR DELETE USING (is_admin());

NOTIFY pgrst, 'reload schema';
