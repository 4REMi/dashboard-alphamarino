-- Los briefs deben llevar la línea de marca (Brand Line) de su concepto.
-- createBrief ya la hereda al crearse, pero briefs viejos, o creados cuando el
-- concepto aún no tenía línea, quedaron en NULL y por eso ni el brief público ni
-- la generación con IA la mencionaban. Solo rellena los que están vacíos.
UPDATE creative_briefs b
SET brand_line_id = c.brand_line_id
FROM creative_concepts c
WHERE b.concept_id = c.id
  AND b.brand_line_id IS NULL
  AND c.brand_line_id IS NOT NULL;
