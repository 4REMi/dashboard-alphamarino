"use server"

import { getProjectContext, contextBlock } from "@/lib/project-context"
import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { fetchAllRows } from "@/lib/supabase/fetch-all"
import { assertActingProfile } from "@/lib/trusted-context"
import type { SupabaseClient } from "@supabase/supabase-js"
import { parseAiJson } from "@/lib/utils/ai-json"
import { resultLabel, RESULT_SINGULAR } from "@/lib/utils/result-label"
import { totalsForRange, type ManualSnapshot } from "@/lib/utils/manual-campaign-calc"
import { formatCycleRange } from "@/lib/utils"
import { EMPTY_SECTIONS } from "@/lib/reports/types"
import type { ReportData, ReportSections, ReportRow, ReportChannel, ReportCreative, ReportCampaign, ReportKpi, PaidMediaReport } from "@/lib/reports/types"
import { fetchReportInsights, fetchRangeReach } from "@/lib/meta/report-insights"
import { anthropicClient } from "@/lib/api-costs/log"

// Reportes de Paid Media bajo demanda (cualquier rango). Los números salen
// del dashboard y se guardan como snapshot; la narrativa es un borrador de
// IA que respeta esos números y las notas del equipo, y se edita antes de
// entregar. El DOCX usa el mismo diseño del script canónico de Alpha Marino
// (app/api/reports/[id]/docx).

const ASSET_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/creative-assets/`

// Sesión normal (UI): cliente con cookies y la RLS de paid_media_reports
// decide. Con actingProfileId (solo el MCP, ver lib/trusted-context.ts): el id
// debe ser el perfil que autenticó ESTA petición, se usa el cliente admin y se
// aplica a mano la misma regla que la RLS (admin/subadmin o miembro del
// proyecto) con requireProjectAccess.
async function auth(actingProfileId?: string): Promise<{ supabase: SupabaseClient; userId: string; acting: boolean }> {
  if (actingProfileId) {
    assertActingProfile(actingProfileId)
    return { supabase: createAdminClient(), userId: actingProfileId, acting: true }
  }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("No autenticado")
  return { supabase: supabase as unknown as SupabaseClient, userId: user.id, acting: false }
}

async function requireProjectAccess(a: { supabase: SupabaseClient; userId: string; acting: boolean }, projectId: string) {
  if (!a.acting) return
  const [{ data: profile }, { data: member }] = await Promise.all([
    a.supabase.from("profiles").select("role").eq("id", a.userId).single(),
    a.supabase.from("project_members").select("profile_id").eq("project_id", projectId).eq("profile_id", a.userId).maybeSingle(),
  ])
  if (profile?.role !== "admin" && profile?.role !== "subadmin" && !member) throw new Error("No tienes acceso a los reportes de este proyecto (solo admin/subadmin o miembros del proyecto).")
}

const isoAdd = (iso: string, n: number) => {
  const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10)
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000) + 1

// Entregables del alcance del servicio que caen en el rango (estado actual
// en el dashboard). Lo usan buildReportData y refreshReportDeliverables.
async function deliverablesInRange(supabase: SupabaseClient, projectId: string, start: string, end: string): Promise<ReportData["entregables"]> {
  const { data: periods } = await supabase.from("project_deliverable_periods")
    .select("deliverable_text, period_start, period_end, period_label, expected_quantity, fulfilled_quantity")
    .eq("project_id", projectId).neq("period_label", "Único").lte("period_start", end)
  return ((periods ?? []) as { deliverable_text: string; period_start: string; period_end: string | null; expected_quantity: number; fulfilled_quantity: number }[])
    .filter((r) => (r.period_end ?? r.period_start) >= start)
    .map((r) => ({ texto: r.deliverable_text, hecho: r.fulfilled_quantity, esperado: r.expected_quantity }))
}

type StatRow = { ad_id: string; date: string; spend: number | null; impressions: number | null; link_clicks: number | null; results: number | null; results_type: string | null; purchase_value?: number | null }

async function statsInRange(supabase: SupabaseClient, projectId: string, start: string, end: string) {
  const out: StatRow[] = []
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase.from("meta_ad_daily_stats")
      .select("ad_id, date, spend, impressions, link_clicks, results, results_type, purchase_value")
      .eq("project_id", projectId).gte("date", start).lte("date", end).order("date").order("id").range(from, from + 999)
    out.push(...((data ?? []) as StatRow[]))
    if (!data || data.length < 1000) break
  }
  return out
}

function sum(rows: StatRow[]) {
  return rows.reduce((t, r) => ({
    spend: t.spend + Number(r.spend ?? 0),
    impressions: t.impressions + Number(r.impressions ?? 0),
    clicks: t.clicks + Number(r.link_clicks ?? 0),
    results: t.results + Number(r.results ?? 0),
    value: t.value + Number(r.purchase_value ?? 0),
  }), { spend: 0, impressions: 0, clicks: 0, results: 0, value: 0 })
}

function delta(cur: number | null, prev: number | null, lowerIsBetter = false): ReportRow["delta"] {
  if (cur === null || prev === null || prev === 0) return null
  const pct = ((cur - prev) / prev) * 100
  if (Math.abs(pct) < 1) return { texto: "= vs. período anterior", tono: "neu" }
  const good = lowerIsBetter ? pct < 0 : pct > 0
  return { texto: `${pct > 0 ? "▲" : "▼"} ${Math.abs(pct).toFixed(0)}% vs. período anterior`, tono: good ? "pos" : "neg" }
}

export async function buildReportData(projectId: string, start: string, end: string, actingProfileId?: string): Promise<ReportData> {
  const a = await auth(actingProfileId)
  await requireProjectAccess(a, projectId)
  const { supabase } = a
  const [{ data: project }, { data: integration }, { data: ads }, stats] = await Promise.all([
    supabase.from("projects").select("name, customer:customers(name, company)").eq("id", projectId).single(),
    supabase.from("project_integrations").select("currency, account_id").eq("project_id", projectId).eq("platform", "meta").maybeSingle(),
    fetchAllRows<{ ad_id: string; ad_name: string | null; campaign_id: string | null; campaign_name: string | null; thumbnail_url: string | null; image_url: string | null }>((from, to) => supabase.from("meta_ads").select("ad_id, ad_name, campaign_id, campaign_name, thumbnail_url, image_url").eq("project_id", projectId).order("id").range(from, to)),
    statsInRange(supabase, projectId, start, end),
  ])
  const customer = (project?.customer as unknown as { name: string | null; company: string | null } | null)
  const moneda = (integration?.currency as string | null) ?? "USD"
  const money = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${moneda}`
  const num = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 })

  // Lo que se pide a Meta en vivo (alcance, audiencia, ubicaciones) cubre
  // exactamente las campañas cuyo gasto está registrado en el rango: así
  // cuadra con la inversión del reporte, también en ciclos ya cerrados.
  const adIdsInRange = new Set(stats.map((r) => r.ad_id))
  const campaignIds = [...new Set((ads ?? []).filter((x) => adIdsInRange.has(x.ad_id)).map((x) => x.campaign_id).filter((id): id is string => !!id))]

  // Período anterior de la misma duración, para comparar.
  const len = daysBetween(start, end)
  const prevStart = isoAdd(start, -len), prevEnd = isoAdd(start, -1)
  const [prevStats, reach] = await Promise.all([
    statsInRange(supabase, projectId, prevStart, prevEnd),
    campaignIds.length === 0 ? null : fetchRangeReach({
      accountId: (integration?.account_id as string | null) ?? null,
      token: process.env.META_SYSTEM_USER_TOKEN ?? null,
      campaignIds,
      since: start, until: end,
    }),
  ])

  const t = sum(stats), p = sum(prevStats)
  const type = stats.find((r) => r.results_type)?.results_type ?? null
  const label = resultLabel(type)
  const singular = RESULT_SINGULAR[label] ?? "resultado"
  const cpr = t.results > 0 ? t.spend / t.results : null
  const prevCpr = p.results > 0 ? p.spend / p.results : null
  const ctr = t.impressions > 0 ? (t.clicks / t.impressions) * 100 : null
  const prevCtr = p.impressions > 0 ? (p.clicks / p.impressions) * 100 : null
  const hasPrev = p.spend > 0

  const canales: ReportChannel[] = []
  if (t.spend > 0) {
    const filas: ReportRow[] = [
      { metrica: "Gasto total", valor: money(t.spend), delta: hasPrev ? delta(t.spend, p.spend) && { ...delta(t.spend, p.spend)!, tono: "neu" } : null },
      { metrica: "Impresiones", valor: num(t.impressions) },
    ]
    if (reach) {
      filas.push({ metrica: "Alcance", valor: num(reach.reach) })
      filas.push({ metrica: "Frecuencia", valor: reach.frequency.toFixed(2) })
    }
    filas.push({ metrica: "CPM promedio", valor: t.impressions ? money((t.spend / t.impressions) * 1000) : "—" })
    if (t.clicks > 0) {
      filas.push({ metrica: "Clics al enlace", valor: num(t.clicks) })
      filas.push({ metrica: "CTR (enlace)", valor: ctr !== null ? `${ctr.toFixed(2)}%` : "—", delta: hasPrev ? delta(ctr, prevCtr) : null })
      filas.push({ metrica: "CPC promedio", valor: money(t.spend / t.clicks) })
    }
    filas.push({ metrica: label, valor: num(t.results), delta: hasPrev ? delta(t.results, p.results) : null })
    filas.push({ metrica: `Costo por ${singular}`, valor: cpr !== null ? money(cpr) : "—", delta: hasPrev ? delta(cpr, prevCpr, true) : null })
    canales.push({ key: "meta", nombre: "Meta Ads — Facebook / Instagram", manual: false, filas, gasto: t.spend, resultados: t.results })
  }

  // Campañas manuales (TikTok, Pinterest…): lo del rango sale de sus capturas acumuladas.
  const { data: manual } = await supabase.from("manual_campaigns")
    .select("name, channel, result_type, start_date, end_date, snapshots:manual_campaign_snapshots(id, as_of, spend, impressions, clicks, results)")
    .eq("project_id", projectId).lte("start_date", end)
  const manualByChannel = new Map<string, { spend: number; impressions: number; clicks: number; results: number; resultType: string | null; campaigns: ReportCampaign[] }>()
  for (const m of (manual ?? []) as { name: string; channel: string; result_type: string | null; end_date: string | null; snapshots: ManualSnapshot[] }[]) {
    if (m.end_date && m.end_date < start) continue
    const snaps = (m.snapshots ?? []).map((s) => ({ ...s, spend: Number(s.spend), impressions: s.impressions === null ? null : Number(s.impressions), clicks: s.clicks === null ? null : Number(s.clicks), results: s.results === null ? null : Number(s.results) }))
    const { totals } = totalsForRange(snaps, start, end)
    if (!totals || totals.spend <= 0) continue
    const c = manualByChannel.get(m.channel) ?? { spend: 0, impressions: 0, clicks: 0, results: 0, resultType: m.result_type, campaigns: [] }
    c.spend += totals.spend; c.impressions += totals.impressions ?? 0; c.clicks += totals.clicks ?? 0; c.results += totals.results ?? 0
    c.campaigns.push({ nombre: m.name, canal: m.channel, gasto: totals.spend, resultados: totals.results ?? 0, costoPorResultado: totals.results ? totals.spend / totals.results : null })
    manualByChannel.set(m.channel, c)
  }
  for (const [channel, c] of manualByChannel) {
    const rl = c.resultType ? c.resultType.charAt(0).toUpperCase() + c.resultType.slice(1) : "Resultados"
    const filas: ReportRow[] = [{ metrica: "Gasto total", valor: money(c.spend) }]
    if (c.impressions) filas.push({ metrica: "Impresiones", valor: num(c.impressions) }, { metrica: "CPM promedio", valor: money((c.spend / c.impressions) * 1000) })
    if (c.clicks) filas.push({ metrica: "Clics", valor: num(c.clicks) })
    if (c.clicks && c.impressions) filas.push({ metrica: "CTR", valor: `${((c.clicks / c.impressions) * 100).toFixed(2)}%` })
    if (c.results) filas.push({ metrica: rl, valor: num(c.results) }, { metrica: "Costo por resultado", valor: money(c.spend / c.results) })
    canales.push({ key: channel, nombre: channel, manual: true, filas, gasto: c.spend, resultados: c.results })
  }

  const totalSpend = canales.reduce((n, c) => n + c.gasto, 0)
  const totalResults = canales.reduce((n, c) => n + c.resultados, 0)
  const consolidado: ReportRow[] | null = canales.length > 1 ? [
    { metrica: "Gasto total combinado", valor: money(totalSpend) },
    { metrica: "Total de resultados", valor: num(totalResults) },
    { metrica: "Costo por resultado combinado", valor: totalResults ? money(totalSpend / totalResults) : "—" },
  ] : null

  // Por campaña y por anuncio (Meta).
  const adById = new Map((ads ?? []).map((a) => [a.ad_id as string, a]))
  const byAd = new Map<string, StatRow[]>()
  for (const r of stats) (byAd.get(r.ad_id) ?? byAd.set(r.ad_id, []).get(r.ad_id)!).push(r)
  const byCampaign = new Map<string, { nombre: string; spend: number; results: number }>()
  for (const [adId, rows] of byAd) {
    const a = adById.get(adId)
    const key = (a?.campaign_id as string) ?? "sin-campaña"
    const s = sum(rows)
    const c = byCampaign.get(key) ?? { nombre: (a?.campaign_name as string) ?? "Campaña", spend: 0, results: 0 }
    c.spend += s.spend; c.results += s.results
    byCampaign.set(key, c)
  }
  const campanas: ReportCampaign[] = [
    ...[...byCampaign.values()].filter((c) => c.spend > 0).map((c) => ({ nombre: c.nombre, canal: "Meta Ads", gasto: c.spend, resultados: c.results, costoPorResultado: c.results ? c.spend / c.results : null })),
    ...[...manualByChannel.values()].flatMap((c) => c.campaigns),
  ].sort((a, b) => b.gasto - a.gasto)

  // Creativos: top 6 por resultados, con el asset del dashboard si está vinculado.
  const adIds = [...byAd.keys()]
  const { data: links } = adIds.length
    ? await supabase.from("creative_asset_meta_ads").select("meta_ad_id, asset:creative_assets(thumbnail_path, file_path, asset_url, file_type, concept:creative_concepts(name))").eq("project_id", projectId).in("meta_ad_id", adIds)
    : { data: [] }
  const linkByAd = new Map((links ?? []).map((l) => [l.meta_ad_id as string, l.asset as unknown as { thumbnail_path: string | null; file_path: string | null; asset_url: string | null; file_type: string | null; concept: { name: string | null } | null } | null]))
  const creativosAll: ReportCreative[] = [...byAd.entries()].map(([adId, rows]) => {
    const s = sum(rows)
    const a = adById.get(adId)
    const asset = linkByAd.get(adId)
    const assetThumb = asset?.thumbnail_path ? ASSET_BASE + asset.thumbnail_path : asset?.file_type !== "video" && asset?.file_path ? ASSET_BASE + asset.file_path : null
    return {
      adId,
      adName: (a?.ad_name as string) ?? "Anuncio",
      campaign: (a?.campaign_name as string) ?? null,
      concept: asset?.concept?.name ?? null,
      thumbUrl: assetThumb ?? (a?.thumbnail_url as string | null) ?? (a?.image_url as string | null) ?? null,
      gasto: s.spend, resultados: s.results,
      costoPorResultado: s.results ? s.spend / s.results : null,
      ctr: s.impressions ? (s.clicks / s.impressions) * 100 : null,
      ganador: false,
    }
  }).filter((c) => c.gasto > 0).sort((x, y) => y.resultados - x.resultados || (x.costoPorResultado ?? 1e9) - (y.costoPorResultado ?? 1e9))
  const creativos = creativosAll.slice(0, 6)
  if (creativos[0]?.resultados) creativos[0].ganador = true

  const entregables = await deliverablesInRange(supabase, projectId, start, end)

  // ── Visual: números clave, tendencia, embudo, audiencia, ubicaciones, saturación ──
  const visual = await buildVisual({
    t, p, hasPrev, cpr, prevCpr, label, singular, money, num, canales, reach, stats, start, end,
    accountId: (integration?.account_id as string | null) ?? null,
    campaignIds, resultType: type, creativos,
  })

  return {
    cliente: customer?.company || customer?.name || (project?.name as string) || "Cliente",
    periodo: { start, end, label: formatCycleRange(start, end) },
    generadoEl: new Date().toISOString(),
    moneda,
    resultadoLabel: label,
    canales,
    consolidado,
    campanas,
    // Solo tenía sentido cuando las campañas se elegían a mano; los reportes
    // viejos la conservan en su foto.
    campanasSinGasto: [],
    creativos,
    entregables,
    previo: hasPrev ? { label: formatCycleRange(prevStart, prevEnd), gasto: p.spend, resultados: p.results, costoPorResultado: prevCpr } : null,
    ...visual,
  }
}

type Totals = ReturnType<typeof sum>

// Secciones visuales del reporte. Lo de Meta que no se guarda en la
// sincronización (visitas, edad/género, ubicaciones, video, diagnóstico) se pide
// aquí; si falla, esa sección queda vacía y el reporte sale sin ella.
async function buildVisual(x: {
  t: Totals; p: Totals; hasPrev: boolean; cpr: number | null; prevCpr: number | null
  label: string; singular: string; money: (v: number) => string; num: (v: number) => string
  canales: ReportChannel[]; reach: { reach: number; frequency: number } | null; stats: StatRow[]
  start: string; end: string; accountId: string | null; campaignIds: string[]; resultType: string | null
  creativos: ReportCreative[]
}): Promise<Pick<ReportData, "kpis" | "diario" | "embudo" | "audiencia" | "ubicaciones" | "saturacion">> {
  const { t, p, hasPrev, cpr, prevCpr, label, singular, money, num, canales } = x

  // Números clave. Con varios canales: totales combinados (sin comparación,
  // porque el periodo anterior solo existe para Meta).
  const multi = canales.length > 1
  const totalSpend = canales.reduce((n, c) => n + c.gasto, 0)
  const totalResults = canales.reduce((n, c) => n + c.resultados, 0)
  const kpis: ReportKpi[] = []
  if (totalSpend > 0) {
    kpis.push({ etiqueta: multi ? "Inversión (todos los canales)" : "Inversión", valor: money(multi ? totalSpend : t.spend), delta: !multi && hasPrev ? neutral(delta(t.spend, p.spend)) : null })
    kpis.push({ etiqueta: multi ? `${label} (todos los canales)` : label, valor: num(multi ? totalResults : t.results), delta: !multi && hasPrev ? delta(t.results, p.results) : null })
    const c = multi ? (totalResults ? totalSpend / totalResults : null) : cpr
    kpis.push({ etiqueta: `Costo por ${singular}`, valor: c !== null ? money(c) : "—", delta: !multi && hasPrev ? delta(cpr, prevCpr, true) : null })
    if (t.value > 0 && t.spend > 0) {
      const roas = t.value / t.spend
      const prevRoas = p.value > 0 && p.spend > 0 ? p.value / p.spend : null
      kpis.push({ etiqueta: "ROAS (Meta)", valor: `${roas.toFixed(2)}x`, delta: hasPrev ? delta(roas, prevRoas) : null })
    }
  }

  // Tendencia: un punto por día del rango (hasta hoy), con ceros donde no hubo gasto.
  const today = new Date().toISOString().slice(0, 10)
  const last = x.end < today ? x.end : today
  const byDate = new Map<string, { gasto: number; resultados: number; impresiones: number }>()
  for (const r of x.stats) {
    const d = byDate.get(r.date) ?? { gasto: 0, resultados: 0, impresiones: 0 }
    d.gasto += Number(r.spend ?? 0); d.resultados += Number(r.results ?? 0); d.impresiones += Number(r.impressions ?? 0)
    byDate.set(r.date, d)
  }
  const diario: NonNullable<ReportData["diario"]> = []
  for (let d = x.start; d <= last; d = isoAdd(d, 1)) diario.push({ fecha: d, ...(byDate.get(d) ?? { gasto: 0, resultados: 0, impresiones: 0 }) })

  // Saturación: frecuencia deduplicada del periodo + CPM primera vs. segunda mitad.
  let saturacion: ReportData["saturacion"] = null
  if (t.impressions > 0) {
    const half = Math.floor(diario.length / 2)
    const cpmOf = (rows: typeof diario) => {
      const g = rows.reduce((n, r) => n + r.gasto, 0), i = rows.reduce((n, r) => n + r.impresiones, 0)
      return i > 0 ? (g / i) * 1000 : null
    }
    const cpmPrimera = half >= 3 ? cpmOf(diario.slice(0, half)) : null
    const cpmSegunda = half >= 3 ? cpmOf(diario.slice(half)) : null
    const frecuencia = x.reach?.frequency ?? null
    const partes: string[] = []
    if (frecuencia !== null) partes.push(`Cada persona alcanzada vio los anuncios ${frecuencia.toFixed(1)} veces en promedio${frecuencia >= 3.5 ? ": señal de saturación, conviene renovar creativos o ampliar la audiencia." : frecuencia < 1.5 ? ": todavía hay margen para mostrarlos más." : ": un nivel sano."}`)
    if (cpmPrimera && cpmSegunda) {
      const ch = ((cpmSegunda - cpmPrimera) / cpmPrimera) * 100
      partes.push(Math.abs(ch) < 5 ? "El costo por mil impresiones se mantuvo estable durante el periodo." : `El costo por mil impresiones ${ch > 0 ? "subió" : "bajó"} ${Math.abs(ch).toFixed(0)}% en la segunda mitad del periodo.`)
    }
    if (partes.length) saturacion = { frecuencia, cpmPrimera, cpmSegunda, nota: partes.join(" ") }
  }

  // Lo que se pide a Meta en vivo.
  const token = process.env.META_SYSTEM_USER_TOKEN
  const ins = x.accountId && token && t.spend > 0
    ? await fetchReportInsights({
        accountId: x.accountId, token, campaignIds: x.campaignIds, since: x.start, until: x.end,
        resultType: x.resultType, adIds: x.creativos.map((c) => c.adId).filter((id): id is string => !!id),
      }).catch(() => null)
    : null

  const embudo = t.impressions > 0 && x.resultType !== "reach" && x.resultType !== "impressions"
    ? { impresiones: t.impressions, clics: t.clicks, visitas: ins?.visitas ?? null, resultados: t.results }
    : null

  // Ubicaciones: las que pesan menos de 3% de la inversión se juntan en «Otras».
  let ubicaciones = ins?.ubicaciones ?? null
  if (ubicaciones?.length) {
    const total = ubicaciones.reduce((n, u) => n + u.gasto, 0)
    const main = ubicaciones.filter((u) => u.gasto / total >= 0.03)
    const rest = ubicaciones.filter((u) => u.gasto / total < 0.03)
    if (rest.length) main.push({ nombre: "Otras", gasto: rest.reduce((n, u) => n + u.gasto, 0), resultados: rest.reduce((n, u) => n + u.resultados, 0) })
    ubicaciones = main
  }

  // Video y diagnóstico por creativo (los que tienen datos).
  for (const c of x.creativos) {
    const v = c.adId ? ins?.porAnuncio.get(c.adId) : undefined
    if (!v) continue
    const pct = (a: number | null, b: number | null) => (a !== null && b ? (a / b) * 100 : null)
    if (v.vistas3s && v.impresiones) c.video = { gancho: pct(v.vistas3s, v.impresiones), retencion: pct(v.thruplays, v.vistas3s), completado: pct(v.p100, v.vistas3s) }
    if (v.calidad || v.interaccion || v.conversion) c.calidad = { calidad: v.calidad, interaccion: v.interaccion, conversion: v.conversion }
  }

  return { kpis, diario, embudo, audiencia: ins?.audiencia ?? null, ubicaciones, saturacion }
}

// Variación del gasto: se muestra pero no es "buena" ni "mala".
function neutral(d: ReportRow["delta"]): ReportRow["delta"] {
  return d ? { ...d, tono: "neu" } : null
}

// ── Narrativa ─────────────────────────────────────────────────────────
// Las reglas salen de lo que el dashboard sí sabe: cada cifra citada tiene
// que existir en los datos; lo cualitativo (inbox, llamadas) solo si viene
// en las notas del equipo.
async function draftSections(data: ReportData, notes: string, projectCtx = ""): Promise<ReportSections> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")
  const client = anthropicClient({ feature: "reportes.generar" }, { apiKey })

  const system = `Eres el estratega de paid media de Alpha Marino y escribes el reporte para el cliente, en español, con tono claro y directo (sin jerga de agencia, sin disculpas, sin relleno).

REGLAS DE DATOS (obligatorias):
- Solo puedes citar cifras que aparezcan en DATOS. Nunca inventes métricas, porcentajes ni resultados de negocio (ventas, ROAS) que no estén ahí.
- Lo cualitativo (qué dijo el cliente, sentimiento del inbox, calidad de leads) solo si viene en NOTAS DEL EQUIPO; atribúyelo ("el cliente confirmó…").
- Si hay "previo", compara contra él con los deltas dados; si no, no compares.
- Usa la moneda indicada y el nombre del resultado tal cual (ej. "conversaciones iniciadas").

SECCIONES:
- resumen: 3-4 oraciones. ¿Fue un buen período? El número más importante. Qué necesita atención. Si las notas traen un hecho de negocio relevante, inclúyelo.
- que_funciono: 2-4 viñetas "Canal — campaña/creativo/concepto: dato + por qué funcionó". Usa campañas y creativos de DATOS (el ganador primero).
- que_no_funciono: 1-3 viñetas "Canal — elemento: dato + causa probable". Si nada salió mal, oportunidades concretas de mejora.
- contexto: máximo 120 palabras: qué campañas tuvieron gasto, cuáles no (campanasSinGasto), canales activos, y entregables del período si los hay. No repitas el resumen.
- siguientes_pasos: 3-5 acciones concretas en primera persona del plural, con cifras cuando haya base (ej. costo por resultado objetivo). Integra lo que digan las notas.
- nota_cierre: vacío salvo que las notas indiquen algo pendiente del cliente (ej. cifras que debe compartir).

Responde ÚNICAMENTE con JSON: {"resumen": "", "que_funciono": [""], "que_no_funciono": [""], "contexto": "", "siguientes_pasos": [""], "nota_cierre": ""}`

  const msg = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 4096,
    system,
    messages: [{ role: "user", content: `DATOS:\n${JSON.stringify({ ...data, creativos: data.creativos.map(({ thumbUrl: _t, ...c }) => { void _t; return c }) }, null, 1)}\n\nNOTAS DEL EQUIPO:\n${notes.trim() || "(sin notas)"}${projectCtx ? `\n\n${projectCtx}` : ""}` }],
  })
  const s = parseAiJson<Partial<ReportSections>>(msg, "draftReportSections")
  return {
    resumen: s.resumen ?? "",
    que_funciono: s.que_funciono ?? [],
    que_no_funciono: s.que_no_funciono ?? [],
    contexto: s.contexto ?? "",
    siguientes_pasos: s.siguientes_pasos ?? [],
    nota_cierre: s.nota_cierre ?? "",
  }
}

// ── CRUD ──────────────────────────────────────────────────────────────
// `sections` (solo MCP): la narrativa ya escrita por quien llama; si viene,
// no se pide el borrador a la IA. Los campos que falten quedan vacíos.
export async function createReport(projectId: string, input: { start: string; end: string; notes: string; cycleId?: string | null; sections?: Partial<ReportSections> }, actingProfileId?: string): Promise<string> {
  const a = await auth(actingProfileId)
  await requireProjectAccess(a, projectId)
  const { supabase, userId } = a
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.start) || !/^\d{4}-\d{2}-\d{2}$/.test(input.end) || input.end < input.start) throw new Error("Rango de fechas inválido")
  const data = await buildReportData(projectId, input.start, input.end, actingProfileId)
  if (!data.canales.length) throw new Error("No hay gasto registrado en ese rango (Meta ni campañas manuales).")
  const sections: ReportSections = input.sections
    ? { ...EMPTY_SECTIONS, ...input.sections }
    : await draftSections(data, input.notes, contextBlock(await getProjectContext(projectId, { since: input.start, until: input.end })))
  const { data: row, error } = await supabase.from("paid_media_reports").insert({
    project_id: projectId, cycle_id: input.cycleId ?? null, start_date: input.start, end_date: input.end,
    title: `Reporte ${data.periodo.label}`, notes: input.notes.trim() || null, data, sections, created_by: userId,
  }).select("id").single()
  if (error) throw new Error(error.message.includes("paid_media_reports") ? "Falta correr la migración 106 en Supabase" : error.message)
  revalidatePath(`/projects/${projectId}`)
  return row.id as string
}

export async function getReports(projectId: string, actingProfileId?: string): Promise<Pick<PaidMediaReport, "id" | "title" | "start_date" | "end_date" | "status" | "created_at" | "delivered_at">[]> {
  const a = await auth(actingProfileId)
  await requireProjectAccess(a, projectId)
  const { supabase } = a
  const { data, error } = await supabase.from("paid_media_reports").select("id, title, start_date, end_date, status, created_at, delivered_at")
    .eq("project_id", projectId).order("created_at", { ascending: false })
  if (error) return []
  return data ?? []
}

export async function getReport(id: string, actingProfileId?: string): Promise<PaidMediaReport | null> {
  const a = await auth(actingProfileId)
  const { data } = await a.supabase.from("paid_media_reports").select("*").eq("id", id).maybeSingle()
  if (data) await requireProjectAccess(a, data.project_id as string)
  return (data as PaidMediaReport | null) ?? null
}

export async function saveReportSections(id: string, sections: ReportSections, notes?: string, actingProfileId?: string): Promise<void> {
  const { supabase } = await auth(actingProfileId)
  if (actingProfileId && !(await getReport(id, actingProfileId))) throw new Error("Reporte no encontrado")
  const { error } = await supabase.from("paid_media_reports").update({ sections, ...(notes !== undefined ? { notes } : {}), updated_at: new Date().toISOString() }).eq("id", id)
  if (error) throw new Error(error.message)
}

// Vuelve a escribir la narrativa (con notas nuevas); opcionalmente refresca los números.
export async function regenerateReport(id: string, notes: string, refreshData: boolean, actingProfileId?: string): Promise<PaidMediaReport> {
  const { supabase } = await auth(actingProfileId)
  const current = await getReport(id, actingProfileId)
  if (!current) throw new Error("Reporte no encontrado")
  const data = refreshData ? await buildReportData(current.project_id, current.start_date, current.end_date, actingProfileId) : current.data
  const sections = await draftSections(data, notes, contextBlock(await getProjectContext(current.project_id, { since: current.start_date, until: current.end_date })))
  // Los ajustes de tablas (nombres, filas ocultas) y qué secciones se incluyen
  // son decisiones del usuario: se conservan.
  if (current.sections?.tablas) sections.tablas = current.sections.tablas
  if (current.sections?.secciones) sections.secciones = current.sections.secciones
  const { data: row, error } = await supabase.from("paid_media_reports")
    .update({ data, sections, notes: notes.trim() || null, updated_at: new Date().toISOString() }).eq("id", id).select("*").single()
  if (error) throw new Error(error.message)
  return row as PaidMediaReport
}

// Vuelve a leer SOLO los entregables del dashboard (p. ej. se marcaron como
// cumplidos después de generar el reporte). No toca la narrativa, los demás
// números ni los ajustes de tablas (renombres y filas ocultas van por texto).
export async function refreshReportDeliverables(id: string, actingProfileId?: string): Promise<PaidMediaReport> {
  const a = await auth(actingProfileId)
  const current = await getReport(id, actingProfileId)
  if (!current) throw new Error("Reporte no encontrado")
  await requireProjectAccess(a, current.project_id)
  const entregables = await deliverablesInRange(a.supabase, current.project_id, current.start_date, current.end_date)
  const data: ReportData = { ...current.data, entregables }
  const { data: row, error } = await a.supabase.from("paid_media_reports")
    .update({ data, updated_at: new Date().toISOString() }).eq("id", id).select("*").single()
  if (error) throw new Error(error.message)
  return row as PaidMediaReport
}

export async function setReportDelivered(id: string, delivered: boolean, actingProfileId?: string): Promise<void> {
  const { supabase } = await auth(actingProfileId)
  if (actingProfileId && !(await getReport(id, actingProfileId))) throw new Error("Reporte no encontrado")
  const { data, error } = await supabase.from("paid_media_reports")
    .update({ status: delivered ? "delivered" : "draft", delivered_at: delivered ? new Date().toISOString() : null }).eq("id", id).select("project_id").single()
  if (error) throw new Error(error.message)
  revalidatePath(`/projects/${data.project_id}`)
}

export async function deleteReport(id: string): Promise<void> {
  const { supabase } = await auth()
  const { data } = await supabase.from("paid_media_reports").select("project_id").eq("id", id).maybeSingle()
  const { error } = await supabase.from("paid_media_reports").delete().eq("id", id)
  if (error) throw new Error(error.message)
  if (data?.project_id) revalidatePath(`/projects/${data.project_id}`)
}
