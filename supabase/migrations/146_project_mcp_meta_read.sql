-- Conexión MCP por proyecto, desglosada: además de "editar" (meta_write,
-- migración 145) ahora hay "leer" (meta_read). Encendido por defecto para no
-- cortar lo que ya funciona; editar sigue apagado por defecto. Apagar leer
-- también apaga editar en la práctica (lib/mcp/meta-tools.ts → requireMetaAccess).
-- Va junto con los permisos por persona mcp_meta_read / mcp_meta_write en
-- profiles.permissions (sin migración: es JSON).
ALTER TABLE project_ai_permissions ADD COLUMN IF NOT EXISTS meta_read BOOLEAN NOT NULL DEFAULT true;

NOTIFY pgrst, 'reload schema';
