-- Alpha Marino WP Bridge: compuerta desde el Dashboard.
--
-- El plugin de WordPress (repo privado 4REMi/alphamarino-wp-bridge) llega
-- CERRADO a cada sitio. Se registra solo aquí, y el admin abre la compuerta
-- por empleado (nivel + vencimiento) desde /bridge. El plugin consulta los
-- accesos con firma Ed25519 y manda su bitácora (solo cambios y rechazos).
--
-- Todo es solo-admin y solo vía servidor: RLS activado SIN políticas, así que
-- únicamente el cliente de servicio (createAdminClient) puede leer o escribir.
-- La UI y el MCP pasan por server code que exige role = 'admin'.

CREATE TABLE IF NOT EXISTS bridge_sites (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  home_url                TEXT NOT NULL,
  site_name               TEXT,
  status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'blocked')),
  -- Solo para sitios propios de Alpha Marino fuera de staging (p. ej. alphamarino.com).
  allow_production        BOOLEAN NOT NULL DEFAULT FALSE,
  is_staging              BOOLEAN NOT NULL DEFAULT FALSE,
  -- Llave HMAC compartida con el plugin (la genera el plugin al registrarse).
  secret                  TEXT NOT NULL,
  installed_by_email      TEXT,
  installed_by_name       TEXT,
  installed_by_profile_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  project_id              UUID REFERENCES projects(id) ON DELETE SET NULL,
  wp_version              TEXT,
  bridge_version          TEXT,
  last_seen_at            TIMESTAMPTZ,
  deactivated_at          TIMESTAMPTZ,
  last_alert_at           TIMESTAMPTZ,
  notes                   TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS bridge_sites_home_url_idx ON bridge_sites (home_url);

-- Un acceso = un empleado en un sitio, con nivel y vencimiento.
CREATE TABLE IF NOT EXISTS bridge_grants (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     UUID NOT NULL REFERENCES bridge_sites(id) ON DELETE CASCADE,
  profile_id  UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  level       TEXT NOT NULL CHECK (level IN ('read', 'write', 'files')),
  expires_at  TIMESTAMPTZ NOT NULL,
  auto        BOOLEAN NOT NULL DEFAULT FALSE,
  created_by  UUID REFERENCES profiles(id) ON DELETE SET NULL,
  revoked_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS bridge_grants_site_idx ON bridge_grants (site_id);

-- Autoaprobar por empleado: cuando ESE empleado instala el plugin en un
-- sitio, la compuerta se le abre sola con este nivel y esta duración.
CREATE TABLE IF NOT EXISTS bridge_employee_settings (
  profile_id    UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  auto_approve  BOOLEAN NOT NULL DEFAULT FALSE,
  auto_level    TEXT NOT NULL DEFAULT 'write' CHECK (auto_level IN ('read', 'write', 'files')),
  auto_days     INT NOT NULL DEFAULT 30 CHECK (auto_days BETWEEN 1 AND 365),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Bitácora central: solo cambios, rechazos y eventos de ciclo de vida
-- (las lecturas se quedan en la bitácora local de cada sitio).
-- Detalle 12 meses; después queda solo bridge_daily_summary.
CREATE TABLE IF NOT EXISTS bridge_events (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id      UUID NOT NULL REFERENCES bridge_sites(id) ON DELETE CASCADE,
  local_id     BIGINT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  kind         TEXT NOT NULL DEFAULT 'call' CHECK (kind IN ('call', 'auth_failed', 'lifecycle')),
  user_login   TEXT NOT NULL DEFAULT '',
  user_email   TEXT NOT NULL DEFAULT '',
  profile_id   UUID REFERENCES profiles(id) ON DELETE SET NULL,
  app_password TEXT NOT NULL DEFAULT '',
  ip           TEXT NOT NULL DEFAULT '',
  method       TEXT NOT NULL DEFAULT '',
  route        TEXT NOT NULL DEFAULT '',
  target       TEXT NOT NULL DEFAULT '',
  status       INT NOT NULL DEFAULT 0,
  is_write     BOOLEAN NOT NULL DEFAULT FALSE,
  summary      TEXT NOT NULL DEFAULT '',
  hash_before  TEXT NOT NULL DEFAULT '',
  hash_after   TEXT NOT NULL DEFAULT '',
  UNIQUE (site_id, local_id)
);
CREATE INDEX IF NOT EXISTS bridge_events_created_idx ON bridge_events (created_at DESC);
CREATE INDEX IF NOT EXISTS bridge_events_site_idx ON bridge_events (site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bridge_events_profile_idx ON bridge_events (profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bridge_daily_summary (
  site_id     UUID NOT NULL REFERENCES bridge_sites(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  user_email  TEXT NOT NULL DEFAULT '',
  writes      INT NOT NULL DEFAULT 0,
  rejections  INT NOT NULL DEFAULT 0,
  lifecycle   INT NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, user_email)
);

-- Versiones del plugin para la autoactualización. El zip vive en el bucket
-- privado bridge-releases; el plugin solo instala zips cuya huella venga
-- firmada con la llave del Dashboard.
CREATE TABLE IF NOT EXISTS bridge_releases (
  version       TEXT PRIMARY KEY,
  storage_path  TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  signature     TEXT NOT NULL,
  notes         TEXT,
  withdrawn     BOOLEAN NOT NULL DEFAULT FALSE,
  published_by  UUID REFERENCES profiles(id) ON DELETE SET NULL,
  published_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE bridge_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE bridge_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE bridge_employee_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE bridge_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE bridge_daily_summary ENABLE ROW LEVEL SECURITY;
ALTER TABLE bridge_releases ENABLE ROW LEVEL SECURITY;
-- Sin políticas a propósito: solo el cliente de servicio.

INSERT INTO storage.buckets (id, name, public)
VALUES ('bridge-releases', 'bridge-releases', false)
ON CONFLICT (id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
