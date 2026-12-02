"use client"

import { ArrowRight, CalendarDays, CheckCircle2 } from "lucide-react"
import { Thumb, StatusBar, TONE, Clamp, money, singular, plural } from "./ui"
import type { Portal } from "./use-portal"
import type { Concepto, Entry, PortalData, Servicio } from "./types"

/** Portada: lo primero que ve el cliente es qué le toca hacer hoy. */
export function Home({ data, portal, onReview, openConcept }: {
  data: PortalData
  portal: Portal
  onReview: (entries: Entry[], startId?: string) => void
  openConcept: (s: Servicio, c: Concepto) => void
}) {
  const { pending, changes, approved, totals, getFeedback } = portal
  const m = data.metricas
  const activos = data.servicios.flatMap((s) => s.conceptos.filter((c) => c.vigencia !== "archivado").map((c) => ({ s, c })))

  const headline =
    pending.length > 0 ? `Tienes ${plural(pending.length, "pieza", "piezas")} por revisar`
    : changes.length > 0 ? "Estás al día"
    : totals.total > 0 ? "Todo aprobado" : "Aún no hay piezas para revisar"
  const sub =
    pending.length > 0 ? "Aprueba o pide cambios en un par de minutos. Cada respuesta le avisa al equipo al instante."
    : changes.length > 0 ? `El equipo está trabajando en ${plural(changes.length, "ajuste", "ajustes")}. Te mostraremos la nueva versión aquí mismo.`
    : totals.total > 0 ? "Gracias por la revisión. Todo lo de este ciclo está aprobado." : "Cuando el equipo suba material nuevo lo verás aquí."

  return (
    <div className="flex flex-col gap-8 lg:gap-10">
      {/* ── Héroe ─────────────────────────────────────────── */}
      <section className="relative overflow-hidden rounded-[28px] bg-p-navy p-6 text-white shadow-[0_20px_50px_rgba(14,27,61,0.28)] sm:p-9">
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-p-accent/40 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute -bottom-32 left-1/3 h-72 w-72 rounded-full bg-sky-400/10 blur-3xl" aria-hidden />
        <div className="relative flex flex-col gap-7 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-xl">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-medium text-white/60">
              <span>Hola, {data.clienteNombre}</span>
              {data.cicloActualLabel && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-white/80">
                  <CalendarDays className="h-3 w-3" />
                  {data.cicloActualLabel}
                  {data.diasRestantes !== null && <span className="text-white/50">· {data.diasRestantes === 0 ? "último día" : `${data.diasRestantes} d restantes`}</span>}
                </span>
              )}
            </p>
            <h1 className="mt-3 text-[26px] font-semibold leading-tight tracking-tight sm:text-[32px]" style={{ fontFamily: "var(--font-heading)" }}>{headline}</h1>
            <p className="mt-3 max-w-md text-[14px] leading-relaxed text-white/65">{sub}</p>
            {pending.length > 0 && (
              <button
                onClick={() => onReview(pending)}
                className="group mt-6 inline-flex items-center gap-2.5 rounded-2xl bg-white px-6 py-3.5 text-[14px] font-semibold text-p-navy shadow-[0_8px_24px_rgba(0,0,0,0.25)] transition hover:bg-white/95 active:scale-[0.99]"
              >
                Empezar revisión
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </button>
            )}
            {pending.length === 0 && totals.total > 0 && (
              <p className="mt-5 inline-flex items-center gap-2 rounded-full bg-p-green-dot/20 px-3.5 py-1.5 text-[12.5px] font-medium text-emerald-200"><CheckCircle2 className="h-4 w-4" /> Sin pendientes de tu parte</p>
            )}
          </div>

          {pending.length > 0 && (
            <div className="flex items-center lg:pr-4" aria-hidden>
              {pending.slice(0, 4).map((e, i, arr) => (
                <span key={e.pieza.id} className="-ml-6 block first:ml-0" style={{ transform: `rotate(${(i - (arr.length - 1) / 2) * 4}deg) translateY(${Math.abs(i - (arr.length - 1) / 2) * 4}px)`, zIndex: 10 - i }}>
                  <Thumb pieza={e.pieza} className="h-32 w-[78px] rounded-2xl border-2 border-p-navy shadow-xl sm:h-40 sm:w-24" />
                </span>
              ))}
            </div>
          )}
        </div>

        {totals.total > 0 && (
          <div className="relative mt-8 border-t border-white/10 pt-5">
            <StatusBar apr={totals.apr} cam={totals.cam} pend={totals.pend} className="h-2" dark />
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-[12px] text-white/70">
              <span className="inline-flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-p-green-dot" /><b className="font-semibold text-white tabular-nums">{totals.apr}</b> aprobadas</span>
              <span className="inline-flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-p-rose-dot" /><b className="font-semibold text-white tabular-nums">{totals.cam}</b> en ajustes</span>
              <span className="inline-flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-p-amber-dot" /><b className="font-semibold text-white tabular-nums">{totals.pend}</b> por revisar</span>
            </div>
          </div>
        )}
      </section>

      {/* ── Por revisar: carrusel ─────────────────────────── */}
      {pending.length > 0 && (
        <section>
          <SectionTitle title="Por revisar" count={pending.length} tone="pendiente" />
          <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
            {pending.map((e) => (
              <button key={e.pieza.id} onClick={() => onReview(pending, e.pieza.id)} className="group w-[140px] shrink-0 snap-start text-left sm:w-[160px]">
                <Thumb pieza={e.pieza} className="aspect-[3/4] w-full rounded-2xl ring-1 ring-p-line transition group-hover:shadow-lg group-hover:ring-p-amber-dot" />
                <span className="mt-2 block truncate text-[12.5px] font-semibold text-p-ink">{e.pieza.titulo}</span>
                <span className="block truncate text-[11px] text-p-mute">{e.concepto.nombre}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* ── Métricas ──────────────────────────────────────── */}
      {m && (
        <section>
          <SectionTitle title="Resultados del ciclo" note="Meta Ads · en lo que va del ciclo" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat label={m.resultadoLabel} value={m.resultados.toLocaleString("en-US", { maximumFractionDigits: 0 })} hero className="col-span-2 lg:col-span-1" />
            <Stat label="Inversión" value={money(m.inversion, m.moneda)} />
            <Stat label={`Costo por ${singular(m.resultadoLabel)}`} value={m.costoPorResultado !== null ? money(m.costoPorResultado, m.moneda) : "—"} />
            <Stat label="Impresiones" value={m.impresiones.toLocaleString("en-US")} />
            <Stat label="Clics al enlace" value={m.clics.toLocaleString("en-US")} />
          </div>
        </section>
      )}

      {/* ── El equipo está ajustando ──────────────────────── */}
      {changes.length > 0 && (
        <section>
          <SectionTitle title="El equipo está ajustando" count={changes.length} tone="cambios" />
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,380px),1fr))]">
            {changes.map((e) => {
              const fb = getFeedback(e.pieza)
              return (
                <button key={e.pieza.id} onClick={() => openConcept(e.servicio, e.concepto)} className="flex gap-3.5 rounded-2xl border border-p-rose-line bg-p-surface p-3 text-left transition hover:shadow-md">
                  <Thumb pieza={e.pieza} className="h-[88px] w-16 shrink-0 rounded-xl" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-p-ink">{e.pieza.titulo}</span>
                    <span className="block truncate text-[11px] text-p-mute">{e.concepto.nombre}</span>
                    {fb && <span className="mt-1.5 block rounded-xl bg-p-rose-soft px-2.5 py-1.5 text-[11.5px] leading-snug text-p-rose"><Clamp text={fb} lines={2} /></span>}
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {/* ── Conceptos ─────────────────────────────────────── */}
      {activos.length > 0 && (
        <section>
          <SectionTitle title="Conceptos del ciclo" count={activos.length} note="Cada concepto es una idea publicitaria distinta que estamos probando" />
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr))]">
            {activos.map(({ s, c }) => <ConceptCard key={c.id} s={s} c={c} portal={portal} onOpen={() => openConcept(s, c)} />)}
          </div>
        </section>
      )}

      {/* ── Aprobado ──────────────────────────────────────── */}
      {approved.length > 0 && (
        <section>
          <SectionTitle title="Aprobado" count={approved.length} tone="aprobada" />
          <div className="-mx-4 flex gap-2.5 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
            {approved.slice(0, 14).map((e) => (
              <button key={e.pieza.id} onClick={() => openConcept(e.servicio, e.concepto)} title={`${e.concepto.nombre} · ${e.pieza.titulo}`} className="relative w-[84px] shrink-0 overflow-hidden rounded-xl ring-1 ring-p-green-line transition hover:ring-2 hover:ring-p-green-dot">
                <Thumb pieza={e.pieza} className="aspect-[3/4] w-full" />
                <span className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-p-green-dot text-[9px] text-white">✓</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function SectionTitle({ title, count, note, tone }: { title: string; count?: number; note?: string; tone?: keyof typeof TONE }) {
  return (
    <div className="mb-3.5 flex items-baseline gap-2.5">
      {tone && <span className={`h-2 w-2 translate-y-[-1px] self-center rounded-full ${TONE[tone].dot}`} />}
      <h2 className="text-[15px] font-semibold tracking-tight text-p-ink">{title}</h2>
      {count !== undefined && <span className="text-[12.5px] font-semibold tabular-nums text-p-mute">{count}</span>}
      {note && <span className="hidden truncate text-[11.5px] text-p-faint sm:block">{note}</span>}
    </div>
  )
}

function Stat({ label, value, hero, className = "" }: { label: string; value: string; hero?: boolean; className?: string }) {
  return (
    <div className={`rounded-2xl border px-4 py-3.5 ${hero ? "border-p-accent/20 bg-p-accent-soft" : "border-p-line bg-p-surface"} ${className}`}>
      <p className="text-[11px] font-medium text-p-mute">{label}</p>
      <p className={`mt-0.5 font-semibold tabular-nums tracking-tight text-p-ink ${hero ? "text-[26px] text-p-accent" : "text-[19px]"}`}>{value}</p>
    </div>
  )
}

function ConceptCard({ s, c, portal, onOpen }: { s: Servicio; c: Concepto; portal: Portal; onOpen: () => void }) {
  const k = portal.countsOf(c.piezas)
  const cover = c.piezas.find((p) => p.tipo !== "guion" && (p.thumbUrl || p.mediaUrl)) ?? c.piezas[0]
  return (
    <button onClick={onOpen} className="group flex overflow-hidden rounded-2xl border border-p-line bg-p-surface text-left transition hover:-translate-y-0.5 hover:shadow-[0_10px_30px_rgba(14,27,61,0.10)]">
      {cover ? <Thumb pieza={cover} className="w-24 shrink-0 self-stretch" /> : <span className="w-24 shrink-0 bg-p-sunken" />}
      <span className="flex min-w-0 flex-1 flex-col gap-2 p-4">
        <span className="flex items-center gap-1.5 text-[11px] text-p-mute">
          <i className="h-1.5 w-1.5 rounded-full" style={{ background: s.color ?? "#9aa1ad" }} />
          <span className="truncate">{s.nombre}</span>
          {c.vigencia === "evergreen" && <span className="shrink-0 text-p-amber">· ⭐ Validado</span>}
        </span>
        <span className="text-[14.5px] font-semibold leading-snug text-p-ink">{c.nombre || "Concepto"}</span>
        <span className="mt-auto flex flex-col gap-1.5 pt-1">
          <StatusBar apr={k.apr} cam={k.cam} pend={k.pend} />
          <span className="text-[11.5px] text-p-mute">
            {k.pend > 0 ? <b className="font-semibold text-p-amber">{k.pend} por revisar · </b> : null}
            {k.cam > 0 ? `${k.cam} en ajustes · ` : ""}{k.apr}/{k.total} aprobadas
          </span>
        </span>
      </span>
    </button>
  )
}
