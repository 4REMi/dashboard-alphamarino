// Datos de Meta que solo usa el reporte de paid media y que no se guardan en la
// sincronización diaria: se piden al generar el reporte (como el alcance
// deduplicado). SIN "use server": no es un endpoint; lo llama buildReportData.
//
// Todo es tolerante a fallos: si una consulta falla (permisos, campo no
// disponible), esa parte vuelve null y el reporte sale sin esa sección.

const META_BASE = "https://graph.facebook.com/v21.0"

export type Genero = "Mujeres" | "Hombres"

export interface AdVideoQuality {
  impresiones: number
  vistas3s: number | null
  thruplays: number | null
  p25: number | null
  p50: number | null
  p75: number | null
  p100: number | null
  // Diagnóstico de Meta (solo anuncios con suficientes impresiones).
  calidad: string | null
  interaccion: string | null
  conversion: string | null
}

export interface ReportInsights {
  // Visitas a la página de destino (landing_page_view) del periodo.
  visitas: number | null
  audiencia: { edad: string; genero: Genero; gasto: number; resultados: number }[] | null
  ubicaciones: { nombre: string; gasto: number; resultados: number }[] | null
  porAnuncio: Map<string, AdVideoQuality>
}

type Action = { action_type: string; value: string }
type Row = Record<string, unknown> & { actions?: Action[] }

const actionValue = (list: unknown, type: string): number | null => {
  const hit = (list as Action[] | undefined)?.find((a) => a.action_type === type)
  return hit ? Number(hit.value) : null
}
const firstValue = (list: unknown): number | null => {
  const arr = list as Action[] | undefined
  return arr && arr.length ? arr.reduce((n, a) => n + Number(a.value ?? 0), 0) : null
}

// Resultados de una fila con el mismo tipo que usa el resto del reporte:
// un campo (reach/impressions) o un tipo de acción.
function resultsOf(row: Row, resultType: string | null): number {
  if (!resultType) return 0
  if (resultType === "reach" || resultType === "impressions") return Number(row[resultType] ?? 0)
  return actionValue(row.actions, resultType) ?? 0
}

async function insights(accountId: string, token: string, params: Record<string, string>): Promise<Row[] | null> {
  const url = new URL(`${META_BASE}/act_${accountId}/insights`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  url.searchParams.set("limit", "500")
  url.searchParams.set("access_token", token)
  const out: Row[] = []
  try {
    let next: string | null = url.toString()
    for (let page = 0; next && page < 10; page++) {
      const json = (await (await fetch(next, { cache: "no-store", signal: AbortSignal.timeout(20000) })).json()) as { data?: Row[]; error?: unknown; paging?: { next?: string } }
      if (json.error || !json.data) return out.length ? out : null
      out.push(...json.data)
      next = json.paging?.next ?? null
    }
    return out
  } catch {
    return out.length ? out : null
  }
}

// Nombres claros de ubicaciones (publisher_platform + platform_position).
const PLACEMENTS: Record<string, string> = {
  "instagram|instagram_reels": "Reels de Instagram",
  "instagram|instagram_stories": "Historias de Instagram",
  "instagram|feed": "Feed de Instagram",
  "instagram|instagram_explore": "Explorar de Instagram",
  "instagram|instagram_explore_grid_home": "Explorar de Instagram",
  "instagram|instagram_profile_feed": "Perfil de Instagram",
  "instagram|instagram_search": "Búsqueda de Instagram",
  "facebook|feed": "Feed de Facebook",
  "facebook|facebook_reels": "Reels de Facebook",
  "facebook|facebook_reels_overlay": "Reels de Facebook",
  "facebook|facebook_stories": "Historias de Facebook",
  "facebook|story": "Historias de Facebook",
  "facebook|marketplace": "Marketplace",
  "facebook|video_feeds": "Videos de Facebook",
  "facebook|instream_video": "Videos in-stream de Facebook",
  "facebook|right_hand_column": "Columna derecha de Facebook",
  "facebook|search": "Búsqueda de Facebook",
  "facebook|facebook_profile_feed": "Perfil de Facebook",
  "messenger|messenger_inbox": "Messenger",
  "messenger|messenger_stories": "Messenger",
  "threads|threads_feed": "Threads",
}
const placementName = (platform: string, position: string) =>
  PLACEMENTS[`${platform}|${position}`] ?? (platform === "audience_network" ? "Audience Network" : `${platform.charAt(0).toUpperCase()}${platform.slice(1)} · ${position.replace(/_/g, " ")}`)

const RANKING: Record<string, string> = {
  ABOVE_AVERAGE: "Arriba del promedio",
  AVERAGE: "En el promedio",
  BELOW_AVERAGE_35: "Abajo del promedio",
  BELOW_AVERAGE_20: "Abajo del promedio",
  BELOW_AVERAGE_10: "Muy abajo del promedio",
}
const ranking = (v: unknown) => (typeof v === "string" ? RANKING[v] ?? null : null)

export async function fetchReportInsights(opts: {
  accountId: string
  token: string
  campaignIds: string[]
  since: string
  until: string
  resultType: string | null
  adIds: string[]
}): Promise<ReportInsights> {
  const today = new Date().toISOString().slice(0, 10)
  const base: Record<string, string> = {
    time_range: JSON.stringify({ since: opts.since, until: opts.until > today ? today : opts.until }),
  }
  if (opts.campaignIds.length) base.filtering = JSON.stringify([{ field: "campaign.id", operator: "IN", value: opts.campaignIds }])
  const resultField = opts.resultType === "reach" || opts.resultType === "impressions" ? `,${opts.resultType}` : ""

  const [funnel, ageGender, placements, perAd] = await Promise.all([
    insights(opts.accountId, opts.token, { ...base, fields: "actions" }),
    insights(opts.accountId, opts.token, { ...base, fields: `spend,actions${resultField}`, breakdowns: "age,gender" }),
    insights(opts.accountId, opts.token, { ...base, fields: `spend,actions${resultField}`, breakdowns: "publisher_platform,platform_position" }),
    opts.adIds.length
      ? insights(opts.accountId, opts.token, {
          ...base,
          level: "ad",
          filtering: JSON.stringify([{ field: "ad.id", operator: "IN", value: opts.adIds }]),
          fields: "ad_id,impressions,actions,video_thruplay_watched_actions,video_p25_watched_actions,video_p50_watched_actions,video_p75_watched_actions,video_p100_watched_actions,quality_ranking,engagement_rate_ranking,conversion_rate_ranking",
        })
      : Promise.resolve([] as Row[]),
  ])

  const visitas = funnel ? (actionValue(funnel[0]?.actions, "landing_page_view") ?? null) : null

  const audiencia = ageGender
    ? ageGender
        .filter((r) => r.gender === "female" || r.gender === "male")
        .map((r) => ({
          edad: String(r.age ?? ""),
          genero: (r.gender === "female" ? "Mujeres" : "Hombres") as Genero,
          gasto: Number(r.spend ?? 0),
          resultados: resultsOf(r, opts.resultType),
        }))
        .filter((r) => r.edad && r.gasto > 0)
    : null

  let ubicaciones: ReportInsights["ubicaciones"] = null
  if (placements) {
    const byName = new Map<string, { gasto: number; resultados: number }>()
    for (const r of placements) {
      const name = placementName(String(r.publisher_platform ?? ""), String(r.platform_position ?? ""))
      const cur = byName.get(name) ?? { gasto: 0, resultados: 0 }
      cur.gasto += Number(r.spend ?? 0)
      cur.resultados += resultsOf(r, opts.resultType)
      byName.set(name, cur)
    }
    ubicaciones = [...byName.entries()].map(([nombre, v]) => ({ nombre, ...v })).filter((u) => u.gasto > 0).sort((a, b) => b.gasto - a.gasto)
  }

  const porAnuncio = new Map<string, AdVideoQuality>()
  for (const r of perAd ?? []) {
    const adId = String(r.ad_id ?? "")
    if (!adId) continue
    porAnuncio.set(adId, {
      impresiones: Number(r.impressions ?? 0),
      vistas3s: actionValue(r.actions, "video_view"),
      thruplays: firstValue(r.video_thruplay_watched_actions),
      p25: firstValue(r.video_p25_watched_actions),
      p50: firstValue(r.video_p50_watched_actions),
      p75: firstValue(r.video_p75_watched_actions),
      p100: firstValue(r.video_p100_watched_actions),
      calidad: ranking(r.quality_ranking),
      interaccion: ranking(r.engagement_rate_ranking),
      conversion: ranking(r.conversion_rate_ranking),
    })
  }

  return { visitas, audiencia, ubicaciones, porAnuncio }
}

// Alcance y frecuencia deduplicados del rango (lo mismo que getMetaRangeReach
// en lib/actions/meta.ts, pero recibe la cuenta y campañas ya leídas): así
// el reporte no depende de la sesión del navegador y funciona igual desde el
// MCP. null si no hay cuenta/token o si Meta falla.
export async function fetchRangeReach(opts: {
  accountId: string | null
  token: string | null
  campaignIds: string[]
  since: string
  until: string
}): Promise<{ reach: number; frequency: number } | null> {
  if (!opts.accountId || !opts.token) return null
  const today = new Date().toISOString().slice(0, 10)
  const params: Record<string, string> = {
    fields: "reach,frequency",
    time_range: JSON.stringify({ since: opts.since, until: opts.until > today ? today : opts.until }),
  }
  if (opts.campaignIds.length) params.filtering = JSON.stringify([{ field: "campaign.id", operator: "IN", value: opts.campaignIds }])
  const rows = await insights(opts.accountId, opts.token, params)
  const row = rows?.[0]
  if (!row) return null
  return { reach: Number(row.reach ?? 0), frequency: Number(row.frequency ?? 0) }
}
