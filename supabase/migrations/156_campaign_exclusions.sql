-- Campañas automáticas: todo lo que tuvo actividad en el ciclo cuenta. En vez
-- de ELEGIR campañas (synced_campaign_ids, migración 089: una campaña nueva se
-- quedaba fuera del gasto sin avisar) ahora solo se EXCLUYE lo que no va.
-- synced_campaign_ids queda sin uso; no se borra para poder consultarla.
ALTER TABLE paid_media_context ADD COLUMN IF NOT EXISTS excluded_campaign_ids TEXT[] NOT NULL DEFAULT '{}';

-- Cuadre de cada sincronización: total de la cuenta según Meta contra lo
-- registrado + lo excluido. Tabla aparte (no columnas de paid_media_cycles)
-- para no mezclarse con la foto que usa "Reparar ciclos".
CREATE TABLE IF NOT EXISTS meta_cycle_spend_checks (
  cycle_id       UUID PRIMARY KEY REFERENCES paid_media_cycles(id) ON DELETE CASCADE,
  project_id     UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  account_spend  NUMERIC(14,2),          -- NULL = Meta no dio el total
  recorded_spend NUMERIC(14,2) NOT NULL,
  excluded       JSONB NOT NULL DEFAULT '[]', -- [{ id, name, spend }]
  checked_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE meta_cycle_spend_checks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "meta_cycle_spend_checks_all" ON meta_cycle_spend_checks;
CREATE POLICY "meta_cycle_spend_checks_all" ON meta_cycle_spend_checks FOR ALL
  USING (is_admin_or_subadmin()) WITH CHECK (is_admin_or_subadmin());

NOTIFY pgrst, 'reload schema';
