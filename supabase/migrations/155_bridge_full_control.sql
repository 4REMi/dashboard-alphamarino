-- WP Bridge: "Control total". Permiso TEMPORAL encima del acceso normal de una
-- persona en un sitio: mientras full_until no venza, su nivel efectivo es
-- 'full' (archivos en producción, plugins y mu-plugins). Al vencer, vuelve
-- sola a su `level`. No es un valor de `level` a propósito: así nunca puede
-- quedar en Autoaprobar ni darse sin fecha de fin.
ALTER TABLE bridge_grants ADD COLUMN IF NOT EXISTS full_until TIMESTAMPTZ;

NOTIFY pgrst, 'reload schema';
