// Gráficos del reporte como SVG (texto). Funciones puras: el mismo dibujo sirve
// para la vista web, el PDF (impresión) y el Word (se convierte a PNG con
// sharp). Colores del diseño canónico de Alpha Marino (negro + #1565C0).
import type { ReportData } from "@/lib/reports/types"

const ACCENT = "#1565C0"
const ACCENT_SOFT = "#9DBFE8"
const INK = "#0A0A0A"
const MUTE = "#7A7A7A"
const LINE = "#DEDEDE"
const FONT = "Poppins, Arial, Helvetica, sans-serif"

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const compact = (v: number) => v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 10_000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`
const money = (v: number) => `$${v >= 1000 ? compact(v) : v.toFixed(v < 100 ? 2 : 0)}`
// Ejes: sin centavos salvo en escalas pequeñas.
const axisMoney = (v: number, max: number) => (max >= 20 ? `$${v >= 1000 ? compact(v) : Math.round(v)}` : money(v))
const text = (x: number, y: number, s: string, o: { size?: number; fill?: string; anchor?: "start" | "middle" | "end"; weight?: number } = {}) =>
  `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${FONT}" font-size="${o.size ?? 11}" fill="${o.fill ?? MUTE}" text-anchor="${o.anchor ?? "start"}"${o.weight ? ` font-weight="${o.weight}"` : ""}>${esc(s)}</text>`
const svg = (w: number, h: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img"><rect width="${w}" height="${h}" fill="#FFFFFF"/>${body}</svg>`

/** Barras: inversión por día. Línea: costo por resultado acumulado (suaviza los días sueltos). */
export function trendSvg(diario: NonNullable<ReportData["diario"]>, resultLabel: string): string {
  const W = 720, H = 240, L = 48, R = 56, T = 34, B = 30
  const cw = W - L - R, ch = H - T - B
  const n = diario.length
  const maxSpend = Math.max(1, ...diario.map((d) => d.gasto))
  let accS = 0, accR = 0
  const cum = diario.map((d) => { accS += d.gasto; accR += d.resultados; return accR > 0 ? accS / accR : null })
  const cprVals = cum.filter((v): v is number => v !== null)
  const maxCpr = cprVals.length ? Math.max(...cprVals) * 1.15 : 1
  const bw = (cw / n) * 0.7
  const x = (i: number) => L + (cw / n) * (i + 0.5)
  let body = ""
  // Rejilla y ejes
  for (let k = 0; k <= 3; k++) {
    const y = T + ch - (ch * k) / 3
    body += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="${LINE}" stroke-width="1"/>`
    body += text(L - 6, y + 4, axisMoney((maxSpend * k) / 3, maxSpend), { anchor: "end", size: 10 })
    if (cprVals.length) body += text(W - R + 6, y + 4, axisMoney((maxCpr * k) / 3, maxCpr), { size: 10, fill: INK })
  }
  // Barras de inversión
  diario.forEach((d, i) => {
    const h = (d.gasto / maxSpend) * ch
    if (h > 0) body += `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${(T + ch - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${ACCENT_SOFT}"/>`
  })
  // Línea de costo por resultado acumulado
  const pts = cum.map((v, i) => (v === null ? null : `${x(i).toFixed(1)},${(T + ch - (v / maxCpr) * ch).toFixed(1)}`)).filter(Boolean)
  if (pts.length > 1) body += `<polyline points="${pts.join(" ")}" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`
  // Fechas (unas cuantas)
  const step = Math.max(1, Math.ceil(n / 8))
  diario.forEach((d, i) => {
    // La última fecha siempre; la anterior del paso se salta si quedaría encimada.
    if ((i % step === 0 && n - 1 - i >= step / 2) || i === n - 1) body += text(x(i), H - 10, `${Number(d.fecha.slice(8, 10))}/${Number(d.fecha.slice(5, 7))}`, { anchor: "middle", size: 10 })
  })
  // Leyenda
  body += `<rect x="${L}" y="10" width="12" height="12" rx="2" fill="${ACCENT_SOFT}"/>` + text(L + 18, 20, "Inversión por día", { size: 11, fill: INK })
  if (pts.length > 1) body += `<line x1="${L + 150}" x2="${L + 168}" y1="16" y2="16" stroke="${INK}" stroke-width="2.2"/>` + text(L + 174, 20, `Costo por ${resultLabel.toLowerCase()} (acumulado)`, { size: 11, fill: INK })
  return svg(W, H, body)
}

/** Embudo: cada paso con su número y el % que pasa al siguiente. Anchos fijos (no a escala: así se lee). */
export function funnelSvg(e: NonNullable<ReportData["embudo"]>, resultLabel: string): string {
  const steps = [
    { label: "Impresiones", v: e.impresiones },
    { label: "Clics al enlace", v: e.clics },
    ...(e.visitas !== null ? [{ label: "Visitas a la página", v: e.visitas }] : []),
    { label: resultLabel, v: e.resultados },
  ]
  const W = 720, rowH = 46, T = 8, H = T + steps.length * rowH + 6
  const widths = steps.map((_, i) => 1 - i * (0.55 / Math.max(1, steps.length - 1)))
  const maxW = 430, cx = 250
  let body = ""
  steps.forEach((s, i) => {
    const w = maxW * widths[i]
    const y = T + i * rowH
    body += `<rect x="${(cx - w / 2).toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${rowH - 10}" rx="6" fill="${i === steps.length - 1 ? ACCENT : i === 0 ? "#DCE7F6" : ACCENT_SOFT}"/>`
    body += text(cx, y + (rowH - 10) / 2 + 5, `${s.v.toLocaleString("en-US")}`, { anchor: "middle", size: 14, weight: 700, fill: i === steps.length - 1 ? "#FFFFFF" : INK })
    // Etiqueta y, debajo, cuánto pasó del paso anterior.
    const hasRate = i > 0 && steps[i - 1].v > 0
    const mid = y + (rowH - 10) / 2
    body += text(cx + maxW / 2 + 22, hasRate ? mid - 2 : mid + 5, s.label, { size: 12.5, fill: INK, weight: 600 })
    if (hasRate) {
      const rate = (s.v / steps[i - 1].v) * 100
      body += text(cx + maxW / 2 + 22, mid + 13, `${rate < 1 ? rate.toFixed(2) : rate.toFixed(1)}% del paso anterior`, { size: 10.5 })
    }
  })
  return svg(W, H, body)
}

/** Resultados por edad, Mujeres vs. Hombres, con costo por resultado al lado. */
export function audienceSvg(rows: NonNullable<ReportData["audiencia"]>, resultLabel: string): string {
  const useResults = rows.some((r) => r.resultados > 0)
  const ages = [...new Set(rows.map((r) => r.edad))].sort()
  const val = (r: (typeof rows)[number] | undefined) => (r ? (useResults ? r.resultados : r.gasto) : 0)
  const max = Math.max(1, ...rows.map(val))
  const W = 720, rowH = 34, T = 34, L = 70, barMax = 430
  const H = T + ages.length * rowH + 6
  let body = `<rect x="${L}" y="10" width="12" height="12" rx="2" fill="${ACCENT}"/>` + text(L + 18, 20, "Mujeres", { fill: INK }) +
    `<rect x="${L + 90}" y="10" width="12" height="12" rx="2" fill="${INK}"/>` + text(L + 108, 20, "Hombres", { fill: INK }) +
    text(W - 8, 20, useResults ? `${resultLabel} · costo c/u` : "Inversión", { anchor: "end", size: 10.5 })
  ages.forEach((age, i) => {
    const y = T + i * rowH
    body += text(L - 10, y + 17, age, { anchor: "end", size: 11.5, fill: INK, weight: 600 })
    ;(["Mujeres", "Hombres"] as const).forEach((g, j) => {
      const r = rows.find((x) => x.edad === age && x.genero === g)
      const w = (val(r) / max) * barMax
      const by = y + j * 13
      body += `<rect x="${L}" y="${by}" width="${Math.max(w, 1).toFixed(1)}" height="11" rx="2" fill="${g === "Mujeres" ? ACCENT : INK}"/>`
      if (r && val(r) > 0) {
        const label = useResults ? `${compact(r.resultados)}${r.resultados > 0 ? ` · ${money(r.gasto / r.resultados)}` : ""}` : money(r.gasto)
        body += text(L + w + 6, by + 9.5, label, { size: 10 })
      }
    })
  })
  return svg(W, H, body)
}

/** Por ubicación: % de la inversión vs. % de los resultados (muestra dónde rinde más). */
export function placementsSvg(rows: NonNullable<ReportData["ubicaciones"]>, resultLabel: string): string {
  const totalG = rows.reduce((n, r) => n + r.gasto, 0) || 1
  const totalR = rows.reduce((n, r) => n + r.resultados, 0)
  const W = 720, rowH = 34, T = 34, L = 190, barMax = 380
  const H = T + rows.length * rowH + 6
  const maxPct = Math.max(...rows.map((r) => Math.max(r.gasto / totalG, totalR ? r.resultados / totalR : 0)), 0.01)
  let body = `<rect x="${L}" y="10" width="12" height="12" rx="2" fill="${LINE}"/>` + text(L + 18, 20, "% de la inversión", { fill: INK }) +
    (totalR ? `<rect x="${L + 140}" y="10" width="12" height="12" rx="2" fill="${ACCENT}"/>` + text(L + 158, 20, `% de ${resultLabel.toLowerCase()}`, { fill: INK }) : "")
  rows.forEach((r, i) => {
    const y = T + i * rowH
    const pg = r.gasto / totalG, pr = totalR ? r.resultados / totalR : 0
    body += text(L - 10, y + 17, r.nombre, { anchor: "end", size: 11.5, fill: INK, weight: 600 })
    body += `<rect x="${L}" y="${y}" width="${Math.max((pg / maxPct) * barMax, 1).toFixed(1)}" height="11" rx="2" fill="${LINE}"/>`
    body += text(L + (pg / maxPct) * barMax + 6, y + 9.5, `${(pg * 100).toFixed(0)}%`, { size: 10 })
    if (totalR) {
      body += `<rect x="${L}" y="${y + 13}" width="${Math.max((pr / maxPct) * barMax, 1).toFixed(1)}" height="11" rx="2" fill="${ACCENT}"/>`
      body += text(L + (pr / maxPct) * barMax + 6, y + 22.5, `${(pr * 100).toFixed(0)}%`, { size: 10, fill: INK })
    }
  })
  return svg(W, H, body)
}

// ── Una línea de lectura por gráfico (lo que el cliente debe llevarse) ──

const pct = (v: number) => `${(v * 100).toFixed(0)}%`

export function audienceTakeaway(rows: NonNullable<ReportData["audiencia"]>, resultLabel: string): string | null {
  const withResults = rows.filter((r) => r.resultados > 0)
  const total = rows.reduce((n, r) => n + r.resultados, 0)
  if (!withResults.length || !total) return null
  const top = [...withResults].sort((a, b) => b.resultados - a.resultados)[0]
  const cheapest = [...withResults].filter((r) => r.resultados >= Math.max(2, total * 0.05)).sort((a, b) => a.gasto / a.resultados - b.gasto / b.resultados)[0]
  let out = `${top.genero} de ${top.edad} trajeron el ${pct(top.resultados / total)} del total de ${resultLabel.toLowerCase()}.`
  if (cheapest && cheapest !== top) out += ` El costo más bajo fue en ${cheapest.genero.toLowerCase()} de ${cheapest.edad} (${money(cheapest.gasto / cheapest.resultados)} c/u).`
  return out
}

export function placementsTakeaway(rows: NonNullable<ReportData["ubicaciones"]>, resultLabel: string): string | null {
  const totalG = rows.reduce((n, r) => n + r.gasto, 0)
  const totalR = rows.reduce((n, r) => n + r.resultados, 0)
  if (!totalG || !totalR) return null
  // La que más rinde: más % de resultados que % de inversión (y con peso).
  const best = rows.filter((r) => r.gasto / totalG >= 0.1).sort((a, b) => b.resultados / totalR - b.gasto / totalG - (a.resultados / totalR - a.gasto / totalG))[0]
  if (!best) return null
  return `${best.nombre}: ${pct(best.gasto / totalG)} de la inversión y ${pct(best.resultados / totalR)} del total de ${resultLabel.toLowerCase()}.`
}

export function funnelTakeaway(e: NonNullable<ReportData["embudo"]>): string | null {
  if (!e.impresiones || !e.clics) return null
  const ctr = (e.clics / e.impresiones) * 100
  let out = `${ctr.toFixed(2)}% de quienes vieron el anuncio dieron clic.`
  if (e.visitas !== null && e.clics > 0) {
    const llegaron = e.visitas / e.clics
    if (llegaron < 0.6) out += ` Solo el ${pct(llegaron)} de los clics terminó de cargar la página: vale la pena revisar su velocidad.`
  }
  return out
}
