# Hub de Cotizaciones — Guía para agentes

**Ruta:** `/cotizaciones` (solo rol admin; link "Cotizaciones" en el sidebar)
**Actualizado:** 2026-12-28

## Qué es
Leads que requieren propuesta. Cada lead tiene contexto para cotizar, tipo de
propuesta, precio, estado y los links al PDF/Slides generados.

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
- **Manual:** botón "Nuevo lead".
- **Atajo del iPhone:** sigue llamando a Make directo; cuando Make termina y
  llama a `/api/quotes/make-callback` **sin** `lead_id`, se crea un lead
  "Atajo" con su PDF.
- **WhatsApp:** el piloto de WhatsApp (extensión de Chrome), en un chat de tipo
  prospecto, propone «Mandar a cotizaciones» cuando el prospecto pide precio o
  propuesta; al aprobarlo crea el lead con `source = 'whatsapp'`, estado
  `nuevo`, negocio, necesidad, presupuesto y notas con lo que se dijo, y lo liga
  al chat. Cubre a los prospectos que no vienen de campañas (no están en GHL).
  Ver [piloto-whatsapp.md](./piloto-whatsapp.md).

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

## Interfaz (2026-10-28)
Ancho completo. Arriba 5 números (`quoteKpis`): abiertas, por cotizar,
cotizado este mes, enviadas sin respuesta 7+ días, cierre 30 días. Tablero por
etapa (`STAGES`: Por cotizar = nuevo+lista, Generando = generando+error,
Propuesta lista, Enviada, Cerradas con zonas "Ganada"/"Perdida") — se arrastra
para cambiar de etapa — o vista Lista. El detalle abre en un panel lateral de
560 px (pantalla completa en celular): contacto con tel/WhatsApp/correo,
etapa, bloque de propuesta (tipo, precio, generar, PDF/Slides), contexto en
solo lectura con "Editar", notas (se guardan al salir) e historial.
⚠ "seguimiento" en enviadas de 7+ días; "falta info" sin tipo o precio.

## Estados
nuevo → lista → generando → generada → enviada → ganada / perdida (+ error).
`sent_at` / `closed_at` (migración 120) se fijan al mover de etapa.

## MCP (`lib/mcp/quote-tools.ts`, solo admin)
`cotizaciones` (por etapa + números), `detalle_cotizacion`,
`nueva_cotizacion`, `editar_cotizacion` (contexto, tipo/precio, etapa, links
pdf/slides), `generar_propuesta` (dispara Make; vista previa del contexto).
Para ofertas sin plantilla, Claude arma la presentación en la conversación y
guarda su link con `editar_cotizacion`. Lógica compartida en
`lib/quotes/server.ts`.

## Una ficha por venta y espejo con GHL (fase 3, 2026-12-28)
`sales_deals` es la venta, `sales_events` su historial, y `quote_leads.deal_id`
liga cada cotización (una venta puede tener varias). Todavía no tiene pantalla
propia: se ve con la tool `ventas`. Código: `lib/sales/core.ts` (reglas),
`ghl.ts` (API), `sync.ts` (espejo). Pruebas: `pnpm test:sales`.

- **Apagado hasta la carga inicial.** Nada se copia hasta que un admin corre
  `cargar_ventas` con `terminar: true` (deja un evento con `via = 'carga'`).
- **Dashboard → GHL:** al cambiar etapa o precio de una cotización se actualiza
  la oportunidad en el momento; si GHL falla, lo reintenta la revisión.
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
