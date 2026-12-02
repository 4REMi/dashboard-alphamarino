-- "Cuenta desde" por oferta adjunta a un proyecto: el primer día desde el que
-- cuentan sus entregables en «Alcance del servicio». NULL = desde que se adjuntó
-- (created_at). Permite registrar periodos pasados cuando una oferta se agregó
-- tarde o se quitó por error y se volvió a agregar.
ALTER TABLE project_service_offers ADD COLUMN IF NOT EXISTS starts_on DATE;

NOTIFY pgrst, 'reload schema';
