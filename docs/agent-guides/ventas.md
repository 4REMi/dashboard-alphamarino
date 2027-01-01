# Ventas — Guía para agentes

**Ruta:** `/ventas` (solo rol admin; `?venta=<id>` abre una). `/cotizaciones` redirige aquí
**Para quién:** admin
**Actualizado:** 2027-01-01

## Qué es
Una ficha por venta, sin importar por dónde llegó la persona, con su próximo
paso, sus cotizaciones y su cierre. Se refleja en GHL y se ve desde la extensión
de WhatsApp. Reemplaza al hub de Cotizaciones.

## Conceptos
- **Venta** (`sales_deals`): puede estar incompleta. Solo para cotizar hacen falta
  negocio, necesidad, tipo de propuesta y precio.
- **Cotización** (`quote_leads.deal_id`): una venta puede tener varias. Con más de
  una abierta, el precio se cambia en la cotización, no en la venta.
- **Etapas** (iguales a GHL): nuevo, contactado, respondió, por cotizar, enviada,
  considerando, diferida, perdida, ganada.
- **Historial** (`sales_events`): quién cambió qué y desde dónde.

## Pantalla
- **Hoy:** contestar, toca hoy, ganadas sin anticipo, primer contacto, por cotizar
  y dar seguimiento (`todayBucket`). Una fecha a futuro saca la venta de Hoy, salvo
  que la persona escriba después.
- **Pipeline:** arrastrar cambia la etapa. A Ganada o Perdida abre su cierre.
- **Lista:** todas, con buscador.
- **Panel de la venta:** próximo paso, datos, cotizaciones, chats, pagos e historial.

## Quién puede cambiar qué
- **La IA guarda sola datos y próximo paso**, y se puede deshacer. No pisa lo que
  escribió una persona: avisa qué no cambió.
- **Etapa, precio y cierre** esperan a una persona. Desde la extensión, precio y
  cierre solo los aprueba un admin.

## Cierre (`lib/sales/close.ts`)
1. **Ganada:** se elige la cotización y el monto final.
2. **Anticipo:** al registrarlo se reconoce o crea el cliente, se crea o liga el
   proyecto, se registra el ingreso y los chats de prospecto de esa venta pasan a
   cliente con su proyecto. La venta está en pesos; proyecto e ingreso, en dólares.
3. **Perdida:** pide motivo y limpia el próximo paso.

## Chats de WhatsApp (`lib/inbox/prospect.ts`)
Marcar un chat como Prospecto lo liga a su venta: la sugerida, la de su cotización,
la de su teléfono o, si no hay teléfono, la única que coincide claramente por
nombre. Si no hay, abre una. WhatsApp ya no muestra el teléfono de un contacto
guardado: se escribe una vez en el panel y, si ya era de otra venta, el chat se
pasa a esa. Ver [piloto-whatsapp.md](./piloto-whatsapp.md).

## Una persona, una venta
- **Chat sin teléfono:** se toma del contacto de GHL con el mismo nombre y apellido,
  solo si hay uno (`contactByName`).
- **Ficha que solo tiene nombre:** si llega una cotización, una venta nueva o una
  oportunidad de GHL con ese nombre completo, se liga a ella y le llena lo vacío
  (`namedOnlySale`). Si ya tiene teléfono, correo o contacto, no se liga por nombre.
- **Posibles repetidas:** Ventas las avisa arriba y en el panel (`mayBeSame`). Solo
  sugiere; decide una persona. No sugiere las del mismo teléfono o contacto: se
  separaron a propósito.
- **Unir** (`mergeDeals`, solo admin, sin deshacer): en el panel de una venta
  abierta. Queda la que tiene cotización; si no, la de GHL; si no, la más antigua.
  Pasa cotizaciones, chats, historial y datos vacíos; lo que no coincide queda en
  las notas. Si las dos tenían oportunidad en GHL, la que sobra queda
  «abandonada». Los contactos de GHL no se unen solos: se hace en GHL.

## Arturo en el grupo interno
Agente con rol `ventas` (`lib/mcp/agent-sales-tools.ts`): `ventas_hoy`,
`buscar_venta`, `guardar_venta`. Captura, consulta y recuerda. No ve montos, no
cambia etapa ni precio y nunca escribe a prospectos. Solo funciona si todos sus
grupos son de tipo «equipo». Los pendientes de Hoy salen también en el resumen de
la mañana. Ver [agentes-autonomos.md](./agentes-autonomos.md).

## Cómo entran los leads (tabla `quote_leads`, migración 119)
- **GHL:** un workflow de GHL ("la oportunidad entra a *Proposal Pending*" del
  pipeline *aM Lead Pipeline*) hace POST a `/api/quotes/ghl?secret=…`.
  `mapGhlPayload` (`lib/quotes/core.ts`) busca por nombre flexible: contacto,
  negocio, Giro, "¿Qué tipo de sitio web buscas?", problema, redes, inversión,
  tamaño, Oferta, **AI Qualification Summary**, respuestas del formulario. No
  duplica: si ya existe esa `opportunity_id`, o un lead abierto sin oportunidad
  ligada de la misma persona (contacto de GHL, teléfono o, si falta alguno de los
  teléfonos, correo; nunca por nombre), se actualiza ese. Al actualizar solo se
  llenan los campos vacíos: lo editado en el dashboard no se pisa y un campo que
  llega vacío no borra nada (`ghlResendPatch`). Solo los ids de GHL, el tipo de
  sitio y las respuestas del formulario se refrescan siempre.
- **Manual:** botón "Nueva venta" y, dentro de una venta, agregar cotización.
- **Atajo del iPhone:** sigue llamando a Make directo; cuando Make termina y
  llama a `/api/quotes/make-callback` **sin** `lead_id`, se crea un lead
  "Atajo" con su PDF.
- **WhatsApp:** en un chat de prospecto el piloto propone «Pasar a por cotizar» cuando piden
  precio o propuesta; al aprobarlo, la venta gana una cotización por hacer con lo
  que se dijo, o se agrega a la que ya estaba pendiente.

## Generar propuesta
`generateQuoteProposal` hace POST al webhook de Make "Cotizador — Intake"
(`MAKE_QUOTE_WEBHOOK_URL`, header `x-make-apikey` = `MAKE_QUOTE_WEBHOOK_APIKEY`)
con `texto` (contexto armado + tipo + precio a usar exactamente), una imagen
vacía (el escenario siempre manda una a OpenAI) y `lead_id`. Estado →
"generando". Make debe llamar al terminar a
`/api/quotes/make-callback?secret=…` con `{lead_id, business_name,
development_type, price, pdf_url, slides_url}` (o `error`) → estado
"generada" con links. También se pueden pegar los links a mano.

Plantillas con Slides hoy: **Web · Informativo** ($27,000 default) y **Web ·
eCommerce** ($37,000). Otras ofertas = "otra:<nombre>", sin plantilla: se
cotizan a mano hasta que exista su plantilla.

## Estados de una cotización
nuevo → lista → generando → generada → enviada → ganada / perdida (+ error).
`sent_at` / `closed_at` (migración 120) se fijan al mover de etapa.

## MCP (`lib/mcp/quote-tools.ts`, solo admin)
`cotizaciones` (por etapa + números), `detalle_cotizacion`,
`nueva_cotizacion`, `editar_cotizacion` (contexto, tipo/precio, etapa, links
pdf/slides), `generar_propuesta` (dispara Make; vista previa del contexto).
Para ofertas sin plantilla, Claude arma la presentación en la conversación y
guarda su link con `editar_cotizacion`. Lógica compartida en
`lib/quotes/server.ts`.

## Espejo con GHL
Código: `lib/sales/core.ts` (reglas), `deals.ts` (leer y cambiar), `close.ts`
(cierre), `today.ts` (Hoy en texto), `ghl.ts` (API), `sync.ts` (espejo),
`components/sales/`. Pruebas: `pnpm test:sales`. Tool para admin: `ventas`.

- **Apagado hasta la carga inicial.** Nada se copia hasta que un admin corre
  `cargar_ventas` con `terminar: true` (deja un evento con `via = 'carga'`).
- **Dashboard → GHL:** al cambiar etapa o precio se actualiza la oportunidad en el
  momento, y el próximo paso se copia como nota del contacto; si GHL falla, lo reintenta la revisión.
- **GHL → dashboard:** el cron `/api/cron/sync-sales` revisa cada 10 minutos. Si
  la etapa no coincide, gana quien la movió al último.
- **Precio:** manda el dashboard. Si en GHL dice otro, se corrige y se avisa.
- **Avisos por Telegram a admin** (`sales_alert`): ganada en GHL (confirmar
  cotización y monto), perdida (falta motivo), enviada sin cotización o con varias.
- **Contactos:** se buscan como +521… y +52… (GHL solo encuentra el formato
  exacto) y por correo; un contacto existente nunca se modifica. Sin teléfono ni
  correo, la venta se queda solo en el dashboard.
- Una cotización nueva se liga a la venta abierta de esa persona; si no hay, crea
  la venta. Las oportunidades perdidas o abandonadas de GHL no se importan.
- El espejo no manda mensajes.

## Variables de entorno
`QUOTES_WEBHOOK_SECRET`, `MAKE_QUOTE_WEBHOOK_URL`, `MAKE_QUOTE_WEBHOOK_APIKEY`,
`GHL_PRIVATE_TOKEN` (integración privada "Dashboard Ventas" en GHL: contactos y
oportunidades leer/escribir, conversaciones solo leer), `CRON_SECRET`.

**Sin esperar a Make (2026-10-29):** al generar, en cuanto Make acepta la
solicitud el lead pasa directo a "Propuesta lista" (`generada`, con
`proposal_generated_at`). El PDF llega por correo y su link se pega a mano
(o lo completa el callback de Make si algún día se agrega). Ya no se queda en
"Generando".

**PDF solo:** si Make manda `pdf_url` a `/api/quotes/make-callback`, el link se
guarda sin pegarlo a mano.
