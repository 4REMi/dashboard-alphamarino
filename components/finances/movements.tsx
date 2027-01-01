"use client"

import { useState } from "react"
import Link from "next/link"
import { Pencil, Plus, Search, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { monthlyOf, nextOccurrence, type MonthDetail } from "@/lib/finance/month"
import type { Income, ProjectExpense, RecurringExpense } from "@/lib/types"
import { cn } from "@/lib/utils"
import { CATEGORY_LABELS, dayFull, dayShort, FREQUENCY_LABELS, incomeIn, money, monthTitle, toView, type View } from "@/components/finances/shared"

const PAGE = 40
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")

interface Actions {
  onEditIncome: (i: Income) => void
  onDeleteIncome: (i: Income) => void
  onEditExpense: (e: RecurringExpense) => void
  onDeleteExpense: (e: RecurringExpense) => void
  onAddFixed: () => void
}

function Row({ date, title, sub, amount, amountSub, name, onEdit, onDelete, dim }: {
  date?: string; title: React.ReactNode; sub?: React.ReactNode; amount: string; amountSub?: string; name: string
  onEdit?: () => void; onDelete?: () => void; dim?: boolean
}) {
  return (
    <li className={cn("group flex items-center gap-3 py-2.5", dim && "text-muted-foreground")}>
      {date !== undefined && <span className="w-12 flex-shrink-0 text-xs leading-tight text-muted-foreground sm:w-20">{date}</span>}
      <div className="min-w-0 flex-1">
        <p className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{title}</p>
        {sub && <p className="truncate text-xs text-muted-foreground">{sub}</p>}
      </div>
      <div className="flex-shrink-0 text-right tabular-nums">
        <p className="text-sm font-medium">{amount}</p>
        {amountSub && <p className="text-xs text-muted-foreground">{amountSub}</p>}
      </div>
      <div className="flex w-16 flex-shrink-0 justify-end text-muted-foreground">
        {onEdit && <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Editar ${name}`} onClick={onEdit}><Pencil className="!size-3.5" /></Button>}
        {onDelete && <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-destructive" aria-label={`Eliminar ${name}`} onClick={onDelete}><Trash2 className="!size-3.5" /></Button>}
      </div>
    </li>
  )
}

const Empty = ({ children }: { children: React.ReactNode }) => <p className="py-12 text-center text-sm text-muted-foreground">{children}</p>
const Total = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between border-t pr-[4.75rem] pt-3 text-sm font-semibold"><span>{label}</span><span className="tabular-nums">{value}</span></div>
)
const Group = ({ title, value }: { title: string; value: string }) => (
  <div className="flex justify-between gap-3 border-b pb-2 pr-[4.75rem] pt-4 text-xs font-medium text-muted-foreground first:pt-0"><h3 className="!font-sans">{title}</h3><span className="tabular-nums">{value}</span></div>
)

type Payment = { date: string | null; amount: number; text: string } & ({ kind: "general"; row: RecurringExpense } | { kind: "project"; row: ProjectExpense })
const payments = (oneTime: RecurringExpense[], project: ProjectExpense[]): Payment[] => [
  ...oneTime.map((row): Payment => ({ kind: "general", row, date: row.expense_date, amount: Number(row.amount), text: `${row.name} ${CATEGORY_LABELS[row.category]}` })),
  ...project.map((row): Payment => ({ kind: "project", row, date: row.date, amount: Number(row.amount), text: `${row.description ?? ""} ${row.project?.name ?? ""}` })),
].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))

export function Movements({ detail, income, recurring, projectExpenses, view, today, ...act }: {
  detail: MonthDetail; income: Income[]; recurring: RecurringExpense[]; projectExpenses: ProjectExpense[]; view: View; today: string
} & Actions) {
  const [tab, setTab] = useState("income")
  const [all, setAll] = useState(false)
  const [q, setQ] = useState("")
  const [limit, setLimit] = useState(PAGE)

  const find = norm(q.trim())
  const has = (...s: (string | null | undefined)[]) => !find || norm(s.filter(Boolean).join(" ")).includes(find)
  const usd = (n: number) => money(toView(n, view), true)
  const date = (d: string | null) => (d ? (all ? dayFull(d) : dayShort(d)) : "Sin fecha")

  const incomes = (all ? income : detail.income).filter((i) => has(i.description, i.project?.name, i.invoice_number))
  const pays = (all ? payments(recurring.filter((e) => e.frequency === "One-time"), projectExpenses) : payments(detail.oneTime, detail.project)).filter((p) => has(p.text))
  const monthFixed = all ? [] : detail.fixed.filter((e) => has(e.name, CATEGORY_LABELS[e.category])).sort((a, b) => monthlyOf(b) - monthlyOf(a))
  const fixed = recurring.filter((e) => e.frequency !== "One-time" && has(e.name, CATEGORY_LABELS[e.category])).sort((a, b) => monthlyOf(b) - monthlyOf(a))
  const active = fixed.filter((e) => e.is_active), ended = fixed.filter((e) => !e.is_active)

  const paysTotal = pays.reduce((s, p) => s + p.amount, 0)
  const monthFixedTotal = monthFixed.reduce((s, e) => s + monthlyOf(e), 0)
  const activeTotal = active.reduce((s, e) => s + monthlyOf(e), 0)
  const where = find ? "con esa búsqueda" : all ? "todavía" : `en ${monthTitle(detail.key).toLowerCase()}`
  const more = (n: number) => n > limit && <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => setLimit(limit + PAGE)}>Ver más ({n - limit} restantes)</Button>

  const fixedRow = (e: RecurringExpense) => {
    const next = e.is_active && e.next_payment_date ? nextOccurrence(e.next_payment_date, e.frequency, today) : null
    return (
      <Row key={e.id} name={e.name} dim={!e.is_active} title={e.name}
        sub={[CATEGORY_LABELS[e.category], next && `próximo pago ${dayShort(next)}`, !e.is_active && e.ended_at && `hasta ${dayFull(e.ended_at)}`].filter(Boolean).join(" · ")}
        amount={usd(monthlyOf(e))}
        amountSub={e.frequency === "Monthly" ? undefined : `${usd(Number(e.amount))} ${FREQUENCY_LABELS[e.frequency].toLowerCase()}`}
        onEdit={() => act.onEditExpense(e)} onDelete={() => act.onDeleteExpense(e)} />
    )
  }

  return (
    <section className="rounded-xl border bg-card p-5">
      <Tabs value={tab} onValueChange={(v) => { setTab(v); setLimit(PAGE) }}>
        <div className="flex flex-wrap items-center gap-3">
          <TabsList>
            <TabsTrigger value="income">Ingresos</TabsTrigger>
            <TabsTrigger value="expenses">Gastos</TabsTrigger>
            <TabsTrigger value="fixed">Fijos</TabsTrigger>
          </TabsList>
          {tab !== "fixed" && (
            <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
              <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={all} onChange={(e) => { setAll(e.target.checked); setLimit(PAGE) }} />
              Ver todos los meses
            </label>
          )}
          <div className="relative w-full sm:ml-auto sm:w-52">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE) }} placeholder="Buscar" aria-label="Buscar movimientos" className="pl-8" />
          </div>
        </div>

        <TabsContent value="income" className="mt-4">
          {incomes.length === 0 ? <Empty>No hay ingresos {where}.</Empty> : <>
            <ul className="divide-y">
              {incomes.slice(0, limit).map((i) => (
                <Row key={i.id} date={date(i.date)} name={i.description ?? "ingreso"} title={i.description ?? "Sin descripción"}
                  sub={(i.project || i.invoice_number) && <>
                    {i.project && <Link href={`/projects/${i.project.id}`} className="hover:text-foreground hover:underline">{i.project.name}</Link>}
                    {i.project && i.invoice_number && " · "}{i.invoice_number && `Factura ${i.invoice_number}`}
                  </>}
                  amount={money(incomeIn(i, view), true)}
                  amountSub={i.currency === "MXN" && i.original_amount != null
                    ? view.currency === "USD" ? `${money(Number(i.original_amount), true)} MXN${i.exchange_rate ? ` a ${Number(i.exchange_rate).toFixed(2)}` : ""}` : `${money(Number(i.amount), true)} USD`
                    : undefined}
                  onEdit={() => act.onEditIncome(i)} onDelete={() => act.onDeleteIncome(i)} />
              ))}
            </ul>
            {more(incomes.length)}
            <Total label={`Total (${incomes.length})`} value={money(incomes.reduce((s, i) => s + incomeIn(i, view), 0), true)} />
          </>}
        </TabsContent>

        <TabsContent value="expenses" className="mt-4">
          {pays.length + monthFixed.length === 0 ? <Empty>No hay gastos {where}.</Empty> : <>
            {pays.length > 0 && <>
              {!all && <Group title="Pagos" value={usd(paysTotal)} />}
              <ul className="divide-y">
                {pays.slice(0, limit).map((p) => p.kind === "general" ? (
                  <Row key={p.row.id} date={date(p.date)} name={p.row.name} title={p.row.name} dim={!p.row.is_active && !p.row.ended_at}
                    sub={[CATEGORY_LABELS[p.row.category], !p.row.is_active && !p.row.ended_at && "inactivo, no cuenta"].filter(Boolean).join(" · ")}
                    amount={usd(p.amount)} onEdit={() => act.onEditExpense(p.row)} onDelete={() => act.onDeleteExpense(p.row)} />
                ) : (
                  <Row key={p.row.id} date={date(p.date)} name={p.row.description ?? "gasto"} title={p.row.description ?? "Sin descripción"} amount={usd(p.amount)}
                    sub={p.row.project ? <>Proyecto <Link href={`/projects/${p.row.project.id}`} className="hover:text-foreground hover:underline">{p.row.project.name}</Link></> : "Proyecto"} />
                ))}
              </ul>
              {more(pays.length)}
            </>}
            {monthFixed.length > 0 && <>
              <Group title="Fijos, a su equivalente mensual" value={usd(monthFixedTotal)} />
              <ul className="divide-y">{monthFixed.map(fixedRow)}</ul>
            </>}
            <Total label="Total" value={usd(paysTotal + monthFixedTotal)} />
          </>}
        </TabsContent>

        <TabsContent value="fixed" className="mt-4">
          {fixed.length === 0 ? <Empty>No hay gastos fijos {find ? where : "todavía"}.</Empty> : <>
            <ul className="divide-y">{active.map(fixedRow)}</ul>
            <Total label="Al mes" value={usd(activeTotal)} />
            <p className="mt-1 text-xs text-muted-foreground">{usd(activeTotal * 12)} al año</p>
            {ended.length > 0 && (
              <details className="mt-5">
                <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">Dados de baja ({ended.length})</summary>
                <ul className="mt-2 divide-y">{ended.map(fixedRow)}</ul>
              </details>
            )}
          </>}
          <Button variant="outline" size="sm" className="mt-4" onClick={act.onAddFixed}><Plus />Agregar gasto fijo</Button>
        </TabsContent>
      </Tabs>
    </section>
  )
}
