# Accesos — Guía para agentes

**Ruta:** `/accesos` (resumen también en `/employees/[id]`)
**Para quién:** solo admin (ni subadmin)
**Actualizado:** 2027-01-01

## Qué es y para qué sirve
Un solo lugar para saber qué tiene cada persona del equipo, dentro y fuera del
dashboard, y poder quitárselo completo cuando se va. Suspender (ver
[equipo.md](./equipo.md)) solo corta lo interno; esta sección lleva la cuenta de
lo demás. **Es un registro: no quita nada en las plataformas externas.**

## Conceptos y vocabulario clave
- **Acceso interno**: rol, conexiones de IA (MCP), sitios de WP Bridge y Telegram.
  Se lee en vivo y no se captura.
- **Acceso registrado**: una fila de `team_accesses`, capturada a mano. Tipos:
  - **Usuario propio** (`usuario`): entra con su cuenta. Se quita su usuario.
  - **Contraseña compartida** (`compartida`): hay que **cambiar la contraseña**.
  - **Cuenta a su nombre** (`dueno`): hay que **transferirla antes** de suspender.
  - **Equipo físico** (`equipo`): laptop, teléfono, tarjeta. Se devuelve.
- **Cliente** vacío = de la agencia.
- **Quitado**: `revoked_at` con fecha. Se conserva como historial.

## Cómo hacer las acciones comunes
- **Registrar**: "Agregar acceso". "Guardar y agregar otro" conserva persona,
  tipo, cliente y quién lo puede quitar, para capturar varios seguidos.
- **Ver quién entra a algo**: agrupar "Por plataforma" o "Por cliente", o buscar.
- **Dar de baja a alguien**: filtra a la persona → transfiere lo que esté a su
  nombre → suspéndela en su ficha → quita cada acceso en su plataforma y usa
  "Marcar quitado". Los suspendidos con accesos vigentes salen primero, en rojo.

## Reglas y restricciones
- **Nunca guardar contraseñas**, tampoco en Notas. Van en un gestor de contraseñas.
- "Marcar quitado" se usa DESPUÉS de quitarlo afuera. "Borrar" es solo para
  errores de captura: pierde el historial.
- Si se elimina a la persona, sus accesos se conservan con su nombre
  (`holder_name`), porque allá afuera siguen existiendo.
- No hay herramientas MCP para esta sección.

## Dónde vive esto en el código
- `lib/accesses/core.ts` (tipos y textos), `lib/accesses/queries.ts` (lectura).
- `lib/actions/accesses.ts` — guardar, marcar quitado, borrar.
- `components/accesses/`, `app/(dashboard)/accesos/page.tsx`.
- `supabase/migrations/157_accesos.sql`.
