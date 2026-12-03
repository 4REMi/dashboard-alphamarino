"use client"

import { useEffect, useMemo, useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import type { PaidMediaCycle } from "@/lib/types"
import { updateCycleManualMetrics } from "@/lib/actions/projects"
import { formatCycleRange, cn } from "@/lib/utils"
import { TriangleAlert, X } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { CycleReviewModal } from "./cycle-review-modal"
import { CycleRepairModal } from "./cycle-repair-modal"
import { ChannelSummaryEditor, channelTotals, draftsToRows, initialDrafts, type ChannelDraft } from "./channel-summary-editor"

interface Props {
  projectId: string
  cycles: PaidMediaCycle[]
  canEdit: boolean
  // Miembros del proyecto (y admins) pueden reparar ciclos mal capturados.
  canRepair?: boolean
  // Ciclo en el que está posicionada la página (?ciclo=…). Elegir otro mueve
  // toda la página a ese ciclo: alcance del servicio, Creative Tracker y anuncios.
  viewCycleId?: string | null
  // Entregables incompletos por ciclo pasado (id de ciclo → pendientes).
  pendingByCycle?: Record<string, { items: number; units: number }>
}

// Un color por ciclo (en orden cronológico) para distinguirlos en el calendario.
const CYCLE_COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444", "#06b6d4", "#ec4899", "#84cc16"]
const WEEKDAYS = ["L", "M", "M", "J", "V", "S", "D"]
const MENU_W = 320

const pad = (n: number) => String(n).padStart(2, "0")
const isoDate = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`

function durationDays(start: string, end: string): number {
  const [ys, ms, ds] = start.split("-").map(Number)
  const [ye, me, de] = end.split("-").map(Number)
  return Math.round((Date.UTC(ye, me - 1, de) - Date.UTC(ys, ms - 1, ds)) / 86_400_000) + 1
}

function fmtMoney(v: number | null) {
  return v === null ? "—" : `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
}

type Menu = { cycleId: string; x: number; y: number; pinned: boolean }

/**
 * Historial de ciclos como calendario. Pasar el cursor (o tocar) los días de un
 * ciclo resalta el ciclo completo y abre su menú: colocarse en él («Ver este
 * ciclo»), sus métricas y, para el equipo, editar el resumen o el repaso.
 */
export function PaidMediaCycleHistory({ projectId, cycles, canEdit, canRepair, viewCycleId = null, pendingByCycle = {} }: Props) {
  const router = useRouter()
  const [repairing, setRepairing] = useState(false)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [editing, setEditing] = useState<PaidMediaCycle | null>(null)
  const [review, setReview] = useState<{ cycleId: string; mode: "pending" | "edit" } | null>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const viewing = cycles.find((c) => c.id === viewCycleId) ?? null
  const active = cycles.find((c) => c.is_active) ?? null
  const shownId = viewing?.id ?? active?.id ?? null
  const goToCycle = (id: string) => { setMenu(null); router.push(`?ciclo=${id}`, { scroll: false }) }

  const today = new Date()
  const todayIso = isoDate(today.getFullYear(), today.getMonth(), today.getDate())

  const ordered = useMemo(() => [...cycles].sort((a, b) => (a.start_date < b.start_date ? -1 : 1)), [cycles])
  const colorById = useMemo(() => new Map(ordered.map((c, i) => [c.id, CYCLE_COLORS[i % CYCLE_COLORS.length]])), [ordered])

  // 12 meses terminando en el mes actual, o en el mes en que termina el ciclo más tardío.
  const months = useMemo(() => {
    const latestEnd = ordered.reduce((max, c) => (c.end_date > max ? c.end_date : max), todayIso)
    const [ly, lm] = latestEnd.split("-").map(Number)
    return Array.from({ length: 12 }, (_, i) => {
      const d = new Date(ly, lm - 1 - (11 - i), 1)
      return { year: d.getFullYear(), month: d.getMonth() }
    })
  }, [ordered, todayIso])

  // Si dos ciclos se traslapan un día, gana el que empezó después.
  const cycleForDay = (iso: string) => {
    let hit: PaidMediaCycle | null = null
    for (const c of ordered) if (c.start_date <= iso && iso <= c.end_date) hit = c
    return hit
  }

  // Menú: hover lo abre (y se cierra al salir, con un respiro para alcanzar el menú);
  // clic/toque lo deja fijo. Esc, clic fuera o desplazar la página lo cierran.
  const cancelClose = () => { if (closeTimer.current) clearTimeout(closeTimer.current) }
  const scheduleClose = () => {
    cancelClose()
    closeTimer.current = setTimeout(() => setMenu((m) => (m && !m.pinned ? null : m)), 180)
  }
  function anchor(el: HTMLElement) {
    const r = el.getBoundingClientRect()
    const x = Math.min(Math.max(8, r.left + r.width / 2 - MENU_W / 2), window.innerWidth - MENU_W - 8)
    const below = r.bottom + 8
    const y = below + 340 > window.innerHeight ? Math.max(8, r.top - 8 - 340) : below
    return { x, y }
  }
  function openFor(cycleId: string, el: HTMLElement, pinned: boolean) {
    cancelClose()
    const pos = anchor(el)
    setMenu((m) => {
      // Con un menú fijo abierto, pasar el cursor por otro ciclo no lo reemplaza.
      if (m?.pinned && !pinned && m.cycleId !== cycleId) return m
      const keepPinned = !!m && m.pinned && m.cycleId === cycleId
      return { cycleId, ...pos, pinned: pinned || keepPinned }
    })
  }
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null) }
    const onScroll = () => setMenu(null)
    window.addEventListener("keydown", onKey)
    window.addEventListener("scroll", onScroll, { passive: true, capture: true })
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("scroll", onScroll, { capture: true }) }
  }, [menu])
  useEffect(() => () => cancelClose(), [])

  if (cycles.length === 0) return null
  // Ciclos pasados con entregables incompletos, del más reciente al más viejo.
  const pending = [...ordered].reverse().filter((c) => (pendingByCycle[c.id]?.units ?? 0) > 0)
  const menuCycle = menu ? cycles.find((c) => c.id === menu.cycleId) ?? null : null
  const highlightId = menu?.cycleId ?? null

  return (
    <div id="historial-ciclos" className="scroll-mt-4 rounded-xl border border-border bg-card">
      <div className="px-5 py-4 border-b border-border flex items-start gap-3">
        <div className="flex-1">
          <h3 className="font-semibold text-sm text-foreground">Historial de Ciclos</h3>
          <p className="text-xs text-muted-foreground">Pasa el cursor o toca los días de un ciclo para ver sus métricas y colocarte en él.</p>
          {viewing && !viewing.is_active && (
            <p className="mt-2 inline-flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-2.5 py-1 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              Viendo el ciclo <b className="font-semibold">{formatCycleRange(viewing.start_date, viewing.end_date)}</b>
              {active && <button onClick={() => goToCycle(active.id)} className="font-semibold underline-offset-2 hover:underline">Volver al ciclo activo</button>}
            </p>
          )}
        </div>
        {pending.length > 0 && (
          <div role="status" className="max-w-xl rounded-lg bg-red-50 px-3.5 py-2.5 text-xs text-red-900 dark:bg-red-950/40 dark:text-red-200">
            <p className="flex items-center gap-1.5 font-semibold">
              <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
              Faltan entregables en {pending.length === 1 ? "1 ciclo pasado" : `${pending.length} ciclos pasados`}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {pending.slice(0, 4).map((c) => {
                const p = pendingByCycle[c.id]!
                const isHere = c.id === shownId
                return (
                  <button key={c.id} onClick={() => goToCycle(c.id)} disabled={isHere}
                    title={isHere ? "Ya estás viendo este ciclo: complétalo en «Alcance del servicio»" : "Colocarse en este ciclo para completar sus entregables"}
                    className="inline-flex items-center gap-1.5 rounded-md bg-white/80 px-2 py-1 font-medium text-red-900 hover:bg-white disabled:cursor-default disabled:opacity-70 dark:bg-red-900/40 dark:text-red-100 dark:hover:bg-red-900/60">
                    <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: colorById.get(c.id) }} />
                    {formatCycleRange(c.start_date, c.end_date)} · {p.units} pendiente{p.units === 1 ? "" : "s"}{isHere ? " · viendo" : ""}
                  </button>
                )
              })}
              {pending.length > 4 && <span className="self-center text-red-800/80 dark:text-red-200/80">y {pending.length - 4} más</span>}
            </div>
          </div>
        )}
        {canRepair && (
          <button onClick={() => setRepairing(true)} className="text-xs text-muted-foreground hover:text-foreground border border-border rounded-md px-2.5 py-1">
            Reparar ciclos
          </button>
        )}
        {repairing && <CycleRepairModal projectId={projectId} onClose={() => setRepairing(false)} />}
      </div>

      <div className="p-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-x-5 gap-y-4">
        {months.map(({ year, month }) => {
          const daysInMonth = new Date(year, month + 1, 0).getDate()
          const leading = (new Date(year, month, 1).getDay() + 6) % 7 // lunes primero
          const label = new Date(year, month, 1).toLocaleDateString("es-MX", { month: "short", year: "numeric" })
          return (
            <div key={`${year}-${month}`}>
              <p className="text-[11px] font-semibold text-foreground capitalize mb-1.5">{label}</p>
              <div className="grid grid-cols-7 gap-[3px] w-fit">
                {WEEKDAYS.map((w, i) => (
                  <span key={i} className="w-3.5 text-center text-[8px] text-muted-foreground/70">{w}</span>
                ))}
                {Array.from({ length: leading }, (_, i) => <span key={`pad-${i}`} className="w-3.5 h-3.5" />)}
                {Array.from({ length: daysInMonth }, (_, i) => {
                  const iso = isoDate(year, month, i + 1)
                  const cycle = cycleForDay(iso)
                  if (!cycle) {
                    return <span key={iso} className={cn("w-3.5 h-3.5 rounded-[3px] bg-muted", iso === todayIso && "ring-1 ring-offset-1 ring-foreground/60")} />
                  }
                  const color = colorById.get(cycle.id)
                  const dim = highlightId ? highlightId !== cycle.id : shownId !== null && shownId !== cycle.id && !cycle.is_active
                  const label = `${formatCycleRange(cycle.start_date, cycle.end_date)}${cycle.is_active ? " · activo" : ""}`
                  return (
                    <button
                      key={iso}
                      type="button"
                      // Solo el primer día de cada ciclo entra al orden de tabulación (accesible sin 365 paradas).
                      tabIndex={iso === cycle.start_date ? 0 : -1}
                      aria-label={`Ciclo ${label}`}
                      onMouseEnter={(e) => openFor(cycle.id, e.currentTarget, false)}
                      onMouseLeave={scheduleClose}
                      onFocus={(e) => openFor(cycle.id, e.currentTarget, false)}
                      onClick={(e) => openFor(cycle.id, e.currentTarget, true)}
                      className={cn(
                        "w-3.5 h-3.5 rounded-[3px] transition-opacity cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                        iso === todayIso && "ring-1 ring-offset-1 ring-foreground/60",
                        cycle.id === shownId && "shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.65)]",
                      )}
                      style={{ backgroundColor: color, opacity: dim ? 0.3 : 1 }}
                    />
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      {menu && menuCycle && (
        <>
          {menu.pinned && <div className="fixed inset-0 z-40" onClick={() => setMenu(null)} aria-hidden />}
          <div
            role="dialog"
            aria-label={`Ciclo ${formatCycleRange(menuCycle.start_date, menuCycle.end_date)}`}
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
            className="fixed z-50 rounded-xl border border-border bg-popover text-popover-foreground shadow-xl"
            style={{ left: menu.x, top: menu.y, width: MENU_W }}
          >
            <CycleMenu
              cycle={menuCycle}
              color={colorById.get(menuCycle.id)!}
              isViewing={menuCycle.id === shownId}
              pendingUnits={pendingByCycle[menuCycle.id]?.units ?? 0}
              canEdit={canEdit}
              onView={() => goToCycle(menuCycle.id)}
              onEdit={() => { setEditing(menuCycle); setMenu(null) }}
              onReview={(mode) => { setReview({ cycleId: menuCycle.id, mode }); setMenu(null) }}
              onClose={menu.pinned ? () => setMenu(null) : undefined}
            />
          </div>
        </>
      )}

      {editing && <EditSummaryDialog cycle={editing} projectId={projectId} onClose={() => setEditing(null)} />}
      {review && <CycleReviewModal projectId={projectId} cycleId={review.cycleId} mode={review.mode} onClose={() => setReview(null)} />}
    </div>
  )
}

function CycleMenu({ cycle, color, isViewing, pendingUnits, canEdit, onView, onEdit, onReview, onClose }: {
  cycle: PaidMediaCycle
  color: string
  isViewing: boolean
  pendingUnits: number
  canEdit: boolean
  onView: () => void
  onEdit: () => void
  onReview: (mode: "pending" | "edit") => void
  onClose?: () => void
}) {
  const fields = [
    { label: "Inversión", display: fmtMoney(cycle.real_spend) },
    { label: "ROAS", display: cycle.roas_real === null ? "—" : `${cycle.roas_real}x` },
    { label: "CPA", display: fmtMoney(cycle.cpa_real) },
    { label: "Resultados", display: cycle.real_results?.toLocaleString("en-US") ?? "—" },
  ]
  const reviewPending = !cycle.is_active && cycle.review_pending && !cycle.next_cycle_id
  return (
    <div className="p-4 space-y-3">
      <div className="flex items-start gap-2.5">
        <span className="mt-1 w-3 h-3 rounded-[3px] flex-shrink-0" style={{ backgroundColor: color }} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-foreground">{formatCycleRange(cycle.start_date, cycle.end_date)}</p>
          <p className="text-xs text-muted-foreground">
            {durationDays(cycle.start_date, cycle.end_date)} días
            {cycle.is_active && <span className="ml-1.5 font-semibold text-emerald-600 dark:text-emerald-400">· Activo</span>}
            {reviewPending && <span className="ml-1.5 font-semibold text-amber-700 dark:text-amber-400">· Repaso pendiente</span>}
          </p>
        </div>
        {onClose && (
          <button onClick={onClose} aria-label="Cerrar" className="rounded p-0.5 text-muted-foreground hover:text-foreground"><X className="w-3.5 h-3.5" /></button>
        )}
      </div>

      {pendingUnits > 0 && (
        <p className="flex items-center gap-1.5 rounded-md bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-900 dark:bg-red-950/40 dark:text-red-200">
          <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
          Faltan {pendingUnits} entregable{pendingUnits === 1 ? "" : "s"} de este ciclo
        </p>
      )}
      {isViewing ? (
        <p className="rounded-md bg-primary/10 px-3 py-2 text-center text-xs font-semibold text-primary">Estás viendo este ciclo</p>
      ) : (
        <button onClick={onView} className="w-full rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90">
          Ver este ciclo
        </button>
      )}

      <div className="grid grid-cols-2 gap-1.5 text-xs">
        {fields.map((f) => (
          <div key={f.label} className="rounded-lg bg-muted/40 px-2.5 py-1.5">
            <p className="text-muted-foreground">{f.label}</p>
            <p className="font-semibold text-foreground">{f.display}</p>
          </div>
        ))}
      </div>
      {!!cycle.channel_breakdown?.length && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
          {cycle.channel_breakdown.map((r) => (
            <span key={r.channel}>
              <span className="font-medium text-foreground">{r.channel}</span> {fmtMoney(r.spend)}
              {r.results !== null && ` · ${r.results.toLocaleString("en-US")} res.`}
              {r.roas !== null && ` · ${r.roas}x`}
            </span>
          ))}
        </div>
      )}

      {canEdit && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2.5 text-xs">
          <button onClick={onEdit} className="font-medium text-muted-foreground hover:text-foreground">Editar resumen</button>
          {!cycle.is_active && (cycle.review_pending || cycle.next_cycle_id) && (
            <button onClick={() => onReview(cycle.next_cycle_id ? "edit" : "pending")} className="font-medium text-primary hover:underline">
              {cycle.next_cycle_id ? "Corregir lo que pasó al siguiente ciclo" : "Hacer repaso"}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function EditSummaryDialog({ cycle, projectId, onClose }: { cycle: PaidMediaCycle; projectId: string; onClose: () => void }) {
  const router = useRouter()
  const [channels, setChannels] = useState<ChannelDraft[]>(() => initialDrafts(cycle.channel_breakdown, cycle, null))
  const [isPending, startTransition] = useTransition()

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const rows = draftsToRows(channels)
    startTransition(async () => {
      await updateCycleManualMetrics(cycle.id, projectId, { ...channelTotals(rows), channel_breakdown: rows })
      onClose()
      router.refresh()
    })
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Resumen del ciclo {formatCycleRange(cycle.start_date, cycle.end_date)}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <p className="text-[11px] text-muted-foreground">Desglose por canal (Meta, Google, TikTok…), capturado a mano. Los totales se calculan solos.</p>
          <ChannelSummaryEditor drafts={channels} onChange={setChannels} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground">Cancelar</button>
            <button type="submit" disabled={isPending} className="px-3 py-1.5 rounded-md bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 disabled:opacity-50">
              {isPending ? "Guardando…" : "Guardar"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
