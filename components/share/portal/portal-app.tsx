"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Archive, CircleCheck, Eye, FileText, Home as HomeIcon, Pencil, Sparkles } from "lucide-react"
import { BrandMark } from "./brand-mark"
import { Home } from "./home"
import { ConceptView } from "./concept-view"
import { History } from "./history"
import { ReportsView } from "./reports-view"
import { ReviewMode } from "./review-mode"
import { Toast } from "./ui"
import { usePortal } from "./use-portal"
import type { Concepto, Entry, PortalData, Servicio } from "./types"

type View = { name: "home" } | { name: "history" } | { name: "reports" } | { name: "concept"; servicioId: string; conceptoId: string }
type ReviewState = { queue: string[]; start: number } | null

/**
 * Portal del cliente. Un solo layout responsivo (antes eran dos apps: una
 * móvil y otra de escritorio). Inicio = qué te toca hoy; revisión = pieza por
 * pieza a pantalla completa; concepto = estrategia + piezas; historial.
 */
export function PortalApp({ data }: { data: PortalData }) {
  const portal = usePortal(data)
  const [view, setView] = useState<View>({ name: "home" })
  const [review, setReview] = useState<ReviewState>(null)

  // El botón "atrás" del celular/navegador cierra la revisión o el concepto
  // en vez de sacar al cliente del portal.
  const go = useCallback((next: View) => {
    window.history.pushState({ portal: true }, "")
    setView(next)
    window.scrollTo({ top: 0 })
  }, [])
  const openReview = useCallback((entries: Entry[], startId?: string) => {
    if (entries.length === 0) return
    const queue = entries.map((e) => e.pieza.id)
    window.history.pushState({ portal: true }, "")
    setReview({ queue, start: Math.max(0, startId ? queue.indexOf(startId) : 0) })
  }, [])
  useEffect(() => {
    function onPop() {
      if (review) setReview(null)
      else setView({ name: "home" })
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [review])
  const closeReview = useCallback(() => { setReview(null) }, [])

  const servicio = view.name === "concept" ? data.servicios.find((s) => s.id === view.servicioId) ?? null : null
  const concepto = view.name === "concept" && servicio ? servicio.conceptos.find((c) => c.id === view.conceptoId) ?? null : null
  const openConcept = useCallback((s: Servicio, c: Concepto) => go({ name: "concept", servicioId: s.id, conceptoId: c.id }), [go])

  const { totals } = portal
  const activeServicios = useMemo(
    () => data.servicios.map((s) => ({ s, activos: s.conceptos.filter((c) => c.vigencia !== "archivado") })).filter((x) => x.activos.length > 0),
    [data],
  )
  const hasHistory = data.servicios.some((s) => s.conceptos.some((c) => c.vigencia === "archivado"))
  const hasReports = data.reportes.length > 0
  const navHome = view.name === "home"

  return (
    <div className="min-h-dvh bg-p-bg font-sans text-p-ink antialiased [color-scheme:light]">
      {/* Barra superior */}
      <header className="sticky top-0 z-30 border-b border-p-line bg-p-bg/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1680px] items-center gap-3 px-4 sm:px-6">
          <button onClick={() => go({ name: "home" })} className="flex min-w-0 items-center gap-2.5" aria-label="Ir al inicio">
            <BrandMark logoUrl={data.logoUrl} clienteLogoUrl={data.clienteLogoUrl} clienteNombre={data.clienteNombre} />
          </button>
          <div className="ml-auto flex items-center gap-3">
            {totals.total > 0 && (
              <span className="hidden items-center gap-2 text-[12px] text-p-mute md:flex">
                <span className="h-1.5 w-24 overflow-hidden rounded-full bg-p-sunken"><span className="block h-full rounded-full bg-p-green-dot transition-all" style={{ width: `${(totals.apr / totals.total) * 100}%` }} /></span>
                <span className="tabular-nums">{totals.apr}/{totals.total} aprobadas</span>
              </span>
            )}
            {totals.pend > 0 && (
              <button onClick={() => openReview(portal.pending)} className="inline-flex items-center gap-2 rounded-full bg-p-navy px-4 py-2 text-[12.5px] font-semibold text-white transition hover:bg-p-navy-2">
                <Sparkles className="h-3.5 w-3.5" /> Revisar <span className="rounded-full bg-white/20 px-1.5 tabular-nums">{totals.pend}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1680px] gap-8 px-4 pb-28 pt-6 sm:px-6 lg:grid-cols-[240px_minmax(0,1fr)] lg:pb-16 lg:pt-8">
        {/* Navegación lateral (escritorio) */}
        <nav className="sticky top-[88px] hidden h-fit flex-col gap-5 lg:flex" aria-label="Secciones">
          <div className="flex flex-col gap-1">
            <NavItem active={navHome} onClick={() => go({ name: "home" })} icon={<HomeIcon className="h-4 w-4" />} label="Inicio" badge={totals.pend} />
            {hasReports && <NavItem active={view.name === "reports"} onClick={() => go({ name: "reports" })} icon={<FileText className="h-4 w-4" />} label="Reportes" />}
            {hasHistory && <NavItem active={view.name === "history"} onClick={() => go({ name: "history" })} icon={<Archive className="h-4 w-4" />} label="Historial" />}
          </div>
          {activeServicios.map(({ s, activos }) => (
            <div key={s.id} className="flex flex-col gap-0.5">
              <p className="mb-1 flex items-center gap-2 px-3 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-p-faint">
                <i className="h-1.5 w-1.5 rounded-full" style={{ background: s.color ?? "#9aa1ad" }} />{s.nombre}
              </p>
              {activos.map((c) => {
                const k = portal.countsOf(c.piezas)
                const selected = concepto?.id === c.id
                return (
                  <button key={c.id} onClick={() => openConcept(s, c)} aria-current={selected ? "page" : undefined}
                    className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[12.5px] transition ${selected ? "bg-p-navy font-semibold text-white" : "text-p-ink-2 hover:bg-p-sunken"}`}>
                    <ConceptStateIcon pend={k.pend} cam={k.cam} total={k.total} selected={selected} />
                    <span className="min-w-0 flex-1 truncate">{c.nombre}</span>
                    {c.vigencia === "evergreen" && <span className="text-[10px]">⭐</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </nav>

        <main className="min-w-0">
          {view.name === "home" && <Home data={data} portal={portal} onReview={openReview} openConcept={openConcept} onReports={() => go({ name: "reports" })} />}
          {view.name === "reports" && <ReportsView data={data} />}
          {view.name === "history" && <History data={data} openConcept={openConcept} />}
          {view.name === "concept" && servicio && concepto && (
            <ConceptView key={concepto.id} servicio={servicio} concepto={concepto} portal={portal} onBack={() => go({ name: "home" })} onReview={openReview} />
          )}
          {view.name === "concept" && (!servicio || !concepto) && (
            <p className="py-20 text-center text-sm text-p-mute">No encontramos este concepto. <button className="font-semibold text-p-accent" onClick={() => go({ name: "home" })}>Volver al inicio</button></p>
          )}
        </main>
      </div>

      {/* Navegación inferior (celular) */}
      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-p-line bg-p-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden" aria-label="Secciones">
        <div className="mx-auto flex max-w-md items-stretch justify-around px-2">
          <TabItem active={view.name !== "history" && view.name !== "reports"} onClick={() => go({ name: "home" })} icon={<HomeIcon className="h-5 w-5" />} label="Inicio" />
          <TabItem active={false} onClick={() => openReview(portal.pending)} icon={<Sparkles className="h-5 w-5" />} label="Revisar" badge={totals.pend} disabled={totals.pend === 0} />
          {hasReports && <TabItem active={view.name === "reports"} onClick={() => go({ name: "reports" })} icon={<FileText className="h-5 w-5" />} label="Reportes" />}
          {hasHistory && <TabItem active={view.name === "history"} onClick={() => go({ name: "history" })} icon={<Archive className="h-5 w-5" />} label="Historial" />}
        </div>
      </nav>

      {review && <ReviewMode portal={portal} queue={review.queue} startIndex={review.start} onClose={closeReview} />}
      <Toast message={portal.toast} onClose={portal.dismissToast} />
    </div>
  )
}

/**
 * Estado del concepto con un icono (no un punto): así no se confunde con el
 * color de la línea de marca, que sí usa un punto. Prioridad: por revisar →
 * en ajustes → aprobado → sin piezas.
 */
function ConceptStateIcon({ pend, cam, total, selected }: { pend: number; cam: number; total: number; selected: boolean }) {
  const cls = "h-3.5 w-3.5 shrink-0"
  if (pend > 0) return <Eye className={`${cls} ${selected ? "text-amber-300" : "text-p-amber"}`} aria-label="Por revisar" />
  if (cam > 0) return <Pencil className={`${cls} ${selected ? "text-rose-300" : "text-p-rose"}`} aria-label="En ajustes" />
  if (total > 0) return <CircleCheck className={`${cls} ${selected ? "text-emerald-300" : "text-p-green"}`} aria-label="Aprobado" />
  return <FileText className={`${cls} ${selected ? "text-white/60" : "text-p-faint"}`} aria-label="Sin piezas aún" />
}

function NavItem({ active, onClick, icon, label, badge }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; badge?: number }) {
  return (
    <button onClick={onClick} aria-current={active ? "page" : undefined}
      className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium transition ${active ? "bg-p-navy text-white" : "text-p-ink-2 hover:bg-p-sunken"}`}>
      {icon}<span className="flex-1">{label}</span>
      {!!badge && <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold tabular-nums ${active ? "bg-white/20 text-white" : "bg-p-amber-soft text-p-amber"}`}>{badge}</span>}
    </button>
  )
}

function TabItem({ active, onClick, icon, label, badge, disabled }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; badge?: number; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} aria-current={active ? "page" : undefined}
      className={`relative flex flex-1 flex-col items-center gap-0.5 py-2.5 text-[10.5px] font-medium transition disabled:opacity-35 ${active ? "text-p-navy" : "text-p-mute"}`}>
      <span className="relative">{icon}{!!badge && <span className="absolute -right-2.5 -top-1.5 min-w-[17px] rounded-full bg-p-amber-dot px-1 text-center text-[10px] font-bold leading-[17px] text-p-ink tabular-nums">{badge}</span>}</span>
      {label}
    </button>
  )
}

export type { Concepto }
