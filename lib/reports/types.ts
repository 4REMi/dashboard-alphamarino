// Reporte de Paid Media: datos del dashboard (snapshot) + narrativa editable.

export interface ReportRow {
  metrica: string
  valor: string
  // Comparación contra el período anterior de la misma duración.
  delta?: { texto: string; tono: "pos" | "neg" | "neu" } | null
}

export interface ReportChannel {
  key: string          // "meta" o el nombre del canal manual
  nombre: string       // "Meta Ads — Facebook / Instagram"
  manual: boolean
  filas: ReportRow[]
  gasto: number
  resultados: number
}

export interface ReportCampaign {
  nombre: string
  canal: string
  gasto: number
  resultados: number
  costoPorResultado: number | null
}

export interface ReportCreative {
  adId?: string
  adName: string
  campaign: string | null
  concept: string | null
  thumbUrl: string | null
  gasto: number
  resultados: number
  costoPorResultado: number | null
  ctr: number | null
  ganador: boolean
  // Solo anuncios de video: % que se quedó 3 s (gancho), % de esos que llegó a
  // ThruPlay (retención) y % que lo vio completo.
  video?: { gancho: number | null; retencion: number | null; completado: number | null } | null
  // Diagnóstico de Meta vs. anuncios que compiten por la misma audiencia.
  calidad?: { calidad: string | null; interaccion: string | null; conversion: string | null } | null
}

export interface ReportKpi { etiqueta: string; valor: string; delta?: ReportRow["delta"] }

export interface ReportData {
  cliente: string
  periodo: { start: string; end: string; label: string }
  generadoEl: string
  moneda: string
  resultadoLabel: string // "Conversaciones iniciadas", "Leads"…
  canales: ReportChannel[]
  consolidado: ReportRow[] | null
  campanas: ReportCampaign[]
  campanasSinGasto: string[]
  creativos: ReportCreative[]
  entregables: { texto: string; hecho: number; esperado: number }[]
  previo: { label: string; gasto: number; resultados: number; costoPorResultado: number | null } | null
  // ── Visual (opcional: los reportes generados antes no lo traen) ──
  kpis?: ReportKpi[]
  diario?: { fecha: string; gasto: number; resultados: number; impresiones: number }[]
  embudo?: { impresiones: number; clics: number; visitas: number | null; resultados: number } | null
  audiencia?: { edad: string; genero: "Mujeres" | "Hombres"; gasto: number; resultados: number }[] | null
  ubicaciones?: { nombre: string; gasto: number; resultados: number }[] | null
  saturacion?: { frecuencia: number | null; cpmPrimera: number | null; cpmSegunda: number | null; nota: string } | null
}

// Secciones visuales que se pueden incluir o quitar del reporte desde el editor.
export type ReportSectionKey = "kpis" | "tendencia" | "embudo" | "audiencia" | "ubicaciones" | "video" | "saturacion"
export const REPORT_SECTIONS: { key: ReportSectionKey; label: string; hint: string }[] = [
  { key: "kpis", label: "Números clave", hint: "Inversión, resultados, costo por resultado y ROAS, con flecha vs. el periodo anterior." },
  { key: "tendencia", label: "Tendencia del periodo", hint: "Inversión por día y costo por resultado." },
  { key: "embudo", label: "Embudo", hint: "Impresiones → clics → visitas a la página → resultados." },
  { key: "audiencia", label: "Quién respondió", hint: "Resultados por edad y género." },
  { key: "ubicaciones", label: "Dónde funcionó", hint: "Reels, Feed, Historias… inversión vs. resultados." },
  { key: "video", label: "Calidad de los videos", hint: "Gancho, retención y diagnóstico de Meta en los creativos." },
  { key: "saturacion", label: "Saturación", hint: "Frecuencia y costo por mil, en una línea." },
]

export interface ReportSections {
  resumen: string
  que_funciono: string[]
  que_no_funciono: string[]
  contexto: string
  siguientes_pasos: string[]
  nota_cierre: string
  // Ajustes de presentación de las tablas que salen del dashboard. Los
  // números no se editan (vienen de su origen); solo nombres más claros,
  // filas ocultas o la tabla completa oculta.
  tablas?: ReportTablesConfig
  // Interruptores de secciones visuales (false = no se incluye). Sin valor = incluida si hay datos.
  secciones?: Partial<Record<ReportSectionKey, boolean>>
}

export interface ReportTableConfig {
  ocultar?: boolean
  nombres?: Record<string, string>   // clave de la fila → nombre a mostrar
  ocultas?: string[]                 // claves de filas ocultas
}
export interface ReportTablesConfig { campanas?: ReportTableConfig; entregables?: ReportTableConfig }

export const campaignKey = (c: ReportCampaign) => `${c.canal}|${c.nombre}`
export const deliverableKey = (e: { texto: string }) => e.texto

// Filas visibles con su nombre a mostrar.
export function visibleCampaigns(data: ReportData, s: ReportSections) {
  const cfg = s.tablas?.campanas
  if (cfg?.ocultar || data.campanas.length <= 1) return []
  return data.campanas
    .filter((c) => !cfg?.ocultas?.includes(campaignKey(c)))
    .map((c) => ({ ...c, nombre: cfg?.nombres?.[campaignKey(c)]?.trim() || c.nombre }))
}
export function visibleDeliverables(data: ReportData, s: ReportSections) {
  const cfg = s.tablas?.entregables
  if (cfg?.ocultar) return []
  return data.entregables
    .filter((e) => !cfg?.ocultas?.includes(deliverableKey(e)))
    .map((e) => ({ ...e, texto: cfg?.nombres?.[deliverableKey(e)]?.trim() || e.texto }))
}

export interface PaidMediaReport {
  id: string
  project_id: string
  cycle_id: string | null
  start_date: string
  end_date: string
  title: string | null
  notes: string | null
  data: ReportData
  sections: ReportSections
  status: "draft" | "delivered"
  delivered_at: string | null
  created_at: string
  updated_at: string
}

export const EMPTY_SECTIONS: ReportSections = {
  resumen: "", que_funciono: [], que_no_funciono: [], contexto: "", siguientes_pasos: [], nota_cierre: "",
}

// ¿Se muestra una sección visual? Solo si hay datos y no se apagó en el editor.
export function sectionOn(s: ReportSections, key: ReportSectionKey, hasData: boolean): boolean {
  return hasData && s.secciones?.[key] !== false
}

// Qué secciones tienen datos en este reporte (para el editor y los renderizadores).
export function sectionHasData(d: ReportData, key: ReportSectionKey): boolean {
  switch (key) {
    case "kpis": return !!d.kpis?.length
    case "tendencia": return (d.diario?.filter((x) => x.gasto > 0).length ?? 0) >= 3
    case "embudo": return !!d.embudo && d.embudo.impresiones > 0
    case "audiencia": return (d.audiencia?.length ?? 0) > 1
    case "ubicaciones": return (d.ubicaciones?.length ?? 0) > 1
    case "video": return d.creativos.some((c) => c.video || c.calidad)
    case "saturacion": return !!d.saturacion
  }
}
