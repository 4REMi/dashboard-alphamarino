# WP Bridge — Guía para agentes

**Ruta:** /bridge (y `/api/bridge/*` para el plugin)
**Para quién:** solo admin (role = 'admin'; subadmin NO)
**Actualizado:** 2026-12-23

## Qué es y para qué sirve
El plugin de WordPress "Alpha Marino Bridge" (repo privado `4REMi/alphamarino-wp-bridge`)
le da a la IA de un empleado (Claude Code, Codex, etc.) herramientas que la API
normal de WordPress no tiene: editar Elementor, ajustes, campos, archivos del
tema hijo y limpiar caché, con bitácora y respaldos.

Desde la 2.0 el plugin llega **cerrado** a cada sitio y se controla desde aquí:
se registra solo al activarse, el admin abre la compuerta por persona (nivel y
vencimiento), cada cambio y cada rechazo llega a la bitácora central, y el admin
la cierra al terminar. Nadie edita `wp-config.php`.

## Conceptos y vocabulario clave
- **Sitio**: una instalación del plugin (`bridge_sites`). Cada activación nueva
  crea un sitio nuevo con su propia llave; si reinstalan, aparece otro registro.
- **Compuerta**: el conjunto de accesos vigentes de un sitio. *Pendiente* = nadie
  la ha abierto nunca; *Abierta* = hay al menos un acceso vigente; *Cerrada* =
  activo pero sin accesos; *Bloqueado* = no da acceso a nadie aunque haya accesos.
- **Acceso** (`bridge_grants`): persona + sitio + nivel + vencimiento. Uno vigente
  por persona y sitio; abrir otra vez reemplaza el anterior.
- **Correo de WordPress** (`bridge_grants.wp_email`, opcional): el correo del
  usuario de WP con el que esa persona entra, si no es el de su perfil. Sirve para
  usar un usuario que ya existe en el sitio (p. ej. el admin que dio el cliente)
  sin crear otro. El plugin valida contra ese correo; la bitácora lo atribuye a la
  persona del acceso.
- **Nivel**: `read` (solo lectura) · `write` (Elementor, ajustes, campos, caché) ·
  `files` (lo anterior + archivos del tema hijo).
- **Autoaprobar** (`bridge_employee_settings`): por empleado. Si ESA persona
  instala el plugin (su usuario de WP con su correo del equipo), se le crea un
  acceso automático (`auto = true`) con su nivel y días. Solo para quien instaló.
- **Producción**: el plugin solo deja entrar en hosts de staging. `allow_production`
  es la excepción para sitios propios (p. ej. alphamarino.com), nunca de clientes.
- **Orden firmada** (plugin 2.1+): la forma de entrar SIN contraseña de aplicación.
  La IA usa `bridge_leer` / `bridge_escribir` del MCP; el Dashboard revisa a la
  persona, su acceso y su nivel, y manda la llamada firmada al sitio. Cada orden
  vale para un sitio, una ruta y un contenido exactos, máx. 5 min y una sola vez.
- **Versión** (`bridge_releases`): zip firmado; los sitios se actualizan solos.

## Cómo hacer las acciones comunes
- **Abrir la compuerta**: /bridge → Sitios → el sitio → "Abrir compuerta a
  alguien" → elegir personas (primero las del proyecto vinculado, luego el resto,
  o "Todo el equipo") → nivel → días → Abrir. Tarda máximo 5 min en llegar al sitio.
- **Entrar con un usuario de WP que ya existe**: al abrir, elegir a UNA persona y
  poner en "Correo del usuario de WordPress" el correo de ese usuario (el de su
  contraseña de aplicación). Vacío = su correo del Dashboard.
- **Trabajar en un sitio sin contraseña** (plugin 2.1+): instalar el plugin, abrir la
  compuerta y pedírselo a la IA con el conector del Dashboard. `bridge_leer` para
  leer, `bridge_escribir` para cambiar. No hay que crear ni guardar nada más.
- **Cerrar**: "Quitar" por persona, o "Cerrar compuerta" para todos.
- **Vincular a proyecto**: el selector del sitio. Sirve para ordenar a quién se ofrece primero.
- **Autoaprobar**: pestaña Autoaprobar → palomear persona, nivel, días → Guardar.
- **Publicar versión**: `./build.sh` en el repo del plugin genera el zip (con la
  URL del Dashboard y la llave pública grabadas) → pestaña Versiones → versión +
  zip → Publicar. Debe ser mayor a la última y el zip debe decir `Version: X`.
- **Retirar versión**: deja de ofrecerse; los sitios ya actualizados no cambian.

## Reglas y restricciones
- Una persona **suspendida** en Equipo no aparece en los accesos de ningún sitio, aunque su acceso siga vigente (ver [equipo.md](./equipo.md)).
- Dos entradas: orden firmada (2.1+, recomendada) o contraseña de aplicación (todas
  las versiones). Los sitios en 2.0 solo aceptan la segunda: `bridge_leer` y
  `bridge_escribir` avisan que falta actualizar.
- Con orden firmada, cerrar la compuerta corta el acceso al instante. Con
  contraseña de aplicación tarda máximo 5 min.
- Con orden firmada, WordPress ejecuta el cambio como el administrador del "correo de
  WordPress", el del correo de la persona, el de quien instaló, o el primer admin, en
  ese orden. La bitácora siempre guarda a la persona real.
- Con contraseña: el empleado usa la de un usuario admin de WordPress
  cuyo correo coincida con el de su perfil del Dashboard, o con el "correo de
  WordPress" de su acceso. El plugin identifica por correo; si no coincide, lo
  rechaza (y aparece en la bitácora).
- Correo de WordPress: solo con una persona a la vez; no puede ser el correo de
  otra persona del equipo ni estar asignado a otra persona vigente en el mismo
  sitio. Si dos accesos dan el mismo correo, el plugin recibe uno con el nivel más alto.
- Los admins de WP del cliente nunca aparecen como opción: solo `profiles` del equipo.
- Si el Dashboard no responde, el plugin cierra (no hay "modo abierto").
- Sin `BRIDGE_SIGNING_SEED` (Vercel) nada funciona: el plugin no acepta accesos sin
  firma. Cambiar esa variable obliga a reconstruir y reinstalar el plugin a mano
  en todos los sitios (la llave pública va grabada en el zip).
- El registro (`/api/bridge/register`) es público por diseño; tiene topes (30 por
  hora en total, 5 por URL al día). El correo de quien instaló lo reporta el
  propio sitio: autoaprobar en el peor caso le da a ese empleado acceso a un
  sitio ajeno, nunca le da a alguien ajeno acceso a un sitio nuestro.
- La IA (MCP) puede leer el estado y la bitácora, y trabajar en los sitios donde SU
  persona tiene acceso, pero no abrir ni cerrar la compuerta: eso es solo desde la
  página, a propósito.
- Bitácora central: solo cambios, rechazos y activar/desactivar/actualizar. Las
  lecturas quedan en la bitácora local del sitio. Detalle 12 meses; después el
  cron diario lo resume por sitio/persona/día (`bridge_daily_summary`) y lo borra.
- Avisos (Telegram, a role = 'admin'): sitio nuevo, rechazos (máx. uno cada 30 min
  por sitio) y plugin desactivado.

## Quién puede ver/hacer qué
Solo role = 'admin'. Las tablas tienen RLS sin políticas (solo cliente de servicio);
la página, las server actions (`requireRole(["admin"])`) y las herramientas MCP
verifican el rol. Los empleados solo ven el efecto: su IA entra o no entra.
`bridge_leer` y `bridge_escribir` sirven a admin, subadmin y employee, solo en sitios
con un acceso vigente a su nombre.

## Dónde vive esto en el código
- `supabase/migrations/138_wp_bridge.sql` — tablas y bucket privado `bridge-releases`.
- `supabase/migrations/142_bridge_grant_wp_email.sql` — columna `wp_email` de los accesos.
- `lib/bridge/crypto.ts` — Ed25519 (firma del Dashboard) y HMAC (firma del sitio).
- `lib/bridge/core.ts` — registro, autenticación del sitio, accesos firmados,
  bitácora, versiones y mantenimiento (sin "use server").
- `app/api/bridge/{register,access,events,update,public-key}/route.ts` — lo que llama el plugin.
- `lib/actions/bridge.ts` — server actions de /bridge.
- `app/(dashboard)/bridge/page.tsx`, `components/bridge/bridge-console.tsx` — la página.
- `lib/mcp/bridge-tools.ts` — `bridge_estado`, `bridge_bitacora` (solo admin),
  `bridge_leer`, `bridge_escribir` (con acceso vigente).
- `lib/bridge/orders.ts` — órdenes firmadas: permiso, firma y envío al sitio.
- `app/api/cron/check-cycles/route.ts` — llama `runBridgeMaintenance`.
- Protocolo: el sitio firma cada llamada con `X-AMD-Site`, `X-AMD-Ts`, `X-AMD-Nonce`,
  `X-AMD-Sig` = HMAC-SHA256(secreto, `ts\nnonce\nMÉTODO\nruta\nsha256(cuerpo)`), ±300 s.
  El Dashboard responde accesos y versiones firmados con Ed25519.
- Órdenes: `X-AMD-Order` = base64(JSON) y `X-AMD-Order-Sig` = Ed25519 de
  `amd-bridge-order:` + JSON (sitio, método, ruta, parámetros, sha256 del cuerpo,
  persona, nivel, hora, nonce). Las lecturas van como POST con
  `X-HTTP-Method-Override: GET` para que ningún caché las guarde.
