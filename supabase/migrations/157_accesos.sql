-- 157_accesos.sql
-- Accesos y activos (/accesos, solo admin): qué tiene cada persona fuera del
-- dashboard — cuentas, contraseñas compartidas, cuentas a su nombre y equipo.
-- Lo interno (rol, IA, WP Bridge, Telegram) no se guarda aquí: se lee en vivo.
-- Guía: docs/agent-guides/accesos.md
--
-- NUNCA guarda contraseñas. Idempotente; no cambia datos existentes.

CREATE TABLE IF NOT EXISTS team_accesses (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by   UUID REFERENCES profiles(id) ON DELETE SET NULL,

  -- SET NULL a propósito: si se elimina a la persona, sus accesos externos
  -- siguen existiendo allá afuera. holder_name conserva de quién eran.
  profile_id   UUID REFERENCES profiles(id) ON DELETE SET NULL,
  holder_name  TEXT NOT NULL,

  kind         TEXT NOT NULL DEFAULT 'usuario'
               CHECK (kind IN ('usuario', 'compartida', 'dueno', 'equipo')),
  platform     TEXT NOT NULL,        -- "Google Drive", "Shopify", "Laptop"…
  account      TEXT,                 -- con qué correo o usuario entra, o nº de serie
  level        TEXT,                 -- "Administrador", "Editor"…
  customer_id  UUID REFERENCES customers(id) ON DELETE SET NULL,  -- NULL = de la agencia
  url          TEXT,                 -- dónde se quita
  removed_by   TEXT,                 -- quién lo puede quitar
  notes        TEXT,

  revoked_at   TIMESTAMPTZ,          -- NULL = lo sigue teniendo
  revoked_by   UUID REFERENCES profiles(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS team_accesses_profile_idx ON team_accesses(profile_id);

ALTER TABLE team_accesses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_accesses_admin ON team_accesses;
CREATE POLICY team_accesses_admin ON team_accesses FOR ALL USING (is_admin()) WITH CHECK (is_admin());

SELECT apply_suspension_guard();

NOTIFY pgrst, 'reload schema';
