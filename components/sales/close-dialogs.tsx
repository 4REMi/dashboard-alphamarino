"use client"

import { useEffect, useState, useTransition } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { ScopePicker, scopeReady, type ScopeValue } from "@/components/projects/scope-picker"
import { getDepositOptions, loseSale, registerSaleDeposit, registerSalePayment, winSale } from "@/lib/actions/sales"
import type { QuoteLead } from "@/lib/quotes/core"
import type { Deal } from "@/lib/sales/sync"
import { cn } from "@/lib/utils"
import { errText, input, localDay, money, typeLabel } from "@/components/sales/shared"

type Result = { deal: Deal; notice: string | null }

function Shell({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className={cn("w-[calc(100vw-2rem)] grid-cols-1 [&>*]:min-w-0 max-h-[90vh] overflow-y-auto", wide ? "max-w-lg" : "max-w-md")}>
        <DialogTitle>{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}
function Footer({ onClose, pending, disabled, label, error }: { onClose: () => void; pending: boolean; disabled?: boolean; label: string; error: string | null }) {
  return (
    <>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-9 px-3 text-sm text-muted-foreground hover:text-foreground">Cancelar</button>
        <Button size="sm" type="submit" disabled={pending || disabled}>{pending && <Loader2 className="w-4 h-4 animate-spin" />}{label}</Button>
      </div>
    </>
  )
}
const Label = ({ text, children }: { text: string; children: React.ReactNode }) => <label className="block space-y-1"><span className="text-xs text-muted-foreground">{text}</span>{children}</label>

export function WinDialog({ deal, quotes, onClose, onDone }: { deal: Deal; quotes: QuoteLead[]; onClose: () => void; onDone: (r: Result) => void }) {
  const live = quotes.filter((q) => q.status !== "perdida")
  const first = live.find((q) => q.status === "ganada") ?? live.find((q) => q.status === "enviada") ?? live[0]
  const [quoteId, setQuoteId] = useState(first?.id ?? "")
  const [value, setValue] = useState(String(first?.price ?? deal.value ?? ""))
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <Shell title={`Ganada: ${deal.company || deal.name}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); start(async () => { try { onDone(await winSale(deal.id, { quoteId: quoteId || null, value: value === "" ? null : Number(value) })) } catch (err) { setError(errText(err)) } }) }}>
        {live.length > 0 && (
          <Label text="¿Qué cotización aceptó?">
            <select value={quoteId} onChange={(e) => { setQuoteId(e.target.value); const p = live.find((q) => q.id === e.target.value)?.price; if (p != null) setValue(String(p)) }} className={input}>
              {live.map((q) => <option key={q.id} value={q.id}>{typeLabel(q.proposal_type) ?? "Sin tipo"} · {money(q.price)}</option>)}
            </select>
          </Label>
        )}
        <Label text="¿En cuánto quedó? (MXN)"><input type="number" min={0} step="any" value={value} onChange={(e) => setValue(e.target.value)} className={cn(input, "tabular-nums")} autoFocus /></Label>
        <p className="text-xs text-muted-foreground">El cliente y el proyecto se crean cuando registres el anticipo.</p>
        <Footer onClose={onClose} pending={pending} label="Marcar ganada" error={error} />
      </form>
    </Shell>
  )
}

const REASONS = ["Precio", "No respondió", "Eligió a otro", "No es el momento", "No era para nosotros"]
export function LoseDialog({ deal, onClose, onDone }: { deal: Deal; onClose: () => void; onDone: (r: Result) => void }) {
  const [reason, setReason] = useState(deal.lost_reason ?? "")
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <Shell title={`Perdida: ${deal.company || deal.name}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); start(async () => { try { onDone(await loseSale(deal.id, reason)) } catch (err) { setError(errText(err)) } }) }}>
        <div className="flex flex-wrap gap-1.5">
          {REASONS.map((r) => <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={cn("h-8 px-3 rounded-full text-xs border", reason === r ? "bg-foreground text-background border-foreground" : "border-border hover:bg-muted")}>{r}</button>)}
        </div>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo" aria-label="Motivo" className={input} />
        <Footer onClose={onClose} pending={pending} disabled={!reason.trim()} label="Marcar perdida" error={error} />
      </form>
    </Shell>
  )
}

function Money({ amount, currency, date, onAmount, onCurrency, onDate }: { amount: string; currency: "MXN" | "USD"; date: string; onAmount: (v: string) => void; onCurrency: (v: "MXN" | "USD") => void; onDate: (v: string) => void }) {
  return (
    <div className="grid grid-cols-[1fr_84px_140px] gap-2 [&>*]:min-w-0">
      <input type="number" min={0} step="any" value={amount} onChange={(e) => onAmount(e.target.value)} placeholder="Monto" aria-label="Monto" className={cn(input, "tabular-nums")} autoFocus />
      <select value={currency} onChange={(e) => onCurrency(e.target.value as "MXN" | "USD")} aria-label="Moneda" className={input}><option>MXN</option><option>USD</option></select>
      <input type="date" value={date} onChange={(e) => onDate(e.target.value)} aria-label="Fecha del pago" className={input} />
    </div>
  )
}

export function PaymentDialog({ deal, onClose, onDone }: { deal: Deal; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(""); const [currency, setCurrency] = useState<"MXN" | "USD">("MXN"); const [date, setDate] = useState(localDay())
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <Shell title="Registrar pago" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); start(async () => { try { await registerSalePayment(deal.id, { amount: Number(amount), currency, date }); onDone() } catch (err) { setError(errText(err)) } }) }}>
        <Money {...{ amount, currency, date }} onAmount={setAmount} onCurrency={setCurrency} onDate={setDate} />
        <Footer onClose={onClose} pending={pending} disabled={!(Number(amount) > 0)} label="Registrar" error={error} />
      </form>
    </Shell>
  )
}

type Options = Awaited<ReturnType<typeof getDepositOptions>>
export function DepositDialog({ deal, onClose, onDone }: { deal: Deal; onClose: () => void; onDone: (deal: Deal, text: string) => void }) {
  const [opt, setOpt] = useState<Options | null>(null)
  const [amount, setAmount] = useState(deal.value ? String(Math.round(Number(deal.value) / 2)) : "")
  const [currency, setCurrency] = useState<"MXN" | "USD">("MXN")
  const [date, setDate] = useState(localDay())
  const [customerId, setCustomerId] = useState("")
  const [projectId, setProjectId] = useState("")
  const [name, setName] = useState(deal.company || deal.name)
  const [typeId, setTypeId] = useState("")
  const [team, setTeam] = useState<string[]>([])
  const [scope, setScope] = useState<ScopeValue>({ offerIds: [], customs: [], internal: false })
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  useEffect(() => {
    let on = true
    getDepositOptions(deal.id).then((o) => { if (!on) return; setOpt(o); setCustomerId(o.customer?.id ?? ""); setScope({ offerIds: o.scope.offerIds, customs: o.scope.customs, internal: false }) }).catch((e) => on && setError(errText(e)))
    return () => { on = false }
  }, [deal.id])

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    start(async () => {
      try {
        const r = await registerSaleDeposit(deal.id, {
          amount: Number(amount), currency, date, customerId: customerId || null, projectId: projectId || null, projectName: name,
          projectTypeId: typeId || null, phaseIds: opt?.types.find((t) => t.id === typeId)?.phases.map((p) => p.id), memberIds: team, scope: { offerIds: scope.offerIds, customs: scope.customs },
        })
        onDone(r.deal, `Listo: ${r.created.customer ? "cliente nuevo" : "cliente"} ${r.customer}, ${r.created.project ? "proyecto nuevo" : "proyecto"} ${r.project} y pago registrado.`)
      } catch (err) { setError(errText(err)) }
    })
  }

  return (
    <Shell title="Registrar anticipo" onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit}>
        <Money {...{ amount, currency, date }} onAmount={setAmount} onCurrency={setCurrency} onDate={setDate} />
        {!opt ? !error && <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Buscando si ya es cliente…</p> : (
          <>
            <Label text="Cliente">
              <select value={customerId} onChange={(e) => { setCustomerId(e.target.value); setProjectId("") }} className={input}>
                <option value="">Crear cliente nuevo: {deal.company || deal.name}</option>
                {opt.customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.company ? ` · ${c.company}` : ""}</option>)}
              </select>
            </Label>
            <Label text="Proyecto">
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={input}>
                <option value="">Crear proyecto nuevo</option>
                {opt.projects.filter((p) => !customerId || p.customer_id === customerId || !p.customer_id).map((p) => <option key={p.id} value={p.id}>Ya existe: {p.name}</option>)}
              </select>
            </Label>
            {!projectId && (
              <div className="rounded-xl border border-border p-3 space-y-3">
                <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
                  <Label text="Nombre"><input value={name} onChange={(e) => setName(e.target.value)} className={input} /></Label>
                  <Label text="Tipo (define fases y tareas)">
                    <select value={typeId} onChange={(e) => setTypeId(e.target.value)} className={input}><option value="">Sin tipo</option>{opt.types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.phases.length ? ` · ${t.phases.length} fases` : ""}</option>)}</select>
                  </Label>
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Equipo (tú te agregas siempre)</p>
                  <div className="flex flex-wrap gap-1.5">
                    {opt.people.map((p) => <button key={p.id} type="button" aria-pressed={team.includes(p.id)} onClick={() => setTeam((t) => (t.includes(p.id) ? t.filter((x) => x !== p.id) : [...t, p.id]))} className={cn("h-7 px-2.5 rounded-full text-xs border", team.includes(p.id) ? "bg-foreground text-background border-foreground" : "border-border hover:bg-muted")}>{p.full_name ?? "Sin nombre"}</button>)}
                  </div>
                </div>
                <div className="space-y-1"><p className="text-xs text-muted-foreground">Qué se entrega</p><ScopePicker offers={opt.offers} value={scope} onChange={setScope} allowInternal={false} /></div>
              </div>
            )}
          </>
        )}
        <Footer onClose={onClose} pending={pending} disabled={!opt || !(Number(amount) > 0) || (!projectId && (!scopeReady(scope) || !name.trim()))} label="Registrar anticipo" error={error} />
      </form>
    </Shell>
  )
}
