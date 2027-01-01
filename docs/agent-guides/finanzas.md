# Finanzas — Guía para agentes

**Ruta:** `/finances` (los dominios viven aparte, en `/finances/domains`)
**Para quién:** quien tenga el permiso `view_global_finances`; la nómina solo la ve admin
**Actualizado:** 2027-01-01

## Qué es y para qué sirve
Responde cómo va el mes: cuánto entró, cuánto salió, qué falta cobrar y qué se
paga pronto. Toda la pantalla gira alrededor de **un mes**. La gráfica de 12
meses es también el selector: al hacer clic en un mes, el resumen, los gastos
por categoría y los movimientos cambian a ese mes.

## Conceptos y vocabulario clave
- **Ingreso** (`income`): dinero cobrado. `amount` siempre está en USD; si se cobró
  en pesos, `original_amount` y `exchange_rate` guardan el monto y tipo de cambio reales.
- **Gasto único** (`recurring_expenses` con `frequency = 'One-time'`): cuenta solo en
  el mes de `expense_date`. Los pagos de nómina se guardan así.
- **Gasto fijo** (`recurring_expenses`, las demás frecuencias): cuenta cada mes a su
  **equivalente mensual** (un anual de $108 cuenta $9), desde su inicio hasta su baja.
- **Gasto de proyecto** (`project_expenses`): se captura en el proyecto; aquí solo se ve.
- **Cuota:** `monthly_fee` de un proyecto activo. Está **por cobrar** mientras el
  proyecto no tenga ningún ingreso con fecha de este mes.
- **Margen hasta hoy:** en el mes en curso, ingresos ya cobrados menos gastos. Los
  fijos se restan completos desde el día 1. «Margen si cobras todo» suma las cuotas
  por cobrar y no resta la nómina pendiente (la pantalla lo avisa).

## Cómo hacer las acciones comunes
1. **Cobrar una cuota:** «Ya lo cobré» en Cuotas. Registra el ingreso con fecha de
   hoy; si la cuota es en pesos, con el tipo de cambio del día. Si cobraste otro
   monto u otro día, usa «Ingreso» y elige el proyecto: la cuota también se quita.
2. **Registrar un gasto:** botón «Gasto» (abre en Único, con fecha de hoy). Para una
   suscripción: pestaña Fijos → «Agregar gasto fijo».
3. **Dejar de pagar un fijo:** editarlo y quitar «Activo». **No eliminarlo:** eliminar
   también lo borra de los meses anteriores.
4. **Buscar algo viejo:** «Ver todos los meses» en Movimientos, y el buscador.

## Reglas y restricciones
- El mes en curso no muestra % contra el anterior: compararía un mes a medias con uno completo.
- El mes se calcula con hora de México (`todayMx`), no UTC.
- Al ver en **MXN**, lo cobrado en pesos usa su monto original; lo demás se convierte
  con el tipo de cambio de **hoy**, también en meses pasados. Es una referencia, no contabilidad.
- `next_payment_date` nadie la avanza en la base: la pantalla calcula la siguiente
  fecha según la frecuencia (`nextOccurrence`). No indica si ya se pagó.
- Las fechas son `AAAA-MM-DD` sin hora. No pasarlas por `new Date()` para mostrarlas:
  en México salen un día antes. Usar `dayShort` / `dayFull`.
- No sumar MRR e ingresos históricos en una proyección: las cuotas ya están en los ingresos.

## Quién puede ver/hacer qué
- **Admin:** todo.
- **Con `view_global_finances` sin ser admin:** ve ingresos y gastos de proyecto. La
  base (RLS) no le muestra los gastos generales ni le permite crear, editar o borrar.

## Dónde vive esto en el código
- `app/(dashboard)/finances/page.tsx` — carga los datos.
- `components/finances/finance-hub.tsx` — pantalla; `month-panel.tsx` (resumen y
  gráfica), `movements.tsx` (pestañas), `income-form.tsx` y `expense-form.tsx`.
- `lib/finance/month.ts` — cálculos por mes (puro); `lib/utils/recurring-in-month.ts`.
- `lib/actions/finances.ts` — acciones; `lib/mcp/finance-tools.ts` — las mismas por MCP.
