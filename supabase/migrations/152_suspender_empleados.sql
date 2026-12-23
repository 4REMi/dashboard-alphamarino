-- 152_suspender_empleados.sql
-- Suspender a una persona del equipo: paso intermedio y reversible antes de
-- eliminarla. Suspendida no puede hacer nada con su cuenta, pero no se borra
-- nada (tareas, proyectos, nómina, llaves). Guía: docs/agent-guides/equipo.md
--
-- El servidor (lib/suspension.ts) bloquea además el login en Supabase Auth.
-- Aquí se cierra la base de datos: una sesión que ya estaba abierta sigue
-- teniendo un token válido hasta por una hora y podría usar la API directa.
--
-- Idempotente. No cambia datos existentes.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS suspended_reason TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS suspended_by UUID REFERENCES profiles(id) ON DELETE SET NULL;

-- ¿Quien hace la petición está suspendido?
CREATE OR REPLACE FUNCTION is_suspended()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND suspended_at IS NOT NULL);
$$;

-- Un admin/subadmin suspendido deja de contar como tal (cubre también las
-- funciones SECURITY DEFINER que solo revisan estos helpers).
CREATE OR REPLACE FUNCTION is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role = 'admin' AND suspended_at IS NULL FROM profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION is_admin_or_subadmin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role IN ('admin', 'subadmin') AND suspended_at IS NULL FROM profiles WHERE id = auth.uid();
$$;

-- Nadie que no sea admin cambia su propia suspensión (mismo trigger de la 115).
CREATE OR REPLACE FUNCTION protect_profile_access_fields()
RETURNS TRIGGER AS $$
BEGIN
  IF auth.uid() IS NULL OR is_admin() THEN
    RETURN NEW;
  END IF;
  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.permissions IS DISTINCT FROM OLD.permissions
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.position_id IS DISTINCT FROM OLD.position_id
     OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at
     OR NEW.suspended_reason IS DISTINCT FROM OLD.suspended_reason
     OR NEW.suspended_by IS DISTINCT FROM OLD.suspended_by
     OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'No puedes cambiar rol, permisos, email, puesto o suspensión de un perfil';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Reparar ciclos (099) corre como SECURITY DEFINER y también deja pasar a los
-- miembros del proyecto, sin mirar las políticas: se revisa aquí.
CREATE OR REPLACE FUNCTION assert_can_repair_cycles(p_project UUID) RETURNS UUID AS $$
DECLARE v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado'; END IF;
  IF is_suspended() THEN RAISE EXCEPTION 'Cuenta suspendida'; END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_uid AND role IN ('admin', 'subadmin'))
     AND NOT EXISTS (SELECT 1 FROM project_members WHERE project_id = p_project AND profile_id = v_uid) THEN
    RAISE EXCEPTION 'Solo miembros del proyecto pueden reparar sus ciclos';
  END IF;
  RETURN v_uid;
END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Política RESTRICTIVA en todas las tablas con RLS: se suma (AND) a las que ya
-- existen, así que no le da acceso a nadie; solo se lo quita al suspendido.
-- El (SELECT …) hace que se evalúe una vez por consulta, no por fila.
--
-- OJO: una tabla nueva no la trae. Al final de una migración que cree tablas:
--   SELECT apply_suspension_guard();
CREATE OR REPLACE FUNCTION apply_suspension_guard()
RETURNS INT LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  t RECORD;
  n INT := 0;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
    WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity
      AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'no_suspendidos')
  LOOP
    EXECUTE format(
      'CREATE POLICY no_suspendidos ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (NOT (SELECT public.is_suspended())) WITH CHECK (NOT (SELECT public.is_suspended()))',
      t.relname);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION apply_suspension_guard() FROM PUBLIC, anon, authenticated;

SELECT apply_suspension_guard();

-- Archivos (Storage): subir, leer por API y borrar.
DROP POLICY IF EXISTS no_suspendidos ON storage.objects;
CREATE POLICY no_suspendidos ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_suspended())) WITH CHECK (NOT (SELECT public.is_suspended()));

NOTIFY pgrst, 'reload schema';
