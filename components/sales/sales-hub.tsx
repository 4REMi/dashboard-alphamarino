"use client"

import { useMemo, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { DndContext, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core"
import { AlertTriangle, CalendarClock, Columns3, List, Loader2, MessageCircle, Plus, Search, Sun, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { createSale, moveSale, updateSale } from "@/lib/actions/sales"
import { BUCKETS, DEAL_STAGES, daysAgo, isClosed, ORIGINS, todayBucket, type Bucket, type DealStage, type Touch } from "@/lib/sales/core"
import type { SalesData } from "@/lib/sales/deals"
import type { Deal } from "@/lib/sales/sync"
import { mayBeSame } from "@/lib/inbox/names"
import { cn } from "@/lib/utils"
import { SalePanel } from "@/components/sales/sale-panel"
import { LoseDialog, WinDialog } from "@/components/sales/close-dialogs"
import { ago, dayLabel, errText, input, localDay, money, STAGE_DOT, waUrl, type CatalogOffer } from "@/components/sales/shared"

// Ventas: una tarjeta por venta. Hoy (qué hacer), Pipeline (arrastrar para
// cambiar de etapa) y Lista. El detalle se abre en un panel lateral.

type View = "hoy" | "pipeline" | "lista"
const VIEWS = [["hoy", Sun, "Hoy"], ["pipeline", Columns3, "Pipeline"], ["lista", List, "Lista"]] as const
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
const stageLabel = (s: DealStage) => DEAL_STAGES.find((x) => x.key === s)!.label
const originLabel = (o: string | null) => ORIGINS.find((x) => x.key === o)?.label ?? null

export function SalesHub({ data, offers, initialSale }: { data: SalesData; offers: CatalogOffer[]; initialSale: string | null }) {
  const router = useRouter()
  const [deals, setDeals] = useState(data.deals)
  const [seen, setSeen] = useState(data.deals)
  if (seen !== data.deals) { setSeen(data.deals); setDeals(data.deals) }
  const [view, setView] = useState<View>("hoy")
  const [q, setQ] = useState("")
  const [selectedId, setSelectedId] = useState<string | null>(initialSale)
  const [creating, setCreating] = useState(false)
  const [closing, setClosing] = useState<{ id: string; as: "ganada" | "perdida" } | null>(null)
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  const today = localDay()
  const find = q.trim() ? norm(q) : null
  const shown = deals.filter((d) => !find || norm([d.company, d.name, d.phone, d.giro, d.referred_by, d.need].filter(Boolean).join(" ")).includes(find))
  const open = deals.filter((d) => !isClosed(d.stage))
  const groups = useMemo(() => {
    const m = new Map<Bucket, Deal[]>()
    for (const d of deals) { const b = todayBucket(d, data.touches[d.id] ?? null, today); if (b) m.set(b, [...(m.get(b) ?? []), d]) }
    for (const list of m.values()) list.sort((a, b) => Number(b.value ?? 0) - Number(a.value ?? 0))
    return m
  }, [deals, data.touches, today])
  const repeated = useMemo(() => {
    const list = deals.filter((d) => !isClosed(d.stage))
    return list.filter((d, i) => list.some((o, j) => j > i && mayBeSame(d, o)))
  }, [deals])
  const pending = [...groups.values()].reduce((n, g) => n + g.length, 0)
  const selected = deals.find((d) => d.id === selectedId) ?? null
  const local = (id: string, p: Partial<Deal>) => setDeals((ds) => ds.map((d) => (d.id === id ? { ...d, ...p } : d)))

  function change(id: string, p: Partial<Deal>, run: () => Promise<{ deal: Deal; notice: string | null }>) {
    const prev = deals.find((d) => d.id === id)
    if (!prev) return
    local(id, p)
    setMessage(null)
    run().then((r) => { local(id, r.deal); if (r.notice) setMessage({ text: r.notice }) }).catch((e) => { local(id, prev); setMessage({ text: errText(e), bad: true }) })
  }
  function move(id: string, stage: DealStage) {
    const d = deals.find((x) => x.id === id)
    if (!d || d.stage === stage) return
    if (stage === "ganada" || stage === "perdida") return setClosing({ id, as: stage })
    change(id, { stage, stage_changed_at: new Date().toISOString() }, () => moveSale(id, stage))
  }
  const postpone = (id: string, days: number) => change(id, { follow_up_at: localDay(days), updated_at: new Date().toISOString() }, () => updateSale(id, { follow_up_at: localDay(days) }))

  const total = open.filter((d) => d.stage !== "diferida").reduce((s, d) => s + Number(d.value ?? 0), 0)
  const month = today.slice(0, 7)
  const won = deals.filter((d) => d.stage === "ganada" && d.stage_changed_at.startsWith(month))
  const tiles = [
    { label: "Para hoy", value: String(pending) },
    { label: "Abiertas", value: String(open.length) },
    { label: "En juego (sin diferidas)", value: money(total) },
    { label: "Ganadas este mes", value: won.length ? `${won.length} · ${money(won.reduce((s, d) => s + Number(d.value ?? 0), 0))}` : "0" },
  ]
  const closingDeal = closing && deals.find((d) => d.id === closing.id)

  return (
    <div className={cn("space-y-4 transition-[padding]", selected && "xl:pr-[540px]")}>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-xl border border-border bg-card px-4 py-3 min-w-0">
            <p className="text-[11px] text-muted-foreground truncate">{t.label}</p>
            <p className="text-xl font-semibold tabular-nums truncate">{t.value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40">
          {VIEWS.map(([k, Icon, label]) => (
            <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}
              className={cn("h-8 px-3 rounded-md text-sm inline-flex items-center gap-1.5", view === k ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              <Icon className="w-4 h-4" />{label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 h-9 px-3 rounded-lg border border-border bg-background flex-1 min-w-[180px] max-w-sm">
          <Search className="w-4 h-4 text-muted-foreground shrink-0" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar negocio, persona, teléfono…" className="flex-1 min-w-0 bg-transparent text-sm focus:outline-none" />
          {q && <button type="button" onClick={() => setQ("")} aria-label="Borrar búsqueda"><X className="w-3.5 h-3.5 text-muted-foreground" /></button>}
        </label>
        <Button size="sm" className="ml-auto" onClick={() => setCreating(true)}><Plus className="w-4 h-4" />Nueva venta</Button>
      </div>

      {data.warning && <p className="text-xs text-amber-600 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{data.warning}</p>}
      {repeated.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-400 flex flex-wrap items-center gap-x-2 gap-y-1"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />Posibles repetidas:
          {repeated.map((d) => <button key={d.id} type="button" onClick={() => setSelectedId(d.id)} className="underline underline-offset-2">{d.company || d.name}</button>)}</p>
      )}
      {message && (
        <div role="status" className={cn("rounded-lg border px-3 py-2 text-sm flex items-start gap-2", message.bad ? "border-red-300 text-red-700 dark:text-red-400" : "border-amber-300 text-amber-800 dark:text-amber-300")}>
          <span className="flex-1">{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label="Cerrar aviso"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Buscar siempre enseña todo lo que coincide, sin importar la vista. */}
      {view === "hoy" && !find ? (
        pending === 0 ? <Empty>Nada pendiente hoy.</Empty> : (
          <div className="space-y-5">
            {BUCKETS.filter((b) => groups.has(b.key)).map((b) => (
              <section key={b.key} className="space-y-2">
                <h2 className="text-sm font-semibold flex items-baseline gap-2"><span className="shrink-0">{b.label}</span><span className="text-xs font-normal text-muted-foreground tabular-nums">{groups.get(b.key)!.length}</span><span className="text-xs font-normal text-muted-foreground truncate">{b.hint}</span></h2>
                <div className="rounded-xl border border-border bg-card divide-y divide-border overflow-hidden">
                  {groups.get(b.key)!.map((d) => (
                    <TodayRow key={d.id} deal={d} touch={data.touches[d.id]} today={today} active={d.id === selectedId} canPostpone={b.key !== "cobrar"} onOpen={() => setSelectedId(d.id)} onPostpone={(n) => postpone(d.id, n)} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )
      ) : view === "pipeline" ? (
        <DndContext id="sales-board" sensors={sensors} onDragEnd={(e: DragEndEvent) => { if (e.over) move(String(e.active.id), String(e.over.id) as DealStage) }}>
          <div className="flex gap-3 overflow-x-auto pb-3 -mx-1 px-1">
            {DEAL_STAGES.map((s) => {
              const items = shown.filter((d) => d.stage === s.key)
              return (
                <Column key={s.key} stage={s.key} label={s.label} items={items}>
                  {items.slice(0, isClosed(s.key) && !find ? 15 : undefined).map((d) => <DealCard key={d.id} deal={d} touch={data.touches[d.id]} today={today} active={d.id === selectedId} onOpen={() => setSelectedId(d.id)} />)}
                </Column>
              )
            })}
          </div>
        </DndContext>
      ) : shown.length === 0 ? <Empty>No encontré ventas con «{q}».</Empty> : (
        <div className="rounded-xl border border-border bg-card overflow-x-auto">
          <table className="w-full text-sm min-w-[760px]">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr>{["Venta", "Etapa", "Monto", "Próximo paso", "Último mensaje", "Origen"].map((h) => <th key={h} className="text-left font-medium px-4 py-2.5">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((d) => (
                <tr key={d.id} onClick={() => setSelectedId(d.id)} className={cn("cursor-pointer hover:bg-muted/40", d.id === selectedId && "bg-primary/5")}>
                  <td className="px-4 py-2.5"><button type="button" className="font-medium text-left">{d.company || d.name}</button>{d.company && <span className="text-muted-foreground"> · {d.name}</span>}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap"><span className="inline-flex items-center gap-1.5"><span className={cn("w-2 h-2 rounded-full", STAGE_DOT[d.stage])} />{stageLabel(d.stage)}</span></td>
                  <td className="px-4 py-2.5 tabular-nums">{money(d.value)}</td>
                  <td className="px-4 py-2.5 max-w-[240px]"><NextStep deal={d} today={today} /></td>
                  <td className="px-4 py-2.5 text-muted-foreground whitespace-nowrap"><LastTouch touch={data.touches[d.id]} /></td>
                  <td className="px-4 py-2.5 text-muted-foreground">{originLabel(d.origin) ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <SalePanel key={selected.id} deal={selected} others={open.filter((d) => d.id !== selected.id)} quotes={data.quotes.filter((x) => x.deal_id === selected.id)} touch={data.touches[selected.id] ?? null} offers={offers}
          onClose={() => setSelectedId(null)} onMove={(s) => move(selected.id, s)} onDeal={(d) => local(selected.id, d)} onNotice={(text) => setMessage({ text })} onSelect={setSelectedId} />
      )}
      {creating && <NewSaleDialog onClose={() => setCreating(false)} onCreated={(r) => { setCreating(false); setSelectedId(r.id); if (r.existed) setMessage({ text: "Esa persona ya tenía una venta abierta: es esta." }); router.refresh() }} />}
      {closing?.as === "ganada" && closingDeal && <WinDialog deal={closingDeal} quotes={data.quotes.filter((x) => x.deal_id === closingDeal.id)} onClose={() => setClosing(null)}
        onDone={(r) => { setClosing(null); local(closingDeal.id, r.deal); setSelectedId(closingDeal.id); if (r.notice) setMessage({ text: r.notice }); router.refresh() }} />}
      {closing?.as === "perdida" && closingDeal && <LoseDialog deal={closingDeal} onClose={() => setClosing(null)}
        onDone={(r) => { setClosing(null); local(closingDeal.id, r.deal); if (r.notice) setMessage({ text: r.notice }); router.refresh() }} />}
    </div>
  )
}

const Empty = ({ children }: { children: React.ReactNode }) => <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">{children}</div>

function LastTouch({ touch }: { touch?: Touch | null }) {
  if (!touch) return <span>—</span>
  return <span title={touch.text ?? undefined} className={cn(touch.from === "ellos" && "text-foreground font-medium")}>{touch.from === "ellos" ? "Ellos" : "Nosotros"} · {ago(daysAgo(touch.at))}</span>
}

function NextStep({ deal: d, today }: { deal: Deal; today: string }) {
  if (!d.next_step && !d.follow_up_at) return <span className="text-muted-foreground">Sin próximo paso</span>
  return (
    <span className="flex items-center gap-1.5 min-w-0">
      {d.next_step && <span className="truncate">{d.next_step}</span>}
      {d.follow_up_at && <span className={cn("text-xs shrink-0", d.follow_up_at <= today && !isClosed(d.stage) ? "text-red-600 font-medium" : "text-muted-foreground")}>{dayLabel(d.follow_up_at)}</span>}
    </span>
  )
}

function TodayRow({ deal: d, touch, today, active, canPostpone, onOpen, onPostpone }: { deal: Deal; touch?: Touch; today: string; active: boolean; canPostpone: boolean; onOpen: () => void; onPostpone: (days: number) => void }) {
  const wa = waUrl(d.phone)
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 hover:bg-muted/40", active && "bg-primary/5")}>
      <button type="button" onClick={onOpen} className="flex-1 min-w-[220px] text-left space-y-0.5">
        <span className="flex items-center gap-2 min-w-0">
          <span className={cn("w-2 h-2 rounded-full shrink-0", STAGE_DOT[d.stage])} />
          <span className="text-sm font-medium truncate">{d.company || d.name}</span>
          <span className="text-xs text-muted-foreground shrink-0">{stageLabel(d.stage)}</span>
          {d.value != null && <span className="text-xs font-semibold tabular-nums shrink-0">{money(d.value)}</span>}
        </span>
        <span className="block text-xs text-muted-foreground truncate pl-4">
          {d.next_step ? <><b className="font-medium text-foreground">{d.next_step}</b>{d.follow_up_at && ` · ${dayLabel(d.follow_up_at)}`}</>
            : touch ? `${touch.from === "ellos" ? "Ellos" : "Nosotros"}, ${ago(daysAgo(touch.at))}${touch.text ? `: ${touch.text}` : ""}`
            : d.follow_up_at ? (d.follow_up_at < today ? `Venció el ${dayLabel(d.follow_up_at)}` : "Es hoy") : `En esta etapa desde ${ago(daysAgo(d.stage_changed_at))}`}
        </span>
      </button>
      <div className="flex items-center gap-1.5 text-xs">
        {wa && <a href={wa} target="_blank" rel="noreferrer" className="h-8 px-2.5 rounded-md border border-border inline-flex items-center gap-1.5 hover:bg-muted"><MessageCircle className="w-3.5 h-3.5" />Escribir</a>}
        {canPostpone && (
          <span className="inline-flex items-center rounded-md border border-border h-8 overflow-hidden" title="Volver a verla después">
            <CalendarClock className="w-3.5 h-3.5 mx-2 text-muted-foreground" />
            {([[1, "Mañana"], [3, "3 d"], [7, "1 sem"]] as const).map(([n, label]) => <button key={n} type="button" onClick={() => onPostpone(n)} className="h-full px-2 border-l border-border hover:bg-muted">{label}</button>)}
          </span>
        )}
      </div>
    </div>
  )
}

function Column({ stage, label, items, children }: { stage: DealStage; label: string; items: Deal[]; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage })
  const sum = items.reduce((s, d) => s + Number(d.value ?? 0), 0)
  return (
    <section ref={setNodeRef} className={cn("w-[260px] shrink-0 flex flex-col rounded-xl bg-muted/40 border border-border/60 transition-colors", isOver && "bg-primary/10 border-primary/40")}>
      <header className="flex items-center gap-2 px-3 pt-3 pb-2">
        <span className={cn("w-2 h-2 rounded-full", STAGE_DOT[stage])} />
        <span className="text-sm font-semibold truncate">{label}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{items.length}</span>
        {sum > 0 && <span className="text-xs text-muted-foreground tabular-nums ml-auto">{money(sum)}</span>}
      </header>
      <div className="flex-1 px-2 pb-2 space-y-2 min-h-[120px]">{children}</div>
    </section>
  )
}

function DealCard({ deal: d, touch, today, active, onOpen }: { deal: Deal; touch?: Touch; today: string; active: boolean; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: d.id })
  return (
    <button ref={setNodeRef} type="button" {...attributes} {...listeners} onClick={onOpen}
      style={transform ? { transform: `translate(${transform.x}px, ${transform.y}px)` } : undefined}
      className={cn("w-full text-left rounded-lg border bg-card p-3 space-y-1.5 shadow-sm hover:border-foreground/30 transition-colors touch-manipulation",
        active ? "border-primary ring-1 ring-primary" : "border-border", isDragging && "relative z-50 shadow-lg opacity-90")}>
      <span className="flex items-start gap-2">
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-medium leading-tight truncate">{d.company || d.name}</span>
          {d.company && <span className="block text-[11px] text-muted-foreground truncate">{d.name}</span>}
        </span>
        {d.value != null && <span className="text-xs font-semibold tabular-nums shrink-0">{money(d.value)}</span>}
      </span>
      <span className="block text-xs"><NextStep deal={d} today={today} /></span>
      {touch && <span className="block text-[11px] text-muted-foreground"><LastTouch touch={touch} /></span>}
    </button>
  )
}

function NewSaleDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (r: { id: string; existed: boolean }) => void }) {
  const [f, setF] = useState({ name: "", company: "", phone: "", origin: "", referred_by: "", need: "" })
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-md w-[calc(100vw-2rem)] grid-cols-1 [&>*]:min-w-0">
        <DialogTitle>Nueva venta</DialogTitle>
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); start(async () => { try { onCreated(await createSale(f)) } catch (err) { setError(errText(err)) } }) }}>
          <input value={f.name} onChange={set("name")} placeholder="Nombre *" aria-label="Nombre" className={input} autoFocus />
          <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
            <input value={f.phone} onChange={set("phone")} placeholder="Teléfono" aria-label="Teléfono" inputMode="tel" className={input} />
            <input value={f.company} onChange={set("company")} placeholder="Negocio" aria-label="Negocio" className={input} />
            <select value={f.origin} onChange={set("origin")} aria-label="Origen" className={input}><option value="">¿Cómo llegó?</option>{ORIGINS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
            {f.origin === "recomendacion" && <input value={f.referred_by} onChange={set("referred_by")} placeholder="¿Quién recomendó?" aria-label="Quién recomendó" className={input} />}
          </div>
          <input value={f.need} onChange={set("need")} placeholder="Qué necesita" aria-label="Qué necesita" className={input} />
          {error && <p className="text-xs text-red-600">{error}</p>}
          <p className="text-xs text-muted-foreground">Solo el nombre es obligatorio; lo demás se completa después.</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="h-9 px-3 text-sm text-muted-foreground hover:text-foreground">Cancelar</button>
            <Button size="sm" type="submit" disabled={pending || !f.name.trim()}>{pending && <Loader2 className="w-4 h-4 animate-spin" />}Crear</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
