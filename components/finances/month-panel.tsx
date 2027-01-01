"use client"

import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { compact, money, monthName, monthShort, monthTitle } from "@/components/finances/shared"

// Panel principal: a la izquierda cómo va el mes elegido; a la derecha los 12
// meses. Cada mes de la gráfica es un botón que cambia el mes de la pantalla.

export interface MonthPoint {
  key: string
  income: number
  expenses: number
  estimated: number // parte de los gastos del mes en curso que son fijos del mes completo
  pending: number // cuotas por cobrar (solo mes en curso)
}

function Delta({ now, before, upIsGood, month }: { now: number; before: number; upIsGood: boolean; month: string }) {
  if (before <= 0) return null
  const pct = Math.round(((now - before) / before) * 100)
  if (pct === 0) return <span className="text-xs text-muted-foreground">igual que en {month}</span>
  return (
    <span className={cn("text-xs", pct > 0 === upIsGood ? "text-success-subtle-foreground" : "text-destructive")}>
      {Math.abs(pct)}% {pct > 0 ? "más" : "menos"} que en {month}
    </span>
  )
}

function Line({ swatch, label, value, note }: { swatch?: string; label: string; value: string; note?: React.ReactNode }) {
  return (
    <div className="py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          {swatch && <span className={cn("h-2.5 w-2.5 rounded-[3px]", swatch)} />}
          {label}
        </span>
        <span className="font-semibold tabular-nums">{value}</span>
      </div>
      {note && <div className="text-right">{note}</div>}
    </div>
  )
}

const PENDING = "border border-dashed border-[var(--series-1)]"
const ESTIMATED = "bg-[var(--series-2)]/45"

function axis(max: number) {
  const raw = (max || 1000) / 3
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw)!
  const n = Math.ceil((max || 1000) / step)
  return { top: step * n, ticks: Array.from({ length: n + 1 }, (_, i) => step * i) }
}

export function MonthPanel({ points, selected, current, payrollDue, onSelect }: { points: MonthPoint[]; selected: string; current: string; payrollDue: boolean; onSelect: (key: string) => void }) {
  const index = points.findIndex((p) => p.key === selected)
  const p = points[index]
  const before = points[index - 1]
  const running = selected === current
  const margin = p.income - p.expenses
  const sum = (f: (x: MonthPoint) => number) => points.reduce((s, x) => s + f(x), 0)
  const yearIn = sum((x) => x.income), yearOut = sum((x) => x.expenses)
  const { top, ticks } = axis(Math.max(...points.map((x) => Math.max(x.income + x.pending, x.expenses))))
  const h = (v: number) => `${(v / top) * 100}%`
  const empty = p.income === 0 && p.expenses === 0

  return (
    <section className="grid rounded-xl border bg-card lg:min-h-[27rem] lg:grid-cols-[19rem_1fr]">
      <div className="border-b p-5 lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold" aria-live="polite">{monthTitle(selected)}</h2>
          <div className="-mr-2 flex">
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Mes anterior" disabled={index === 0} onClick={() => onSelect(points[index - 1].key)}><ChevronLeft /></Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Mes siguiente" disabled={running} onClick={() => onSelect(points[index + 1].key)}><ChevronRight /></Button>
          </div>
        </div>

        <p className="mt-5 text-sm text-muted-foreground">{running ? "Margen hasta hoy" : "Margen neto"}</p>
        <p className={cn("text-5xl font-semibold tracking-tight", margin < 0 && "text-destructive")}>{money(margin)}</p>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {empty ? "Sin movimientos registrados"
            : p.income > 0 ? (margin >= 0 ? `Te quedó ${Math.round((margin / p.income) * 100)}% de lo que entró` : "Salió más de lo que entró")
            : running ? "Aún no entra ningún pago este mes" : "No entró ningún pago"}
        </p>

        <div className="mt-4 divide-y border-t">
          <Line swatch="bg-[var(--series-1)]" label="Ingresos" value={money(p.income)}
            note={!running && before && <Delta now={p.income} before={before.income} upIsGood month={monthName(before.key)} />} />
          <Line swatch="bg-[var(--series-2)]" label="Gastos" value={money(p.expenses)}
            note={running
              ? p.estimated > 0 && <span className="text-xs text-muted-foreground">{money(p.estimated)} son fijos del mes completo</span>
              : before && <Delta now={p.expenses} before={before.expenses} upIsGood={false} month={monthName(before.key)} />} />
          {running && p.pending > 0 && <>
            <Line swatch={PENDING} label="Por cobrar" value={money(p.pending)} />
            <Line label="Margen si cobras todo" value={money(margin + p.pending)}
              note={payrollDue && <span className="text-xs text-muted-foreground">falta restar la nómina por pagar</span>} />
          </>}
        </div>
      </div>

      <div className="flex min-w-0 flex-col p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h2 className="!font-sans text-sm font-semibold">Últimos 12 meses</h2>
          <p className="text-sm text-muted-foreground">
            Entró <b className="font-semibold text-foreground">{money(yearIn)}</b>, salió <b className="font-semibold text-foreground">{money(yearOut)}</b>, quedó{" "}
            <b className={cn("font-semibold", yearIn < yearOut ? "text-destructive" : "text-foreground")}>{money(yearIn - yearOut)}</b>
          </p>
        </div>

        <div className="relative mt-6 h-56 lg:h-auto lg:min-h-56 lg:flex-1">
          <div className="absolute inset-x-0 bottom-10 top-0" aria-hidden>
            {ticks.map((t) => (
              <div key={t} className="absolute inset-x-0 flex items-center" style={{ bottom: h(t), transform: "translateY(50%)" }}>
                <span className="w-10 flex-shrink-0 text-[11px] tabular-nums text-muted-foreground">{compact(t)}</span>
                <span className="h-px flex-1 bg-border" />
              </div>
            ))}
          </div>

          <div className="absolute inset-y-0 left-10 right-0 flex">
            {points.map((x, i) => {
              const m = x.income - x.expenses
              const on = x.key === selected
              const none = x.income === 0 && x.expenses === 0
              return (
                <button
                  key={x.key} type="button" aria-pressed={on} onClick={() => onSelect(x.key)}
                  aria-label={`${monthTitle(x.key)}: ingresos ${money(x.income)}, gastos ${money(x.expenses)}, margen ${money(m)}${x.pending ? `, por cobrar ${money(x.pending)}` : ""}`}
                  className={cn("group relative flex min-w-0 flex-1 flex-col rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring", on ? "bg-primary/10" : "hover:bg-muted/60")}
                >
                  <span className="flex min-h-0 flex-1 items-end justify-center gap-0.5 px-[12%]">
                    <span className="flex h-full w-full max-w-5 flex-col justify-end">
                      {x.pending > 0 && <span className={cn("block rounded-t", PENDING, x.income > 0 && "mb-0.5")} style={{ height: h(x.pending) }} />}
                      <span className={cn("block bg-[var(--series-1)]", !x.pending && "rounded-t")} style={{ height: h(x.income) }} />
                    </span>
                    <span className="flex h-full w-full max-w-5 flex-col justify-end">
                      <span className="block rounded-t bg-[var(--series-2)]" style={{ height: h(x.expenses - x.estimated) }} />
                      {x.estimated > 0 && <span className={cn("block", ESTIMATED, x.expenses - x.estimated < 0.5 && "rounded-t")} style={{ height: h(x.estimated) }} />}
                    </span>
                  </span>
                  <span className="flex h-10 flex-col items-center justify-center leading-tight">
                    <span className={cn("text-[10px] sm:text-[11px]", on ? "font-semibold" : "text-muted-foreground")}>{monthShort(x.key)}</span>
                    <span className={cn("hidden text-[11px] tabular-nums sm:block", m < 0 ? "text-destructive" : "text-muted-foreground")}>{none ? "–" : compact(m)}</span>
                  </span>
                  <span className={cn(
                    "pointer-events-none absolute top-0 z-10 hidden w-44 space-y-1 rounded-lg border bg-popover p-3 text-left text-xs shadow-lg group-hover:block group-focus-visible:block",
                    i < 6 ? "left-full ml-1" : "right-full mr-1",
                  )}>
                    <span className="block font-semibold">{monthTitle(x.key)}</span>
                    {([["Ingresos", x.income], ["Gastos", x.expenses], ["Margen", m], ...(x.pending ? [["Por cobrar", x.pending]] : [])] as [string, number][]).map(([l, v]) => (
                      <span key={l} className="flex justify-between gap-3"><span className="text-muted-foreground">{l}</span><span className="font-medium tabular-nums">{money(v)}</span></span>
                    ))}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 pl-10 text-xs text-muted-foreground">
          {[["bg-[var(--series-1)]", "Ingresos"], ["bg-[var(--series-2)]", "Gastos"],
            ...(points.some((x) => x.estimated) ? [[ESTIMATED, "Fijos del mes en curso"]] : []),
            ...(points.some((x) => x.pending) ? [[PENDING, "Por cobrar"]] : [])].map(([c, l]) => (
            <li key={l} className="flex items-center gap-1.5"><span className={cn("h-2.5 w-2.5 rounded-[3px]", c)} />{l}</li>
          ))}
          <li className="hidden sm:block">Debajo de cada mes, su margen</li>
        </ul>
      </div>
    </section>
  )
}
