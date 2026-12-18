import Link from "next/link"
import { AlertTriangle, CalendarClock, Coins, Cpu, Database, Download, Info, Receipt, Sparkles, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { Pager } from "@/components/ai-activity/pager"
import { CostsChart } from "@/components/ai-activity/costs-chart"
import { EmptyState, Panel, RankList, Segmented, StatTile, fieldCls } from "@/components/ai-activity/ui"
import { featureInfo, PROVIDERS } from "@/lib/api-costs/features"
import { RATES } from "@/lib/api-costs/pricing"
import {
  PERIODS, PROVIDER_ORDER, filterOptions, fmtTokens, fmtUsd, usageText,
  type CostFilters, type CostRow, type CostSummary, type Period,
} from "@/lib/ai-activity/costs"

// Pestaña "Costos" de /actividad-ia: cuánto cuestan las APIs externas, por
// día, función, modelo y persona, y cada llamada una por una. Server
// component: periodo, filtros y página viven en la URL.

const BASE = "/actividad-ia"

export const providerColor = (p: string) => {
  const i = PROVIDER_ORDER.indexOf(p)
  return `var(--series-${i >= 0 ? i + 1 : 6})`
}

function href(params: Record<string, string | undefined>) {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v)
  const qs = sp.toString()
  return qs ? `${BASE}?${qs}` : BASE
}

const rank = (xs: CostSummary["byFeature"]) => xs.map((x) => ({ ...x, value: x.cost }))
const fmtWhen = (d: string) => new Date(d).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
const fmtMs = (ms: number | null) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)

export function MissingCostsTable() {
  return (
    <EmptyState icon={<Database />} title="Falta crear la tabla de costos">
      Aplica la migración <code className="rounded bg-muted px-1 py-0.5 text-xs">supabase/migrations/144_api_calls.sql</code> en Supabase.
      Desde ese momento, cada llamada a Claude, Gemini, Groq, APIMart y Replicate se registra aquí con su costo.
    </EmptyState>
  )
}

export function CostsView({ period, filters, summary, rows, total, page, pageSize, names }: {
  period: Period
  filters: CostFilters
  summary: CostSummary
  rows: CostRow[]
  total: number | null
  page: number
  pageSize: number
  names: Map<string, string>
}) {
  const base = { periodo: period.key === "mes" ? undefined : period.key, ...filters }
  const withF = (patch: Partial<Record<keyof CostFilters | "periodo", string | undefined>>) => href({ ...base, ...patch })
  const hasFilters = Object.values(filters).some(Boolean)
  const opts = filterOptions(summary)
  const exportQs = new URLSearchParams(Object.entries({ periodo: period.key, ...filters }).filter(([, v]) => v) as [string, string][]).toString()

  const s = summary
  const deltaPct = s.prevTotal > 0 ? ((s.total - s.prevTotal) / s.prevTotal) * 100 : null
  const elapsed = period.days.length
  const projection = period.monthDays && elapsed > 0 ? (s.total / elapsed) * period.monthDays : null
  const avg = s.calls - s.unpriced > 0 ? s.total / (s.calls - s.unpriced) : 0
  const errRate = s.calls ? (s.errors / s.calls) * 100 : 0
  const prevLabel = period.key === "mes" ? "mismo tramo del mes pasado" : period.key === "mes-pasado" ? "el mes anterior" : `los ${elapsed} días previos`

  const chips: { key: keyof CostFilters; label: string }[] = []
  if (filters.proveedor) chips.push({ key: "proveedor", label: PROVIDERS[filters.proveedor] ?? filters.proveedor })
  if (filters.funcion) chips.push({ key: "funcion", label: featureInfo(filters.funcion).label })
  if (filters.modelo) chips.push({ key: "modelo", label: filters.modelo })
  if (filters.persona) chips.push({ key: "persona", label: names.get(filters.persona) ?? "Persona" })
  if (filters.estado) chips.push({ key: "estado", label: filters.estado === "ok" ? "Bien" : "Con error" })

  return (
    <div className="space-y-5">
      {/* Periodo, filtros activos y exportar */}
      <div className="flex flex-wrap items-center gap-2">
        <Segmented active={period.key} items={PERIODS.map((p) => ({ key: p.key, label: p.label, href: withF({ periodo: p.key === "mes" ? undefined : p.key }) }))} />
        {chips.map((c) => (
          <Link key={c.key} href={withF({ [c.key]: undefined })} scroll={false}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium hover:bg-accent">
            {c.label}<X className="size-3 text-muted-foreground" aria-label="Quitar filtro" />
          </Link>
        ))}
        {hasFilters && <Link href={href({ periodo: base.periodo })} scroll={false} className="text-xs text-muted-foreground hover:text-foreground">Quitar todos</Link>}
        <a href={`/api/admin/api-costs${exportQs ? `?${exportQs}` : ""}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "ml-auto")}>
          <Download /> Exportar CSV
        </a>
      </div>

      {/* Cifras */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile emphasis icon={<Coins />} label={`Gasto · ${period.label.toLowerCase()}`} value={fmtUsd(s.total)}
          delta={{ pct: deltaPct, vs: prevLabel }} upIsGood={false} />
        {projection != null ? (
          <StatTile icon={<CalendarClock />} label="Proyección al cierre del mes" value={fmtUsd(projection)}
            hint={`al ritmo de ${fmtUsd(s.total / Math.max(1, elapsed))} por día`} />
        ) : (
          <StatTile icon={<CalendarClock />} label="Promedio por día" value={fmtUsd(s.total / Math.max(1, elapsed))} hint={`${elapsed} días`} />
        )}
        <StatTile icon={<Receipt />} label="Llamadas" value={s.calls.toLocaleString("es-MX")}
          hint={<>
            {fmtUsd(avg)} en promedio
            {s.errors > 0 && <span className="text-destructive"> · {errRate < 1 ? errRate.toFixed(1) : Math.round(errRate)}% con error</span>}
          </>} />
        <StatTile icon={<Cpu />} label="Tokens procesados" value={fmtTokens(s.inputTokens + s.outputTokens)}
          hint={`${fmtTokens(s.inputTokens)} de entrada · ${fmtTokens(s.outputTokens)} de salida`} />
      </div>

      {s.unpriced > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning-subtle px-4 py-3 text-sm text-warning-subtle-foreground">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            {s.unpriced.toLocaleString("es-MX")} {s.unpriced === 1 ? "llamada no tiene" : "llamadas no tienen"} tarifa conocida y no {s.unpriced === 1 ? "suma" : "suman"} al total
            (por ejemplo, Replicate o el chat de APIMart). Agrega la tarifa en <code className="text-xs">lib/api-costs/pricing.ts</code>.
          </p>
        </div>
      )}

      {/* Gasto por día */}
      <Panel title="Gasto por día" subtitle="Apilado por proveedor · hora de Ciudad de México">
        <CostsChart data={s.daily} providers={s.providers}
          labels={Object.fromEntries(s.providers.map((p) => [p, PROVIDERS[p] ?? p]))}
          colors={Object.fromEntries(s.providers.map((p) => [p, providerColor(p)]))} />
      </Panel>

      {/* Desglose */}
      <div className="grid gap-3 lg:grid-cols-3">
        <Panel title="Por función" subtitle="Qué parte del dashboard gasta">
          <RankList items={rank(s.byFeature)} format={(v) => fmtUsd(v)} empty="Sin llamadas"
            hrefOf={(k) => withF({ funcion: filters.funcion === k ? undefined : k })} activeKey={filters.funcion} />
        </Panel>
        <Panel title="Por modelo" subtitle="Qué modelo hace el trabajo">
          <RankList items={rank(s.byModel)} format={(v) => fmtUsd(v)} empty="Sin llamadas"
            swatchOf={(k) => providerColor(k.split("|")[0])}
            hrefOf={(k) => { const m = k.split("|")[1]; return m === "—" ? null : withF({ modelo: filters.modelo === m ? undefined : m }) }}
            activeKey={filters.modelo ? s.byModel.find((m) => m.label === filters.modelo)?.key : undefined} />
        </Panel>
        <Panel title="Por persona" subtitle="Quién provocó la llamada">
          <RankList items={rank(s.byPerson)} format={(v) => fmtUsd(v)} empty="Sin llamadas"
            hrefOf={(k) => (k ? withF({ persona: filters.persona === k ? undefined : k }) : null)} activeKey={filters.persona} />
        </Panel>
      </div>

      {/* Llamadas una por una */}
      <Panel title="Llamadas" subtitle="Cada petición a un proveedor, la más reciente primero"
        action={<span className="text-xs tabular-nums text-muted-foreground">{(total ?? 0).toLocaleString("es-MX")} en el periodo</span>}>
        <form method="get" action={BASE} className="mb-4 flex flex-wrap items-end gap-2 rounded-xl bg-muted/50 p-3">
          {base.periodo && <input type="hidden" name="periodo" value={base.periodo} />}
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Proveedor
            <select name="proveedor" defaultValue={filters.proveedor ?? ""} className={fieldCls}>
              <option value="">Todos</option>
              {PROVIDER_ORDER.map((p) => <option key={p} value={p}>{PROVIDERS[p]}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Función
            <select name="funcion" defaultValue={filters.funcion ?? ""} className={cn(fieldCls, "max-w-64")}>
              <option value="">Todas</option>
              {opts.features.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Modelo
            <select name="modelo" defaultValue={filters.modelo ?? ""} className={cn(fieldCls, "max-w-56")}>
              <option value="">Todos</option>
              {opts.models.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Persona
            <select name="persona" defaultValue={filters.persona ?? ""} className={fieldCls}>
              <option value="">Todas</option>
              {opts.people.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">Estado
            <select name="estado" defaultValue={filters.estado ?? ""} className={fieldCls}>
              <option value="">Todos</option>
              <option value="ok">Bien</option>
              <option value="error">Con error</option>
            </select>
          </label>
          <button type="submit" className={buttonVariants({ size: "sm" })}>Filtrar</button>
        </form>

        {rows.length === 0 ? (
          <EmptyState icon={<Sparkles />} title={hasFilters ? "No hay llamadas con esos filtros" : "Todavía no hay llamadas en este periodo"}>
            {hasFilters ? "Prueba con otro periodo o quita algún filtro." : "Aparecerán aquí en cuanto alguien use una función con IA."}
          </EmptyState>
        ) : (
          <div className="-mx-5 overflow-x-auto border-y border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr className="text-left">
                  <th className="px-5 py-2.5 font-medium">Cuándo</th>
                  <th className="px-3 py-2.5 font-medium">Función</th>
                  <th className="px-3 py-2.5 font-medium">Modelo</th>
                  <th className="px-3 py-2.5 font-medium">Persona</th>
                  <th className="px-3 py-2.5 font-medium">Uso</th>
                  <th className="px-3 py-2.5 text-right font-medium">Duración</th>
                  <th className="px-5 py-2.5 text-right font-medium">Costo</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const fi = featureInfo(r.feature)
                  const agent = r.feature === "agentes.corrida" && typeof r.units?.agente === "string" ? r.units.agente : null
                  const cost = r.cost_usd == null ? null : Number(r.cost_usd)
                  return (
                    <tr key={r.id} className="border-b border-border align-top transition-colors last:border-0 hover:bg-muted/30">
                      <td className="whitespace-nowrap px-5 py-2.5 text-xs tabular-nums text-muted-foreground">{fmtWhen(r.created_at)}</td>
                      <td className="min-w-48 px-3 py-2.5">
                        <Link href={withF({ funcion: r.feature })} scroll={false} className="font-medium hover:underline">{fi.label}</Link>
                        <span className="block text-xs text-muted-foreground">{fi.area}{agent ? ` · ${agent}` : ""}</span>
                        {!r.ok && (
                          <span className="mt-1 flex items-start gap-1.5 text-xs text-destructive">
                            <Badge variant="destructive" className="px-1.5 py-0 text-[10px]">{r.http_status ?? "Error"}</Badge>
                            <span className="line-clamp-2 break-words">{r.error ?? "Falló"}</span>
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className="flex items-center gap-1.5">
                          <span className="size-2 rounded-full" style={{ background: providerColor(r.provider) }} aria-hidden />
                          <span className="font-mono text-xs">{r.model ?? "—"}</span>
                        </span>
                        <span className="block pl-3.5 text-xs text-muted-foreground">{PROVIDERS[r.provider] ?? r.provider}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs">{r.profile_id ? names.get(r.profile_id) ?? "Perfil borrado" : <span className="text-muted-foreground">Automático</span>}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs tabular-nums text-muted-foreground"
                        title={r.cache_read_tokens || r.cache_write_tokens ? `Caché: ${r.cache_read_tokens.toLocaleString("es-MX")} leídos · ${r.cache_write_tokens.toLocaleString("es-MX")} escritos` : undefined}>
                        {usageText(r)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs tabular-nums text-muted-foreground">{fmtMs(r.duration_ms)}</td>
                      <td className="whitespace-nowrap px-5 py-2.5 text-right font-semibold tabular-nums">
                        {cost == null ? <span className="text-xs font-normal text-muted-foreground" title="Sin tarifa conocida para este modelo">sin tarifa</span> : fmtUsd(cost)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4">
          <Pager base={BASE} params={base} page={page} pageSize={pageSize} total={total} noun="llamadas" />
        </div>
      </Panel>

      {/* Tarifas */}
      <details className="group rounded-2xl border border-border bg-card">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
          <Info className="size-4 text-muted-foreground" aria-hidden />
          Cómo se calcula y tarifas usadas
          <span className="ml-auto text-xs font-normal text-muted-foreground group-open:hidden">Ver</span>
        </summary>
        <div className="space-y-3 border-t border-border px-5 py-4 text-sm text-muted-foreground">
          <p>
            El costo es una estimación: las unidades que reporta cada proveedor (tokens, segundos de audio, imágenes) por la tarifa vigente
            el día de la llamada. Las llamadas fallidas cuentan $0. La factura real puede variar un poco por descuentos o redondeos.
            APIMart se calcula con su propia API de precios. Las corridas de los agentes autónomos vienen de su propio registro.
          </p>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-xs">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr className="text-left">
                  <th className="px-3 py-2 font-medium">Modelo</th>
                  <th className="px-3 py-2 text-right font-medium">Entrada</th>
                  <th className="px-3 py-2 text-right font-medium">Salida</th>
                  <th className="px-3 py-2 font-medium">Fuente</th>
                  <th className="px-3 py-2 font-medium">Nota</th>
                </tr>
              </thead>
              <tbody className="text-foreground">
                {Object.entries(RATES).map(([key, r]) => (
                  <tr key={key} className="border-t border-border">
                    <td className="px-3 py-1.5">
                      <span className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: providerColor(r.provider) }} aria-hidden />{r.label}</span>
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{r.kind === "tokens" ? `$${r.input} / M` : `$${r.perHour} / hora`}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{r.kind === "tokens" ? `$${r.output} / M` : "—"}</td>
                    <td className="px-3 py-1.5">
                      <Badge variant={r.source === "oficial" ? "success" : "warning"} className="text-[10px]">{r.source === "oficial" ? "Oficial" : "Por confirmar"}</Badge>
                    </td>
                    <td className="px-3 py-1.5 text-muted-foreground">{r.note ?? (r.kind === "audio" ? `Mínimo ${r.minSeconds} s por petición.` : "")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs">«Por confirmar»: tarifa tomada de comparativos publicados porque no se pudo leer la página oficial del proveedor. Precios por millón de tokens, en USD.</p>
        </div>
      </details>

      {s.truncated && <p className="text-xs text-muted-foreground">Las cifras de arriba solo cuentan las 50,000 llamadas más recientes del periodo.</p>}
    </div>
  )
}
