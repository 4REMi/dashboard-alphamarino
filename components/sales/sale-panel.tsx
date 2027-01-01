"use client"

import { useCallback, useEffect, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { ExternalLink, FileText, Loader2, Mail, Merge, MessageCircle, Phone, Plus, Presentation, Sparkles, Split, Trash2, Undo2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { AutoTextarea } from "@/components/ui/auto-textarea"
import { addSaleQuote, getSaleDetail, mergeSales, separateSaleQuote, undoSaleEvent, updateSale, type SaleFields } from "@/lib/actions/sales"
import { deleteQuoteLead, generateQuoteProposal, updateQuoteLead } from "@/lib/actions/quotes"
import type { QuotePatch } from "@/lib/quotes/server"
import { hasTemplate, PROPOSAL_TYPES, QUOTE_STATUS, type QuoteLead, type QuoteStatus } from "@/lib/quotes/core"
import { DEAL_STAGES, daysAgo, FACT_FIELDS, missingToQuote, ORIGINS, type DealStage, type Touch } from "@/lib/sales/core"
import type { Deal } from "@/lib/sales/sync"
import { mayBeSame } from "@/lib/inbox/names"
import { cn } from "@/lib/utils"
import { DepositDialog, PaymentDialog } from "@/components/sales/close-dialogs"
import { ago, dayLabel, errText, input, localDay, money, STAGE_DOT, waUrl, type CatalogOffer } from "@/components/sales/shared"

type Detail = Awaited<ReturnType<typeof getSaleDetail>>
const FIELD_LABEL: Record<string, string> = {
  creada: "Venta creada", unida: "Se unió con", stage: "Etapa", value: "Monto", next_step: "Próximo paso", follow_up_at: "Fecha", lost_reason: "Motivo", company: "Negocio", name: "Contacto", phone: "Teléfono", email: "Correo",
  origin: "Origen", referred_by: "Recomendó", giro: "Giro", need: "Qué necesita", budget: "Presupuesto", socials: "Redes", website: "Sitio web", business_size: "Tamaño", notes: "Notas", customer_id: "Cliente", project_id: "Proyecto",
}
const FACTS: [keyof SaleFields, string][] = [["company", "Negocio"], ["name", "Contacto"], ["phone", "Teléfono"], ["email", "Correo"], ["giro", "Giro"], ["budget", "Presupuesto"], ["socials", "Redes"], ["website", "Sitio web"], ["business_size", "Tamaño"]]
const VIA: Record<string, string> = { ghl: "GHL", dashboard: "", extension: "extensión", arturo: "Arturo", mcp: "Claude", carga: "carga inicial" }
const UNDOABLE = new Set<string>([...FACT_FIELDS, "next_step", "follow_up_at"])
const Title = ({ children }: { children: React.ReactNode }) => <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{children}</p>

// Se guarda al salir del campo. key con el valor: si cambia por fuera, se actualiza.
function Field({ label, value, onSave, source, area }: { label: string; value: string | null; onSave: (v: string) => void; source?: string; area?: boolean }) {
  const props = { defaultValue: value ?? "", placeholder: "—", onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (e.target.value.trim() !== (value ?? "")) onSave(e.target.value) } }
  return (
    <label className={cn("block space-y-0.5 min-w-0", area && "col-span-2")}>
      <span className="text-[11px] text-muted-foreground flex items-center gap-1">{label}{source === "ia" && <span className="text-violet-600" title="Lo guardó la IA; lo que escribas aquí manda">· IA</span>}</span>
      {area ? <textarea key={value ?? ""} rows={2} {...props} className={cn(input, "resize-y")} /> : <input key={value ?? ""} {...props} className={input} />}
    </label>
  )
}

export function SalePanel({ deal, others, quotes, touch, offers, onClose, onMove, onDeal, onNotice, onSelect }: {
  deal: Deal; others: Deal[]; quotes: QuoteLead[]; touch: Touch | null; offers: CatalogOffer[]
  onClose: () => void; onMove: (s: DealStage) => void; onDeal: (d: Deal) => void; onNotice: (t: string) => void; onSelect: (id: string) => void
}) {
  const router = useRouter()
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, start] = useTransition()
  const [dialog, setDialog] = useState<"anticipo" | "pago" | null>(null)
  const load = useCallback(() => getSaleDetail(deal.id).then(setDetail).catch((e) => setError(errText(e))), [deal.id])
  // updated_at cambia con cada guardado: el historial se vuelve a leer.
  useEffect(() => { void load() }, [load, deal.updated_at])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[role=dialog]")) onClose() }
    window.addEventListener("keydown", esc)
    return () => window.removeEventListener("keydown", esc)
  }, [onClose])

  const run = (fn: () => Promise<void>) => { setError(null); start(async () => { try { await fn() } catch (e) { setError(errText(e)) } }) }
  const save = (patch: SaleFields) => run(async () => { const r = await updateSale(deal.id, patch); onDeal(r.deal); if (r.notice) onNotice(r.notice); if ("value" in patch) router.refresh() })
  const open = deal.stage !== "ganada" && deal.stage !== "perdida"
  const alike = open ? others.filter((o) => mayBeSame(deal, o)) : []
  const saleName = (o: Deal) => [o.company || o.name, o.company && o.name].filter(Boolean).join(" · ")
  function merge(o: Deal) {
    if (!confirm(`¿Unir con «${saleName(o)}»? Queda una sola venta con las cotizaciones, chats y datos de las dos. No se puede deshacer.`)) return
    run(async () => { const r = await mergeSales(deal.id, o.id); router.refresh(); if (r.notice) onNotice(r.notice); if (r.deal.id === deal.id) onDeal(r.deal); else onSelect(r.deal.id) })
  }
  const wa = waUrl(deal.phone)
  const paid = (detail?.payments ?? []).filter((p) => p.currency === "MXN").reduce((s, p) => s + Number(p.original_amount ?? 0), 0)
  const paidUsd = (detail?.payments ?? []).filter((p) => p.currency !== "MXN").reduce((s, p) => s + Number(p.original_amount ?? p.amount), 0)
  const chip = "h-8 px-2.5 rounded-md border border-border text-xs inline-flex items-center gap-1.5 hover:bg-muted"

  return (
    <aside aria-label={`Venta ${deal.company || deal.name}`} className="fixed inset-0 sm:inset-auto sm:right-0 sm:top-0 sm:bottom-0 sm:w-[520px] z-40 bg-background border-l border-border shadow-2xl flex flex-col">
      <header className="px-5 pt-4 pb-3 border-b border-border space-y-3">
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-semibold leading-tight truncate">{deal.company || deal.name}</h2>
            <p className="text-xs text-muted-foreground truncate">{[deal.company && deal.name, ORIGINS.find((o) => o.key === deal.origin)?.label, deal.referred_by && `por ${deal.referred_by}`, `llegó ${ago(daysAgo(deal.created_at))}`].filter(Boolean).join(" · ")}</p>
          </div>
          <span className="text-lg font-semibold tabular-nums">{money(deal.value)}</span>
          <button type="button" onClick={onClose} className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted" aria-label="Cerrar"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {wa && <a href={wa} target="_blank" rel="noreferrer" className={chip}><MessageCircle className="w-3.5 h-3.5" />WhatsApp</a>}
          {deal.phone && <a href={`tel:${deal.phone}`} className={chip}><Phone className="w-3.5 h-3.5" />Llamar</a>}
          {deal.email && <a href={`mailto:${deal.email}`} className={chip}><Mail className="w-3.5 h-3.5" />Correo</a>}
          {detail?.ghlUrl && <a href={detail.ghlUrl} target="_blank" rel="noreferrer" className={chip}><ExternalLink className="w-3.5 h-3.5" />GHL</a>}
        </div>
        <select value={deal.stage} onChange={(e) => onMove(e.target.value as DealStage)} aria-label="Etapa" className={cn(input, "font-medium")}>
          {DEAL_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        {touch && <p className="text-xs text-muted-foreground line-clamp-2"><b className="font-medium text-foreground">{touch.from === "ellos" ? "Ellos escribieron" : "Nosotros escribimos"} {ago(daysAgo(touch.at))}</b>{touch.text && `: ${touch.text}`}</p>}
      </header>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
        {alike.length > 0 && (
          <section className="rounded-xl border border-amber-300 dark:border-amber-900 p-3 space-y-2">
            <p className="text-sm font-medium">¿Es la misma persona?</p>
            {alike.map((o) => (
              <div key={o.id} className="flex items-center gap-2 text-sm">
                <button type="button" onClick={() => onSelect(o.id)} className="flex-1 min-w-0 truncate text-left hover:underline">{saleName(o)}</button>
                <span className="text-xs text-muted-foreground shrink-0">{DEAL_STAGES.find((s) => s.key === o.stage)?.label}</span>
                <Button size="sm" variant="outline" disabled={saving} onClick={() => merge(o)}><Merge className="w-4 h-4" />Unir</Button>
              </div>
            ))}
          </section>
        )}
        {deal.stage !== "ganada" && deal.stage !== "perdida" && (
          <section className="space-y-2">
            <Title>Próximo paso</Title>
            <div className="grid grid-cols-[1fr_145px] gap-2 [&>*]:min-w-0">
              <input key={deal.next_step ?? ""} defaultValue={deal.next_step ?? ""} placeholder="Qué sigue con esta persona" aria-label="Próximo paso" className={input}
                onBlur={(e) => { if (e.target.value.trim() !== (deal.next_step ?? "")) save({ next_step: e.target.value }) }} />
              <input type="date" key={`d-${deal.follow_up_at}`} defaultValue={deal.follow_up_at ?? ""} aria-label="Fecha del próximo paso" onBlur={(e) => { if (e.target.value !== (deal.follow_up_at ?? "")) save({ follow_up_at: e.target.value || null }) }} className={input} />
            </div>
            <div className="flex gap-1.5">
              {([[0, "Hoy"], [1, "Mañana"], [3, "En 3 días"], [7, "En 1 semana"]] as const).map(([n, label]) => <button key={n} type="button" onClick={() => save({ follow_up_at: localDay(n) })} className="h-7 px-2.5 rounded-full border border-border text-xs hover:bg-muted">{label}</button>)}
            </div>
          </section>
        )}

        {deal.stage === "ganada" && (
          <section className="rounded-xl border border-emerald-300 dark:border-emerald-900 p-4 space-y-3">
            <Title>Cobro</Title>
            {!detail ? <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /> : !deal.project_id ? (
              <div className="flex items-center gap-3"><p className="text-sm flex-1">Falta el anticipo. Al registrarlo se crean el cliente y el proyecto.</p><Button size="sm" onClick={() => setDialog("anticipo")}>Registrar anticipo</Button></div>
            ) : (
              <>
                <p className="text-sm">{detail.customer && <Link href={`/customers/${detail.customer.id}`} className="underline underline-offset-2">{detail.customer.name}</Link>}{detail.customer && detail.project && " · "}{detail.project && <Link href={`/projects/${detail.project.id}`} className="underline underline-offset-2">{detail.project.name}</Link>}</p>
                {detail.payments.length > 0 && <ul className="text-sm divide-y divide-border">{detail.payments.map((p) => <li key={p.id} className="flex gap-2 py-1.5"><span className="text-muted-foreground w-16 shrink-0">{dayLabel(p.date)}</span><span className="flex-1 truncate">{p.description}</span><span className="tabular-nums">{money(p.original_amount ?? p.amount, p.currency)}</span></li>)}</ul>}
                <div className="flex items-center gap-3">
                  <p className="text-sm flex-1">{detail.payments.length === 0 ? "Sin pagos registrados." : deal.value == null ? `Pagado ${money(paid)}` : paid >= Number(deal.value) ? "Pagado completo." : <>Pagado {money(paid)} · <b>falta {money(Number(deal.value) - paid)}</b></>}{paidUsd > 0 && ` Además, ${money(paidUsd, "USD")}.`}</p>
                  <Button size="sm" variant="outline" onClick={() => setDialog("pago")}>Registrar pago</Button>
                </div>
              </>
            )}
          </section>
        )}
        {deal.stage === "perdida" && <section className="grid grid-cols-2"><Field area label="Motivo" value={deal.lost_reason} onSave={(v) => save({ lost_reason: v })} /></section>}

        <section className="space-y-2">
          <div className="flex items-center"><span className="flex-1"><Title>Cotizaciones</Title></span>
            <button type="button" disabled={saving} onClick={() => run(async () => { await addSaleQuote(deal.id); router.refresh() })} className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"><Plus className="w-3.5 h-3.5" />Agregar</button>
          </div>
          {quotes.length === 0 && (
            <label className="flex items-center gap-2 text-sm text-muted-foreground">Sin cotización. Monto estimado
              <input type="number" min={0} key={`v-${deal.value}`} defaultValue={deal.value ?? ""} aria-label="Monto estimado" onBlur={(e) => { const v = e.target.value === "" ? null : Number(e.target.value); if (v !== (deal.value == null ? null : Number(deal.value))) save({ value: v }) }} className={cn(input, "w-32 tabular-nums")} />
            </label>
          )}
          {quotes.map((q) => <Quote key={q.id} quote={q} deal={deal} offers={offers} alone={quotes.length === 1} onNotice={onNotice} onSeparated={(id) => { router.refresh(); onNotice("Quedó en su propia venta."); onSelect(id) }} />)}
        </section>

        <section className="space-y-2">
          <Title>Datos</Title>
          <div className="grid grid-cols-2 gap-2">
            <Field area label="Qué necesita" value={deal.need} source={deal.field_sources?.need} onSave={(v) => save({ need: v })} />
            {FACTS.map(([k, label]) => <Field key={k} label={label} value={deal[k] as string | null} source={deal.field_sources?.[k as "company"]} onSave={(v) => save({ [k]: v })} />)}
            <label className="block space-y-0.5"><span className="text-[11px] text-muted-foreground">Cómo llegó</span>
              <select value={deal.origin ?? ""} onChange={(e) => save({ origin: e.target.value || null })} className={input}><option value="">—</option>{ORIGINS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select></label>
            {deal.origin === "recomendacion" && <Field label="Quién recomendó" value={deal.referred_by} onSave={(v) => save({ referred_by: v })} />}
          </div>
        </section>

        <section className="space-y-1.5">
          <Title>Notas</Title>
          <Notes key={deal.notes ?? ""} value={deal.notes ?? ""} onSave={(notes) => save({ notes })} />
        </section>

        {open && others.length > 0 && (
          <label className="block space-y-1.5">
            <Title>¿Está repetida?</Title>
            <select value="" disabled={saving} aria-label="Unir con otra venta" className={input} onChange={(e) => { const o = others.find((x) => x.id === e.target.value); if (o) merge(o) }}>
              <option value="">Unir con otra venta…</option>
              {others.map((o) => <option key={o.id} value={o.id}>{saleName(o)}</option>)}
            </select>
          </label>
        )}

        <section className="space-y-1.5">
          <Title>Historial</Title>
          {!detail ? <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /> : (
            <ol className="space-y-1.5 text-xs">
              {detail.events.filter((e) => FIELD_LABEL[e.field]).map((e) => (
                <li key={e.id} className={cn("flex gap-2", e.undone_at && "opacity-50")}>
                  <span className="flex-1 min-w-0 break-words"><b className="font-medium">{FIELD_LABEL[e.field]}</b>{describe(e.field, e.new_value)}{e.undone_at ? " (deshecho)" : ""}
                    <span className="text-muted-foreground"> · {e.actor === "ia" ? "IA" : e.who ?? (e.actor === "sistema" ? "automático" : "alguien")}{VIA[e.via] ? ` en ${VIA[e.via]}` : ""}</span></span>
                  {e.actor === "ia" && !e.undone_at && UNDOABLE.has(e.field) && <button type="button" onClick={() => run(async () => { const r = await undoSaleEvent(e.id); onDeal(r.deal); await load() })} className="text-violet-600 hover:underline inline-flex items-center gap-0.5 shrink-0"><Undo2 className="w-3 h-3" />Deshacer</button>}
                  <span className="text-muted-foreground shrink-0">{new Date(e.created_at).toLocaleDateString("es-MX", { day: "numeric", month: "short" })}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
      <footer role="status" className={cn("px-5 py-2 border-t border-border text-xs min-h-9", error ? "text-red-600" : "text-muted-foreground")}>{error ?? (saving ? "Guardando…" : "Los cambios se guardan solos.")}</footer>

      {dialog === "anticipo" && <DepositDialog deal={deal} onClose={() => setDialog(null)} onDone={(d, text) => { setDialog(null); onDeal(d); onNotice(text); void load() }} />}
      {dialog === "pago" && <PaymentDialog deal={deal} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void load() }} />}
    </aside>
  )
}

function describe(field: string, v: string | null): string {
  if (field === "customer_id" || field === "project_id") return v ? " ligado" : " desligado"
  if (v == null) return ": se quitó"
  if (field === "stage" || field === "creada") return `: ${DEAL_STAGES.find((s) => s.key === v)?.label ?? v}`
  if (field === "value") return `: ${money(Number(v))}`
  if (field === "follow_up_at") return `: ${dayLabel(v)}`
  if (field === "origin") return `: ${ORIGINS.find((o) => o.key === v)?.label ?? v}`
  return `: ${v.length > 140 ? `${v.slice(0, 140)}…` : v}`
}

function Notes({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value)
  return <AutoTextarea rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text.trim() !== value) onSave(text) }} placeholder="Lo que platicaron, objeciones…" aria-label="Notas" className={cn(input, "resize-none")} />
}

const QUOTE_STAGES: [QuoteStatus, string][] = [["lista", "Por cotizar"], ["generada", "Lista"], ["enviada", "Enviada"], ["perdida", "Descartada"]]

function Quote({ quote: q, deal, offers, alone, onNotice, onSeparated }: { quote: QuoteLead; deal: Deal; offers: CatalogOffer[]; alone: boolean; onNotice: (t: string) => void; onSeparated: (id: string) => void }) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, start] = useTransition()
  const run = (fn: () => Promise<void>) => { setError(null); start(async () => { try { await fn(); router.refresh() } catch (e) { setError(errText(e)) } }) }
  const save = (patch: QuotePatch) => run(() => updateQuoteLead(q.id, patch))
  const template = hasTemplate(q.proposal_type)
  const offerName = !template && q.proposal_type ? q.proposal_type.replace(/^otra:/, "") : ""
  const inCatalog = offers.find((o) => o.name === offerName)
  const listPrice = PROPOSAL_TYPES.find((p) => p.key === q.proposal_type)?.defaultPrice ?? (inCatalog?.currency !== "USD" ? inCatalog?.price : null) ?? null
  const missing = missingToQuote(deal, q)
  const categories = [...new Set(offers.map((o) => o.category))]

  // El precio del catálogo entra solo si no se había negociado otro.
  function pickType(v: string) {
    const t = PROPOSAL_TYPES.find((p) => p.key === v)
    const o = offers.find((x) => `otra:${x.name}` === v)
    const price = t?.defaultPrice ?? (o && o.currency !== "USD" ? o.price : null)
    save({ proposal_type: v || null, ...(o ? { offer: o.name } : {}), ...(price != null && (q.price == null || q.price === listPrice) ? { price: Number(price) } : {}) })
  }

  return (
    <div className={cn("rounded-xl border border-border p-3 space-y-2.5", q.status === "perdida" && "opacity-60")}>
      <div className="grid grid-cols-[1fr_120px] gap-2 [&>*]:min-w-0">
        <select value={q.proposal_type ?? ""} onChange={(e) => pickType(e.target.value)} aria-label="Qué se cotiza" className={input}>
          <option value="">Qué se cotiza…</option>
          <optgroup label="Con plantilla">{PROPOSAL_TYPES.map((p) => <option key={p.key} value={p.key}>{p.label} · {money(p.defaultPrice)}</option>)}</optgroup>
          {offerName && !inCatalog && <option value={q.proposal_type!}>{offerName}</option>}
          {categories.map((c) => <optgroup key={c} label={c}>{offers.filter((o) => o.category === c).map((o) => <option key={o.id} value={`otra:${o.name}`}>{o.name}{o.price != null ? ` · ${money(o.price, o.currency === "USD" ? "USD" : "")}` : ""}</option>)}</optgroup>)}
        </select>
        <input type="number" min={0} key={`p-${q.price}`} defaultValue={q.price ?? ""} placeholder="Precio MXN" aria-label="Precio" onBlur={(e) => { const v = e.target.value === "" ? null : Number(e.target.value); if (v !== q.price) save({ price: v }) }} className={cn(input, "tabular-nums")} />
      </div>
      <div className="flex flex-wrap gap-1">
        {q.status === "ganada" || q.status === "generando" || q.status === "error"
          ? <span className={cn("h-7 px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 bg-muted")}><span className={cn("w-2 h-2 rounded-full", q.status === "ganada" ? STAGE_DOT.ganada : "bg-amber-500")} />{QUOTE_STATUS.find((s) => s.key === q.status)?.label}</span>
          : QUOTE_STAGES.map(([s, label]) => { const on = (q.status === "nuevo" ? "lista" : q.status) === s; return <button key={s} type="button" aria-pressed={on} disabled={busy} onClick={() => !on && save({ status: s })} className={cn("h-7 px-2.5 rounded-full text-xs font-medium border", on ? "bg-foreground text-background border-foreground" : "border-border text-muted-foreground hover:text-foreground")}>{label}</button> })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {template && <Button size="sm" variant="outline" disabled={busy || missing.length > 0} onClick={() => run(async () => { await generateQuoteProposal(q.id); onNotice("Make está armando la propuesta: el PDF aparece aquí en 1 a 3 minutos (recarga para verlo).") })}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}{q.proposal_pdf_url ? "Generar de nuevo" : "Generar propuesta"}</Button>}
        {q.proposal_pdf_url && <a href={q.proposal_pdf_url} target="_blank" rel="noreferrer" className="text-sm inline-flex items-center gap-1 hover:underline"><FileText className="w-4 h-4 text-red-500" />PDF</a>}
        {q.proposal_slides_url && <a href={q.proposal_slides_url} target="_blank" rel="noreferrer" className="text-sm inline-flex items-center gap-1 hover:underline"><Presentation className="w-4 h-4 text-amber-500" />Slides</a>}
        {missing.length > 0 && q.status !== "enviada" && q.status !== "ganada" && q.status !== "perdida" && <span className="text-xs text-amber-600">Falta {missing.join(", ")}</span>}
      </div>
      {(error || q.last_error) && <p className="text-xs text-red-600">{error ?? q.last_error}</p>}
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Más</summary>
        <div className="space-y-2 pt-2">
          <input key={`f-${q.proposal_pdf_url}`} defaultValue={q.proposal_pdf_url ?? ""} placeholder="Link del PDF" aria-label="Link del PDF" onBlur={(e) => { if (e.target.value !== (q.proposal_pdf_url ?? "")) save({ proposal_pdf_url: e.target.value }) }} className={input} />
          <input key={`s-${q.proposal_slides_url}`} defaultValue={q.proposal_slides_url ?? ""} placeholder="Link de Slides" aria-label="Link de Slides" onBlur={(e) => { if (e.target.value !== (q.proposal_slides_url ?? "")) save({ proposal_slides_url: e.target.value }) }} className={input} />
          {q.ai_summary && <p className="whitespace-pre-line text-muted-foreground">{q.ai_summary}</p>}
          {q.form_answers && <p className="whitespace-pre-line text-muted-foreground">{q.form_answers}</p>}
          {q.notes && <p className="whitespace-pre-line text-muted-foreground">{q.notes}</p>}
          <div className="flex gap-4">
            {!alone && <button type="button" disabled={busy} onClick={() => run(async () => { onSeparated(await separateSaleQuote(q.id)) })} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"><Split className="w-3.5 h-3.5" />Es de otro negocio: separar</button>}
            <button type="button" disabled={busy} onClick={() => { if (confirm("¿Eliminar esta cotización? No se puede recuperar.")) run(() => deleteQuoteLead(q.id)) }} className="inline-flex items-center gap-1 text-muted-foreground hover:text-destructive"><Trash2 className="w-3.5 h-3.5" />Eliminar</button>
          </div>
        </div>
      </details>
    </div>
  )
}
