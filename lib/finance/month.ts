import { normalizeToMonthly } from "@/lib/types"
import { recurringAppliesToMonth } from "@/lib/utils/recurring-in-month"
import type { ExpenseFrequency, Income, ProjectExpense, RecurringExpense } from "@/lib/types"

// Cálculos de /finances por mes. Puro (sin red ni "use server"): lo usan la
// página y la pantalla, para que totales y filas salgan de los mismos datos.

// Hoy en México: después de las 6 pm del último día, en UTC ya es otro mes.
export const todayMx = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" })

export function addMonths(key: string, n: number): string {
  const [y, m] = key.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}

export const lastMonths = (current: string, n: number) => Array.from({ length: n }, (_, i) => addMonths(current, i - n + 1))

export interface MonthDetail {
  key: string
  income: Income[]
  fixed: RecurringExpense[] // aplican ese mes; cuentan a su equivalente mensual
  oneTime: RecurringExpense[]
  project: ProjectExpense[]
}

export function monthDetail(key: string, income: Income[], recurring: RecurringExpense[], project: ProjectExpense[]): MonthDetail {
  const applies = recurring.filter((e) => recurringAppliesToMonth(e, key))
  return {
    key,
    income: income.filter((i) => i.date.startsWith(key)),
    fixed: applies.filter((e) => e.frequency !== "One-time"),
    oneTime: applies.filter((e) => e.frequency === "One-time"),
    project: project.filter((e) => e.date.startsWith(key)),
  }
}

export const monthlyOf = (e: RecurringExpense) => normalizeToMonthly(Number(e.amount), e.frequency)

export function expenseTotals(d: MonthDetail) {
  const byCategory: Record<string, number> = {}
  const add = (c: string, v: number) => { byCategory[c] = (byCategory[c] ?? 0) + v }
  let fixed = 0
  for (const e of d.fixed) { fixed += monthlyOf(e); add(e.category, monthlyOf(e)) }
  for (const e of d.oneTime) add(e.category, Number(e.amount))
  for (const e of d.project) add("Proyectos", Number(e.amount))
  return { total: Object.values(byCategory).reduce((s, v) => s + v, 0), fixed, byCategory }
}

// La fecha de próximo pago se captura una vez y nadie la avanza: se recorre
// según la frecuencia hasta la primera que sea hoy o después.
export function nextOccurrence(date: string, frequency: ExpenseFrequency, today: string): string | null {
  if (date >= today) return date
  if (frequency === "One-time") return null
  const [y, m, d] = date.split("-").map(Number)
  if (frequency === "Weekly") {
    const week = 7 * 86400000
    const from = Date.UTC(y, m - 1, d)
    const weeks = Math.ceil((Date.parse(today) - from) / week)
    return new Date(from + weeks * week).toISOString().slice(0, 10)
  }
  const step = frequency === "Monthly" ? 1 : frequency === "Semestral" ? 6 : 12
  for (let n = step; ; n += step) {
    const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate() // día 31 en un mes corto → su último día
    const next = new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10)
    if (next >= today) return next
  }
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10)
}
