import type { Income } from "@/lib/types"
import { cn } from "@/lib/utils"

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]

export const monthShort = (key: string) => MONTHS[Number(key.slice(5, 7)) - 1].slice(0, 3)
export const monthName = (key: string) => MONTHS[Number(key.slice(5, 7)) - 1]
export const monthTitle = (key: string) => { const n = monthName(key); return `${n[0].toUpperCase()}${n.slice(1)} ${key.slice(0, 4)}` }
// Las fechas son "AAAA-MM-DD" sin hora: se leen tal cual. Con new Date() en
// México salían un día antes.
export const dayShort = (date: string) => `${Number(date.slice(8, 10))} ${monthShort(date)}`
export const dayFull = (date: string) => `${dayShort(date)} ${date.slice(0, 4)}`

export const CATEGORY_LABELS: Record<string, string> = {
  Payroll: "Nómina", Software: "Software", Rent: "Renta", Services: "Servicios", Other: "Otros", Proyectos: "Gastos de proyecto",
}
export const FREQUENCY_LABELS: Record<string, string> = {
  Monthly: "Mensual", Weekly: "Semanal", Annual: "Anual", Semestral: "Semestral", "One-time": "Único",
}

// Moneda en la que se ve toda la pantalla. Todo está guardado en USD; lo que
// se cobró en pesos conserva su monto original.
export interface View { currency: "USD" | "MXN"; rate: number }
export const toView = (usd: number, v: View) => (v.currency === "MXN" ? usd * v.rate : usd)
export const incomeIn = (i: Income, v: View) =>
  v.currency === "MXN" && i.currency === "MXN" && i.original_amount != null ? Number(i.original_amount) : toView(Number(i.amount), v)

export function money(n: number, cents = false) {
  const digits = cents && Math.abs(n % 1) > 0.004 ? 2 : 0
  const abs = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return `${n < 0 && abs !== "0" ? "−" : ""}$${abs}`
}
export function compact(n: number) {
  const a = Math.abs(n), sign = n < 0 ? "−" : ""
  if (a < 1000) return `${sign}$${Math.round(a)}`
  const k = a / 1000
  return `${sign}$${k >= 10 ? Math.round(k) : Number(k.toFixed(1))}k`
}

export function Panel({ title, aside, className, children }: { title: string; aside?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={cn("rounded-xl border bg-card p-5", className)}>
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="!font-sans text-sm font-semibold">{title}</h2>
        {aside && <div className="text-xs text-muted-foreground">{aside}</div>}
      </div>
      {children}
    </section>
  )
}

// Lista con barra de proporción: un solo color, el nombre identifica.
export function BarRow({ label, value, share, width, tone }: { label: React.ReactNode; value: string; share: string; width: number; tone: "income" | "expense" }) {
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate">{label}</span>
        <span className="flex-shrink-0 tabular-nums">
          <span className="font-medium">{value}</span>
          <span className="ml-2 inline-block w-9 text-right text-xs text-muted-foreground">{share}</span>
        </span>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-muted">
        <div className={cn("h-full rounded-full", tone === "income" ? "bg-[var(--series-1)]" : "bg-[var(--series-2)]")} style={{ width: `${Math.max(width * 100, 1.5)}%` }} />
      </div>
    </li>
  )
}
