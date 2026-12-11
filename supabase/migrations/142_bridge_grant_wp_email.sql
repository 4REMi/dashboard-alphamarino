-- WP Bridge: correo de WordPress por acceso. Si viene, el plugin valida contra
-- ESTE correo en lugar del correo del perfil del Dashboard. Sirve para entrar
-- con un usuario de WordPress que ya existe en el sitio (p. ej. el admin que
-- dio el cliente) sin crear otro usuario con el correo del equipo.
-- El acceso sigue siendo de una persona del equipo (profile_id): la bitácora
-- atribuye a esa persona lo que llegue con este correo en este sitio.
ALTER TABLE bridge_grants ADD COLUMN IF NOT EXISTS wp_email TEXT
  CHECK (wp_email IS NULL OR (wp_email = lower(wp_email) AND length(wp_email) <= 200));
