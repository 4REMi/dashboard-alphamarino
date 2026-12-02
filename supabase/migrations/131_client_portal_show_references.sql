-- Ajuste por proyecto: mostrar en el panel del cliente las referencias de cada
-- guion (miniaturas de los anuncios tropicalizados y de las imágenes de formato
-- del brief) y el enlace al brief completo. Pensado para clientes con equipo de
-- producción propio. Apagado por defecto: sin encenderlo nada cambia.
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS client_portal_show_references BOOLEAN NOT NULL DEFAULT FALSE;

NOTIFY pgrst, 'reload schema';
