"use client"

import { useMemo, useState, useTransition } from "react"
import Link from "next/link"
import { Loader2, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useToast } from "@/components/ui/toast"
import { collectMonthlyFee, deleteIncome, deleteRecurringExpense, getExchangeRate } from "@/lib/actions/finances"
import { addDays, expenseTotals, lastMonths, monthDetail, nextOccurrence } from "@/lib/finance/month"
import type { Customer, ExpenseFrequency, Income, Project, ProjectExpense, RecurringExpense } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ExpenseDialog } from "@/components/finances/expense-form"
import { IncomeDialog } from "@/components/finances/income-form"
import { MonthPanel, type MonthPoint } from "@/components/finances/month-panel"
import { Movements } from "@/components/finances/movements"
import { BarRow, CATEGORY_LABELS, dayFull, dayShort, incomeIn, money, monthName, Panel, toView, type View } from "@/components/finances/shared"

// Finanzas: todo gira alrededor de un mes. La gráfica elige el mes y el resto
// de la pantalla (desglose y movimientos) lo sigue.

export interface PendingFee { id: string; name: string; monthly_fee: number; monthly_fee_currency: string; monthly_fee_original: number | null }
export interface FinanceData {
  today: string
  income: Income[]
  recurring: RecurringExpense[]
  projectExpenses: ProjectExpense[]
  projects: Project[]
  pendingFees: PendingFee[]
  teamCost: { paidUsd: number; pendingByCurrency: Record<string, number> } | null
}

type Editor = { type: "income"; item?: Income } | { type: "expense"; item?: RecurringExpense; frequency: ExpenseFrequency }
type Deleting = { type: "income"; item: Income } | { type: "expense"; item: RecurringExpense }

export function FinanceHub({ title, data }: { title: string; data: FinanceData }) {
  const { today, income, recurring, projectExpenses, projects, pendingFees, teamCost } = data
  const current = today.slice(0, 7)
  const toast = useToast()
  const [selected, setSelected] = useState(current)
  const [view, setView] = useState<View>({ currency: "USD", rate: 1 })
  const [loadingRate, setLoadingRate] = useState(false)
  const [editor, setEditor] = useState<Editor>({ type: "income" })
  const [editorOpen, setEditorOpen] = useState(false)
  const [deleting, setDeleting] = useState<Deleting | null>(null)
  const [collecting, setCollecting] = useState<string | null>(null)
  const [busy, start] = useTransition()

  const months = useMemo(() => lastMonths(current, 12).map((k) => monthDetail(k, income, recurring, projectExpenses)), [current, income, recurring, projectExpenses])
  const feeIn = (f: PendingFee) => view.currency === "MXN" && f.monthly_fee_currency === "MXN" && f.monthly_fee_original ? f.monthly_fee_original : toView(f.monthly_fee, view)
  const pending = pendingFees.reduce((s, f) => s + feeIn(f), 0)

  const points: MonthPoint[] = months.map((m) => {
    const e = expenseTotals(m)
    return {
      key: m.key, income: m.income.reduce((s, i) => s + incomeIn(i, view), 0), expenses: toView(e.total, view),
      estimated: m.key === current ? toView(e.fixed, view) : 0, pending: m.key === current ? pending : 0,
    }
  })
  const detail = months.find((m) => m.key === selected) ?? months[months.length - 1]
  const categories = Object.entries(expenseTotals(detail).byCategory).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
  const spent = categories.reduce((s, [, v]) => s + v, 0)

  const clients = useMemo(() => {
    const map = new Map<string, { id: string; name: string; total: number }>()
    for (const i of months.flatMap((m) => m.income)) {
      const c = (i.project as (Project & { customer?: Customer | null }) | null | undefined)?.customer
      if (!c) continue
      const row = map.get(c.id) ?? { id: c.id, name: c.company || c.name, total: 0 }
      row.total += incomeIn(i, view)
      map.set(c.id, row)
    }
    return [...map.values()].sort((a, b) => b.total - a.total).slice(0, 8)
  }, [months, view])
  const yearIncome = points.reduce((s, p) => s + p.income, 0)

  const fees = projects.filter((p) => p.status === "Active" && Number(p.monthly_fee) > 0)
  const mrr = fees.reduce((s, p) => s + feeIn(p as unknown as PendingFee), 0)
  const upcoming = recurring
    .flatMap((e) => { const d = e.is_active && e.next_payment_date ? nextOccurrence(e.next_payment_date, e.frequency, today) : null; return d ? [{ e, d }] : [] })
    .filter((x) => x.d <= addDays(today, 30)).sort((a, b) => a.d.localeCompare(b.d))
  const payrollDue = Object.entries(teamCost?.pendingByCurrency ?? {}).filter(([, v]) => v > 0)

  function chooseCurrency(currency: View["currency"]) {
    if (currency === view.currency) return
    if (currency === "USD") return setView({ currency, rate: 1 })
    setLoadingRate(true)
    getExchangeRate(today)
      .then((rate) => (rate ? setView({ currency, rate }) : toast("No se pudo obtener el tipo de cambio. Intenta de nuevo.", "error")))
      .catch(() => toast("No se pudo obtener el tipo de cambio. Intenta de nuevo.", "error"))
      .finally(() => setLoadingRate(false))
  }
  const edit = (e: Editor) => { setEditor(e); setEditorOpen(true) }

  function collect(f: PendingFee) {
    setCollecting(f.id)
    start(async () => {
      const fd = new FormData()
      fd.set("project_id", f.id); fd.set("project_name", f.name); fd.set("amount", String(f.monthly_fee))
      fd.set("currency", f.monthly_fee_currency); fd.set("original_amount", String(f.monthly_fee_original ?? ""))
      try { await collectMonthlyFee(fd); toast(`Cobro de ${f.name} registrado`) }
      catch { toast("No se pudo registrar el cobro. Intenta de nuevo.", "error") }
      setCollecting(null)
    })
  }
  function confirmDelete() {
    if (!deleting) return
    start(async () => {
      try {
        if (deleting.type === "income") await deleteIncome(deleting.item.id)
        else await deleteRecurringExpense(deleting.item.id)
        toast(deleting.type === "income" ? "Ingreso eliminado" : "Gasto eliminado")
        setDeleting(null)
      } catch { toast("No se pudo eliminar. Intenta de nuevo.", "error") }
    })
  }

  return (
    <div className="mx-auto max-w-[90rem] space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-bold">{title}</h1>
        <div className="flex items-center gap-2">
          {view.currency === "MXN" && <span className="hidden text-xs text-muted-foreground sm:inline">Dólares a ${view.rate.toFixed(2)}, tipo de cambio de hoy</span>}
          <div className="flex rounded-lg bg-muted p-1" role="group" aria-label="Moneda">
            {(["USD", "MXN"] as const).map((c) => (
              <button key={c} type="button" aria-pressed={view.currency === c} disabled={loadingRate} onClick={() => chooseCurrency(c)}
                className={cn("rounded-md px-3 py-1 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", view.currency === c ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                {loadingRate && c === "MXN" ? <Loader2 className="h-5 w-8 animate-spin py-0.5" /> : c}
              </button>
            ))}
          </div>
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          <Button variant="outline" className="flex-1 bg-card" onClick={() => edit({ type: "expense", frequency: "One-time" })}><Plus />Gasto</Button>
          <Button className="flex-1" onClick={() => edit({ type: "income" })}><Plus />Ingreso</Button>
        </div>
      </header>

      <MonthPanel points={points} selected={detail.key} current={current} payrollDue={payrollDue.length > 0} onSelect={setSelected} />

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title={`Cuotas de ${monthName(current)}`} aside={fees.length > 0 && `${money(mrr * 12)} al año`}>
          {fees.length === 0 ? <p className="text-sm text-muted-foreground">Ningún proyecto activo tiene cuota mensual.</p> : <>
            <p className="text-sm"><b className="text-xl font-semibold">{money(Math.max(mrr - pending, 0))}</b> <span className="text-muted-foreground">cobrados de {money(mrr)}</span></p>
            <div className="mt-2 h-2 rounded-full bg-[var(--series-1)]/20">
              <div className="h-full rounded-full bg-[var(--series-1)]" style={{ width: `${mrr > 0 ? Math.max(0, 1 - pending / mrr) * 100 : 0}%` }} />
            </div>
            {pendingFees.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">Ya cobraste todas las cuotas del mes.</p> : (
              <ul className="mt-3 divide-y">
                {pendingFees.map((f) => (
                  <li key={f.id} className="flex items-center gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <Link href={`/projects/${f.id}`} className="line-clamp-2 text-sm hover:underline">{f.name}</Link>
                      <p className="text-xs tabular-nums text-muted-foreground">
                        {money(feeIn(f))}{f.monthly_fee_currency === "MXN" && f.monthly_fee_original && view.currency === "USD" && ` (${money(f.monthly_fee_original)} MXN)`}
                      </p>
                    </div>
                    <Button variant="outline" size="sm" className="bg-card" disabled={busy} onClick={() => collect(f)}>
                      {collecting === f.id && <Loader2 className="animate-spin" />}Ya lo cobré
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>}
        </Panel>

        <Panel title={`Gastos de ${monthName(detail.key)}`} aside={spent > 0 && money(toView(spent, view))}>
          {categories.length === 0 ? <p className="text-sm text-muted-foreground">Sin gastos registrados.</p> : (
            <ul className="space-y-3.5">
              {categories.map(([c, v]) => (
                <BarRow key={c} tone="expense" label={CATEGORY_LABELS[c] ?? c} value={money(toView(v, view))} share={`${Math.round((v / spent) * 100)}%`} width={v / spent} />
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Próximos 30 días" aside={teamCost && <Link href="/employees/nomina" className="text-primary hover:underline">Ver nómina</Link>}>
          {upcoming.length + payrollDue.length === 0
            ? <p className="text-sm text-muted-foreground">Ningún pago programado. Para verlo aquí, ponle fecha de próximo pago a un gasto fijo.</p>
            : (
              <ul className="divide-y">
                {payrollDue.map(([c, v]) => (
                  <li key={c} className="flex items-baseline gap-3 py-2 text-sm first:pt-0">
                    <span className="w-14 flex-shrink-0 text-xs text-muted-foreground">Este mes</span>
                    <span className="flex-1">Nómina por pagar</span>
                    <span className="font-medium tabular-nums">{c === "USD" ? money(toView(v, view), true) : `${money(v, true)}${c !== view.currency ? ` ${c}` : ""}`}</span>
                  </li>
                ))}
                {upcoming.map(({ e, d }) => (
                  <li key={e.id} className="flex items-baseline gap-3 py-2 text-sm first:pt-0">
                    <span className={cn("w-14 flex-shrink-0 text-xs", d <= addDays(today, 3) ? "font-medium text-warning-subtle-foreground" : "text-muted-foreground")}>{d === today ? "Hoy" : dayShort(d)}</span>
                    <span className="min-w-0 flex-1 truncate">{e.name}</span>
                    <span className="font-medium tabular-nums">{money(toView(Number(e.amount), view), true)}</span>
                  </li>
                ))}
              </ul>
            )}
          {teamCost && teamCost.paidUsd > 0 && <p className="mt-3 text-xs text-muted-foreground">Ya pagaste {money(toView(teamCost.paidUsd, view))} de nómina este mes.</p>}
        </Panel>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <Movements
            detail={detail} income={income} recurring={recurring} projectExpenses={projectExpenses} view={view} today={today}
            onEditIncome={(item) => edit({ type: "income", item })} onDeleteIncome={(item) => setDeleting({ type: "income", item })}
            onEditExpense={(item) => edit({ type: "expense", item, frequency: item.frequency })} onDeleteExpense={(item) => setDeleting({ type: "expense", item })}
            onAddFixed={() => edit({ type: "expense", frequency: "Monthly" })}
          />
        </div>
        <Panel title="Quién te paga" aside="Últimos 12 meses">
          {clients.length === 0 ? <p className="text-sm text-muted-foreground">Aún no hay ingresos ligados a un cliente.</p> : (
            <ul className="space-y-3.5">
              {clients.map((c) => (
                <BarRow key={c.id} tone="income" label={<Link href={`/customers/${c.id}`} className="hover:underline">{c.name}</Link>} value={money(c.total)} share={`${Math.round((c.total / yearIncome) * 100)}%`} width={c.total / yearIncome} />
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <IncomeDialog open={editorOpen && editor.type === "income"} onOpenChange={setEditorOpen} projects={projects} income={editor.type === "income" ? editor.item : undefined} today={today} />
      <ExpenseDialog open={editorOpen && editor.type === "expense"} onOpenChange={setEditorOpen} expense={editor.type === "expense" ? editor.item : undefined} frequency={editor.type === "expense" ? editor.frequency : "Monthly"} today={today} />

      <Dialog open={!!deleting} onOpenChange={(o) => !o && !busy && setDeleting(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{deleting?.type === "income" ? "¿Eliminar este ingreso?" : "¿Eliminar este gasto?"}</DialogTitle>
            <DialogDescription className="pt-2">
              {deleting?.type === "income" && `${deleting.item.description ?? "Ingreso"}, ${money(Number(deleting.item.amount), true)} USD del ${dayFull(deleting.item.date)}. No se puede deshacer.`}
              {deleting?.type === "expense" && `${deleting.item.name}, ${money(Number(deleting.item.amount), true)} USD. ${deleting.item.frequency === "One-time" ? "No se puede deshacer." : "También desaparece de los meses anteriores. Si solo dejaste de pagarlo, edítalo y quítale «Activo» para conservar el historial."}`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" disabled={busy} onClick={() => setDeleting(null)}>Cancelar</Button>
            <Button variant="destructive" disabled={busy} onClick={confirmDelete}>{busy ? "Eliminando..." : "Eliminar"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
