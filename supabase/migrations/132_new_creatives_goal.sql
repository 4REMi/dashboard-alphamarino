-- Meta de creativos NUEVOS por ciclo, por proyecto (paid media). Cada cliente
-- tiene una distinta; NULL = sin meta (solo se muestra el conteo).
-- "Nuevo del ciclo" = pieza cuya primera versión nació en ese ciclo
-- (creative_assets.cycle_id de la versión original). Las versiones corregidas
-- (revises_asset_id) no cuentan. El ciclo de origen se puede mover a mano.
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS new_creatives_goal INTEGER CHECK (new_creatives_goal IS NULL OR new_creatives_goal >= 0);

NOTIFY pgrst, 'reload schema';
