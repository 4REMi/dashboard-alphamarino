"use client"

import { useState } from "react"
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { BarChart3, Table2 } from "lucide-react"
import { cn } from "@/lib/utils"

// Gasto por día, apilado por proveedor. Colores por proveedor en orden fijo
// (--series-N en globals.css): el color sigue al proveedor, no a su rango.

export type ChartPoint = { day: string } & Record<string, number | string>

const fmtDay = (d: string, long = false) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("es-MX", long ? { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" } : { day: "numeric", month: "short", timeZone: "UTC" })

function usd(v: number) {
  if (v === 0) return "$0"
  const a = Math.abs(v)
  if (a >= 1000) return `$${(v / 1000).toFixed(1)}K`
  if (a >= 10) return `$${v.toFixed(0)}`
  if (a >= 1) return `$${v.toFixed(2)}`
  return `$${v.toFixed(a >= 0.01 ? 3 : 4)}`
}

type TipProps = { active?: boolean; label?: string; payload?: { dataKey: string; value: number; color: string }[] }

function Tip({ active, label, payload, labels }: TipProps & { labels: Record<string, string> }) {
  if (!active || !payload?.length || !label) return null
  const items = payload.filter((p) => Number(p.value) > 0).reverse()
  const total = payload.reduce((n, p) => n + Number(p.value || 0), 0)
  return (
    <div className="min-w-44 rounded-xl border border-border bg-popover px-3 py-2.5 text-xs shadow-lg">
      <p className="mb-1.5 font-medium capitalize text-foreground">{fmtDay(label, true)}</p>
      {items.length === 0 ? <p className="text-muted-foreground">Sin gasto</p> : items.map((p) => (
        <div key={p.dataKey} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-1.5 text-muted-foreground"><span className="size-2 rounded-sm" style={{ background: p.color }} />{labels[p.dataKey] ?? p.dataKey}</span>
          <span className="tabular-nums text-foreground">{usd(Number(p.value))}</span>
        </div>
      ))}
      {items.length > 1 && (
        <div className="mt-1.5 flex justify-between border-t border-border pt-1.5 font-medium text-foreground">
          <span>Total</span><span className="tabular-nums">{usd(total)}</span>
        </div>
      )}
    </div>
  )
}

export function CostsChart({ data, providers, labels, colors }: {
  data: ChartPoint[]
  providers: string[]
  labels: Record<string, string>
  colors: Record<string, string>
}) {
  const [view, setView] = useState<"chart" | "table">("chart")
  const totals = data.map((d) => providers.reduce((n, p) => n + Number(d[p] ?? 0), 0))
  const hasSpend = totals.some((t) => t > 0)

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        {providers.length > 1 ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label="Proveedores">
            {providers.map((p) => (
              <li key={p} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-2.5 rounded-sm" style={{ background: colors[p] }} aria-hidden />{labels[p] ?? p}
              </li>
            ))}
          </ul>
        ) : <span />}
        <div className="inline-flex rounded-lg bg-muted p-0.5" role="group" aria-label="Vista">
          {([["chart", BarChart3, "Gráfico"], ["table", Table2, "Tabla"]] as const).map(([k, Icon, label]) => (
            <button key={k} type="button" onClick={() => setView(k)} aria-pressed={view === k}
              className={cn("flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors", view === k ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              <Icon className="size-3.5" aria-hidden />{label}
            </button>
          ))}
        </div>
      </div>

      {view === "chart" ? (
        hasSpend ? (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} barCategoryGap="18%">
                <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.6} />
                <XAxis dataKey="day" tickFormatter={(d) => fmtDay(d)} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={{ stroke: "var(--border)" }} minTickGap={18} />
                <YAxis tickFormatter={usd} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} width={52} />
                <Tooltip content={<Tip labels={labels} />} cursor={{ fill: "var(--muted)", opacity: 0.5 }} />
                {providers.map((p, i) => (
                  <Bar key={p} dataKey={p} stackId="cost" fill={colors[p]} maxBarSize={24}
                    stroke="var(--card)" strokeWidth={1}
                    radius={i === providers.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="flex h-64 items-center justify-center rounded-xl bg-muted/40 text-sm text-muted-foreground">Sin gasto registrado en este periodo</div>
        )
      ) : (
        <div className="max-h-64 overflow-auto rounded-xl border border-border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-card text-muted-foreground">
              <tr className="border-b border-border text-left">
                <th className="px-3 py-2 font-medium">Día</th>
                {providers.map((p) => <th key={p} className="px-3 py-2 text-right font-medium">{labels[p] ?? p}</th>)}
                <th className="px-3 py-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {[...data].reverse().map((d, i) => (
                <tr key={d.day} className="border-b border-border last:border-0">
                  <td className="px-3 py-1.5 capitalize">{fmtDay(d.day, true)}</td>
                  {providers.map((p) => <td key={p} className="px-3 py-1.5 text-right tabular-nums">{usd(Number(d[p] ?? 0))}</td>)}
                  <td className="px-3 py-1.5 text-right font-medium tabular-nums">{usd(totals[data.length - 1 - i])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
