# Equipo: suspender, reactivar y eliminar — Guía para agentes

**Ruta:** `/employees` y `/employees/[id]`
**Para quién:** solo admin (por UI y por MCP)
**Actualizado:** 2027-01-01

## Qué es y para qué sirve
Suspender es el paso intermedio antes de dar de baja a alguien: pierde todo el
acceso al momento, no se borra nada y se puede revertir. Eliminar es definitivo
y solo se permite sobre alguien ya suspendido.

## Conceptos y vocabulario clave
- **Suspendido**: `profiles.suspended_at` con fecha (más `suspended_reason` y
  `suspended_by`, migración 152). Es la fuente de verdad.
- **Reactivar**: quita la suspensión. Rol, permisos, API keys y accesos del
  Bridge vuelven a servir como estaban. Una conexión OAuth cuyo refresh token
  venció mientras tanto se tiene que volver a conectar.
- **Eliminar**: borra la cuenta y, en cascada, su nómina, reportes de bono y
  membresías en proyectos. Sus tareas quedan sin responsable.

## Cómo hacer las acciones comunes
- **Suspender (UI)**: ficha de la persona → "Suspender" → motivo opcional.
- **Suspender (MCP)**: `suspender_empleado` (nombre o correo, motivo). Sin
  `confirmar: true` solo muestra a quién, sus tareas abiertas y si tiene salario
  activo. `reactivar_empleado` funciona igual.
- **Después de suspender**: la ficha muestra las tareas abiertas por reasignar y
  avisa si el salario sigue activo en Nómina.
- **Eliminar**: solo en la UI, y solo si ya está suspendida. No hay herramienta MCP.

## Qué se bloquea y dónde
| Acceso | Cómo |
|---|---|
| Entrar / renovar sesión | ban en Supabase Auth |
| Sesión ya abierta | `app_metadata.suspended`: `proxy.ts` manda a `/login` y `createClient().auth.getUser()` responde sin usuario |
| Base de datos y Storage por API directa | política restrictiva `no_suspendidos`; `is_admin()` da falso |
| MCP y extensión de Chrome | `verifyMcpToken` rechaza (401) |
| Telegram | sin avisos, no puede vincularse y el bot ignora lo que escriba |
| Resumen de Arturo por WhatsApp | se excluye de los destinatarios |
| WP Bridge | sale de la lista de accesos (los sitios la guardan hasta 5 min) |
| Asignación automática por puesto | se omite al crear tareas de plantilla |

## Reglas y restricciones
- Nadie puede suspenderse a sí mismo; como quien suspende es un admin activo,
  siempre queda al menos uno.
- **La suspensión no pausa el salario** ni reasigna tareas: se hace a mano.
- **No cubre lo que vive fuera del dashboard**: grupos de WhatsApp, Google Drive,
  Business Manager de Meta, usuarios de WordPress. Ahí se quita a mano; la lista
  por persona vive en **Accesos** (`/accesos`, ver [accesos.md](./accesos.md)) y
  la ficha de la persona muestra lo que le queda.
- **Antes de suspender**, transfiere las cuentas que estén a su nombre.
- **Eliminar** no borra sus accesos registrados: quedan en `/accesos` con su
  nombre y la marca "Ya no está en el equipo".
- **Tablas nuevas**: la política restrictiva no se crea sola. Termina la migración
  con `SELECT apply_suspension_guard();`.
- Una ruta o herramienta nueva que no use `createClient()` ni `verifyMcpToken`
  debe llamar a `isProfileSuspended`.

## Dónde vive esto en el código
- `lib/suspension.ts` — toda la lógica (sin `"use server"`).
- `lib/actions/employees.ts` — `suspendEmployee`, `reactivateEmployee`, `deleteEmployee`.
- `lib/mcp/team-tools.ts` — herramientas MCP.
- `components/employees/employee-edit-actions.tsx`, `suspension-notice.tsx`.
- `supabase/migrations/152_suspender_empleados.sql`.
