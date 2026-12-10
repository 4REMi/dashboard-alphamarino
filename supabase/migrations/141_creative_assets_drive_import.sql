-- Importar creativos desde Google Drive al Creative Tracker.
--
-- En vez de subir el archivo desde el navegador, se pega el link de Drive
-- (archivo o carpeta) y el servidor descarga el video a Storage
-- (bucket creative-assets, igual que una subida normal). El asset se crea
-- al instante con import_status = 'pending' y un trabajador en segundo plano
-- (/api/drive-import-worker, lib/drive/import-jobs.ts) hace la descarga.
-- Cuando termina, import_status vuelve a NULL y el asset es idéntico a uno
-- subido a mano (file_path, thumbnail_path, asset_url).
--
-- import_status: NULL = listo (o nunca vino de Drive) · 'pending' = en cola ·
-- 'importing' = descargando · 'error' = falló (import_error dice por qué).
--
-- Videos grandes (hasta 2 GB): se copian por trozos de 6 MB con la subida
-- reanudable de Storage, sin cargarlos en memoria. Si una vuelta del
-- trabajador se acaba (300 s), el asset vuelve a la cola con su avance
-- (import_bytes_done) y la siguiente vuelta continúa desde ese byte.

ALTER TABLE creative_assets
  ADD COLUMN IF NOT EXISTS source_kind        TEXT,         -- 'drive' (las subidas a mano quedan NULL)
  ADD COLUMN IF NOT EXISTS drive_file_id      TEXT,
  ADD COLUMN IF NOT EXISTS drive_resource_key TEXT,         -- links viejos de Drive la necesitan
  ADD COLUMN IF NOT EXISTS drive_file_name    TEXT,
  ADD COLUMN IF NOT EXISTS import_status      TEXT,
  ADD COLUMN IF NOT EXISTS import_error       TEXT,
  ADD COLUMN IF NOT EXISTS import_attempts    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS import_started_at  TIMESTAMPTZ,
  -- Copia por trozos (videos grandes): se puede continuar donde se quedó.
  ADD COLUMN IF NOT EXISTS import_upload_url  TEXT,         -- subida reanudable de Storage (dura 24 h)
  ADD COLUMN IF NOT EXISTS import_target_path TEXT,         -- ruta final en creative-assets
  ADD COLUMN IF NOT EXISTS import_bytes_done  BIGINT,
  ADD COLUMN IF NOT EXISTS import_bytes_total BIGINT;

ALTER TABLE creative_assets DROP CONSTRAINT IF EXISTS creative_assets_import_status_check;
ALTER TABLE creative_assets ADD CONSTRAINT creative_assets_import_status_check
  CHECK (import_status IS NULL OR import_status IN ('pending', 'importing', 'error'));

-- Cola del trabajador (pocas filas a la vez).
CREATE INDEX IF NOT EXISTS creative_assets_import_queue_idx
  ON creative_assets (import_status, created_at) WHERE import_status IS NOT NULL;

-- Avisar "este archivo de Drive ya está en el proyecto".
CREATE INDEX IF NOT EXISTS creative_assets_drive_file_idx
  ON creative_assets (project_id, drive_file_id) WHERE drive_file_id IS NOT NULL;
