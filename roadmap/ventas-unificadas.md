# Ventas unificadas (dashboard + GHL + extensión + Arturo)

**Estado:** en construcción (fase 3 escrita; falta publicarla y hacer la carga inicial)
**Área:** Cotizaciones / Ventas / Extensión / Agentes
**Agregado:** 2026-12-28

## Contexto

GHL, el hub de cotizaciones y la extensión llevan cada uno sus propias etapas y no
se hablan entre sí: se contradicen en etapa y precio, y nadie sabe a quién
contactar hoy. La meta es **una sola ficha por venta**, que vive en el dashboard,
se refleja en GHL y se ve y alimenta desde la extensión.

## Decisiones del dueño

- La ficha es una sola, sin importar por dónde llegó el lead (campaña,
  recomendación, Instagram, directo).
- Un chat entra al pipeline **al marcarlo como Prospecto**: un clic, sin formulario.
- La ficha se completa con el tiempo. Estar incompleta es normal; solo para cotizar
  hace falta negocio, necesidad, tipo de propuesta y precio.
- **La IA guarda sola datos y próximo paso.** Etapa, precio y cierre (ganada o
  perdida) esperan el visto bueno de una persona. Lo que escribió una persona no se
  sobrescribe.
- Si una **persona** mueve una oportunidad en GHL, el cambio se respeta y se refleja.
- Arturo ayuda pero no es céntrico: su número es desechable.

Supuestos aún por validar con el dueño: el proyecto se crea al pagar el anticipo
(no al decir que sí); el precio de la cotización manda sobre el valor editado en
GHL; Arturo trabaja en un grupo interno y no les escribe a prospectos.

## Quién manda en cada dato

| Dato | Manda | El otro lado |
|---|---|---|
| Contacto y conversaciones | GHL | El dashboard lo muestra |
| Etapa | La ficha (acepta cambios hechos por personas en GHL) | Se refleja en GHL |
| Cotización, precio, envío | Dashboard | Se escribe en GHL |
| Próximo paso y fecha | Dashboard | Se copia a GHL |

## Fases

1. **Base.** Tablas `sales_deals` y `sales_events`, teléfono como llave, reglas de
   datos (`lib/sales/core.ts`). La entrada de GHL deja de pisar lo editado y de
   duplicar.
2. **Limpieza.** Tabla de diferencias aprobada por el dueño → crear las ventas y
   ligar cotizaciones, chats y oportunidades.
3. **GHL en ambos sentidos.** Token de integración privada; el dashboard escribe al
   momento y una revisión cada 10 minutos trae lo que se movió en GHL (sin workflows
   nuevos). Falta copiar el próximo paso a GHL (va con la fase 4).
4. **Pantalla Ventas** (reemplaza Cotizaciones): Hoy, Pipeline y Lista. Una tarjeta
   por venta con próximo paso y quién escribió al último. Precios del catálogo de
   Ofertas y PDF ligado solo desde Make.
5. **Extensión.** Un clic en Prospecto, sin formulario; la venta completa en el panel;
   la IA enriquece la ficha.
6. **Cierre.** Ganada → anticipo → cliente, proyecto y cobro. Perdida con motivo.
7. **Arturo.** Grupo interno de ventas: capturar, consultar y recordar.

## Límites conocidos

- WhatsApp en GHL: pasadas 24 h sin mensaje del contacto solo se puede enviar con
  plantilla aprobada (o desde el teléfono).
- Una cotización nueva de alguien con una venta abierta se suma a esa venta, aunque
  sea para otro negocio; separarlas se hará desde la pantalla Ventas.
- La extensión solo ve WhatsApp Web y ya no recibe el teléfono del chat: hay que
  buscarlo en GHL, que sí recibe las conversaciones del número.
