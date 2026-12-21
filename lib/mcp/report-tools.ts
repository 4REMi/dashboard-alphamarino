import { z } from "zod"
import type { McpServer } from "@modelcontextprotocol/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { resolveProject } from "@/lib/mcp/resolve-project"
import { text, type ToolCtx } from "@/lib/mcp/meta-tools"
import { createReport, getReports, getReport, saveReportSections, regenerateReport, refreshReportDeliverables, setReportDelivered } from "@/lib/actions/reports"
import { REPORT_SECTIONS, campaignKey, deliverableKey, sectionHasData, sectionOn, type PaidMediaReport, type ReportSectionKey, type ReportSections, type ReportTableConfig } from "@/lib/reports/types"
import { formatCycleRange } from "@/lib/utils"

// Reportes de Paid Media desde el MCP: el MISMO creador de reportes del
// dashboard (lib/actions/reports.ts, tarjeta «Reportes» del proyecto), con el
// mismo formato (números del dashboard como snapshot + narrativa editable),
// el mismo DOCX/PDF y el mismo «Entregar al cliente».
//
// Permisos: los de la UI. Las actions reciben actingProfileId y aplican la
// misma regla que la RLS de paid_media_reports (admin/subadmin o miembro del
// proyecto). Los números NO se editan desde aquí (salen del dashboard); solo
// la narrativa, los nombres/filas de las tablas y qué secciones se incluyen.
//
// SIN "use server" a propósito: nada de esto debe ser un endpoint.

const db = () => createAdminClient()

function requireProfileId(ctx: ToolCtx): string {
  const id = ctx.http?.authInfo?.extra?.profileId
  if (typeof id !== "string") throw new Error("No se pudo identificar quién está llamando esta herramienta")
  return id
}

const ISO = /^\d{4}-\d{2}-\d{2}$/
const todayIso = () => new Date().toISOString().slice(0, 10)
const addDays = (iso: string, n: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const base = () => (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "")
const editorUrl = (r: { id: string; project_id: string }) => `${base()}/projects/${r.project_id}/reportes/${r.id}`
const STATUS = (s: string) => (s === "delivered" ? "Entregado (visible en el portal del cliente)" : "Borrador")
const SECTION_KEYS = REPORT_SECTIONS.map((s) => s.key) as [ReportSectionKey, ...ReportSectionKey[]]

type Cycle = { id: string; start_date: string; end_date: string; is_active: boolean }

async function cyclesOf(projectId: string): Promise<{ active: Cycle | null; previous: Cycle | null }> {
  const { data } = await db().from("paid_media_cycles").select("id, start_date, end_date, is_active").eq("project_id", projectId).order("start_date", { ascending: false })
  const rows = (data ?? []) as Cycle[]
  const active = rows.find((c) => c.is_active) ?? null
  const previous = rows.find((c) => !c.is_active && (!active || c.start_date < active.start_date)) ?? null
  return { active, previous }
}

// Mismos atajos que el diálogo «Generar reporte».
async function resolvePeriod(projectId: string, a: { periodo: "ciclo_actual" | "ciclo_anterior" | "ultimos_14_dias" | "rango"; desde?: string; hasta?: string }) {
  const t = todayIso()
  if (a.periodo === "rango") {
    if (!a.desde || !a.hasta || !ISO.test(a.desde) || !ISO.test(a.hasta)) throw new Error("Con periodo «rango» indica desde y hasta (YYYY-MM-DD).")
    if (a.hasta < a.desde) throw new Error("«hasta» no puede ser antes de «desde».")
    return { start: a.desde, end: a.hasta, cycleId: null as string | null }
  }
  if (a.periodo === "ultimos_14_dias") return { start: addDays(t, -14), end: addDays(t, -1), cycleId: null }
  const { active, previous } = await cyclesOf(projectId)
  if (a.periodo === "ciclo_actual") {
    if (!active) throw new Error("El proyecto no tiene ciclo activo de paid media. Usa periodo «rango» con fechas.")
    return { start: active.start_date, end: active.end_date < t ? active.end_date : t, cycleId: active.id }
  }
  if (!previous) throw new Error("El proyecto no tiene un ciclo anterior. Usa periodo «rango» con fechas.")
  return { start: previous.start_date, end: previous.end_date, cycleId: previous.id }
}

// Reporte por id, o el más reciente del proyecto.
async function pickReport(profileId: string, a: { reporte_id?: string; proyecto?: string }): Promise<PaidMediaReport> {
  if (a.reporte_id?.trim()) {
    const r = await getReport(a.reporte_id.trim(), profileId)
    if (!r) throw new Error("No encontré ese reporte.")
    return r
  }
  if (!a.proyecto?.trim()) throw new Error("Indica reporte_id o el proyecto (se toma su reporte más reciente).")
  const p = await resolveProject(a.proyecto)
  const list = await getReports(p.id, profileId)
  if (!list.length) throw new Error(`«${p.name}» todavía no tiene reportes. Créalo con crear_reporte.`)
  const r = await getReport(list[0].id, profileId)
  if (!r) throw new Error("No encontré ese reporte.")
  return r
}

const narrativeSchema = {
  resumen: z.string().optional().describe("3-4 oraciones: ¿fue un buen periodo?, el número más importante y qué necesita atención."),
  que_funciono: z.array(z.string()).optional().describe("2-4 viñetas «Canal — campaña/creativo: dato + por qué funcionó»."),
  que_no_funciono: z.array(z.string()).optional().describe("1-3 viñetas «Canal — elemento: dato + causa probable» (u oportunidades de mejora)."),
  contexto: z.string().optional().describe("Máx. ~120 palabras: campañas con y sin gasto, canales activos, entregables del periodo."),
  siguientes_pasos: z.array(z.string()).optional().describe("3-5 acciones concretas en primera persona del plural."),
  nota_cierre: z.string().optional().describe("Vacío salvo que haya algo pendiente del cliente."),
}
type Narrative = Partial<Pick<ReportSections, "resumen" | "que_funciono" | "que_no_funciono" | "contexto" | "siguientes_pasos" | "nota_cierre">>
const pickNarrative = (a: Narrative): Narrative => {
  const out: Narrative = {}
  for (const k of ["resumen", "que_funciono", "que_no_funciono", "contexto", "siguientes_pasos", "nota_cierre"] as const) {
    if (a[k] !== undefined) (out as Record<string, unknown>)[k] = a[k]
  }
  return out
}

const tableSchema = z.object({
  ocultar_tabla: z.boolean().optional(),
  renombrar: z.array(z.object({ actual: z.string().describe("Nombre como sale en ver_reporte"), nuevo: z.string().describe("Nombre a mostrar; vacío = quitar el cambio") })).optional(),
  ocultar_filas: z.array(z.string()).optional().describe("Nombres de filas a ocultar"),
  mostrar_filas: z.array(z.string()).optional().describe("Nombres de filas ocultas a volver a mostrar"),
}).optional()

// Aplica cambios de una tabla sobre su config. `rows` = [clave, nombre original].
export function applyTable(cfg: ReportTableConfig | undefined, rows: [string, string][], change: NonNullable<z.infer<typeof tableSchema>>, what: string): ReportTableConfig {
  const out: ReportTableConfig = { ...(cfg ?? {}), nombres: { ...(cfg?.nombres ?? {}) }, ocultas: [...(cfg?.ocultas ?? [])] }
  const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim()
  const find = (name: string) => {
    const q = norm(name)
    const shown = (k: string, orig: string) => cfg?.nombres?.[k]?.trim() || orig
    const exact = rows.filter(([k, o]) => norm(o) === q || norm(shown(k, o)) === q)
    const hits = exact.length ? exact : rows.filter(([k, o]) => norm(o).includes(q) || norm(shown(k, o)).includes(q))
    if (hits.length !== 1) throw new Error(hits.length ? `"${name}" coincide con varias filas de ${what}: ${hits.map((h) => h[1]).join(", ")}.` : `No encontré "${name}" en la tabla de ${what}.`)
    return hits[0][0]
  }
  if (change.ocultar_tabla !== undefined) out.ocultar = change.ocultar_tabla
  for (const r of change.renombrar ?? []) {
    const k = find(r.actual)
    if (r.nuevo.trim()) out.nombres![k] = r.nuevo.trim()
    else delete out.nombres![k]
  }
  for (const n of change.ocultar_filas ?? []) { const k = find(n); if (!out.ocultas!.includes(k)) out.ocultas!.push(k) }
  for (const n of change.mostrar_filas ?? []) { const k = find(n); out.ocultas = out.ocultas!.filter((x) => x !== k) }
  return out
}

// ── Texto del reporte para el chat ───────────────────────────────────

const money = (v: number, cur: string) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v.toFixed(1)}%`)

export function renderReport(r: PaidMediaReport): string {
  const d = r.data, s = r.sections, cur = d.moneda
  const L: string[] = []
  L.push(`📄 ${r.title ?? `Reporte ${d.periodo.label}`} — ${d.cliente}`)
  L.push(`id: ${r.id} · ${STATUS(r.status)} · periodo ${d.periodo.label} (${r.start_date} → ${r.end_date})`)
  L.push(`Editor: ${editorUrl(r)} · PDF: ${base()}/print/report/${r.id} · Word: ${base()}/api/reports/${r.id}/docx`)
  if (r.notes) L.push(`Notas del equipo: ${r.notes}`)

  L.push(`\n── NÚMEROS (del dashboard, no editables) · resultado: ${d.resultadoLabel} ──`)
  for (const k of d.kpis ?? []) L.push(`• ${k.etiqueta}: ${k.valor}${k.delta ? ` (${k.delta.texto})` : ""}`)
  for (const c of d.canales) {
    L.push(`\n${c.nombre}${c.manual ? " (captura manual)" : ""}`)
    for (const f of c.filas) L.push(`  ${f.metrica}: ${f.valor}${f.delta ? ` (${f.delta.texto})` : ""}`)
  }
  if (d.consolidado) { L.push("\nConsolidado"); for (const f of d.consolidado) L.push(`  ${f.metrica}: ${f.valor}`) }
  if (d.previo) L.push(`\nPeriodo anterior (${d.previo.label}): gasto ${money(d.previo.gasto, cur)} · ${d.previo.resultados} resultados · costo/resultado ${d.previo.costoPorResultado !== null ? money(d.previo.costoPorResultado, cur) : "—"}`)

  const tc = s.tablas?.campanas
  if (d.campanas.length > 1) {
    L.push(`\nCampañas${tc?.ocultar ? " (TABLA OCULTA en el reporte)" : ""}:`)
    for (const c of d.campanas) {
      const k = campaignKey(c)
      const shown = tc?.nombres?.[k]?.trim()
      L.push(`  • ${c.nombre}${shown ? ` → se muestra como «${shown}»` : ""}${tc?.ocultas?.includes(k) ? " [oculta]" : ""} · ${c.canal} · ${money(c.gasto, cur)} · ${c.resultados} res. · ${c.costoPorResultado !== null ? money(c.costoPorResultado, cur) : "—"}/res.`)
    }
  }
  if (d.campanasSinGasto.length) L.push(`Campañas sin gasto en el periodo: ${d.campanasSinGasto.join(", ")}`)
  if (d.creativos.length) {
    L.push("\nCreativos (top por resultados):")
    for (const c of d.creativos) {
      const extra = [
        c.ctr !== null ? `CTR ${c.ctr.toFixed(2)}%` : null,
        c.video ? `gancho ${pct(c.video.gancho)} · retención ${pct(c.video.retencion)} · completo ${pct(c.video.completado)}` : null,
        c.calidad ? `calidad: ${[c.calidad.calidad, c.calidad.interaccion, c.calidad.conversion].map((x) => x ?? "—").join(" / ")}` : null,
      ].filter(Boolean).join(" · ")
      L.push(`  • ${c.ganador ? "🏆 " : ""}${c.adName}${c.concept ? ` [${c.concept}]` : ""} · ${money(c.gasto, cur)} · ${c.resultados} res. · ${c.costoPorResultado !== null ? money(c.costoPorResultado, cur) : "—"}/res.${extra ? ` · ${extra}` : ""}`)
    }
  }
  const te = s.tablas?.entregables
  if (d.entregables.length) {
    L.push(`\nEntregables del periodo${te?.ocultar ? " (TABLA OCULTA en el reporte)" : ""}:`)
    for (const e of d.entregables) {
      const k = deliverableKey(e)
      const shown = te?.nombres?.[k]?.trim()
      L.push(`  • ${e.texto}${shown ? ` → «${shown}»` : ""}${te?.ocultas?.includes(k) ? " [oculta]" : ""}: ${e.hecho}/${e.esperado}`)
    }
  }
  if (d.embudo) L.push(`\nEmbudo: ${d.embudo.impresiones.toLocaleString("en-US")} impresiones → ${d.embudo.clics.toLocaleString("en-US")} clics → ${d.embudo.visitas ?? "—"} visitas → ${d.embudo.resultados} resultados`)
  if (d.audiencia?.length) {
    const top = [...d.audiencia].sort((a, b) => b.resultados - a.resultados || b.gasto - a.gasto).slice(0, 4)
    L.push(`Quién respondió (top): ${top.map((a) => `${a.genero} ${a.edad}: ${a.resultados} res. / ${money(a.gasto, cur)}`).join(" · ")}`)
  }
  if (d.ubicaciones?.length) L.push(`Dónde funcionó: ${d.ubicaciones.map((u) => `${u.nombre} ${money(u.gasto, cur)} / ${u.resultados} res.`).join(" · ")}`)
  if (d.saturacion) L.push(`Saturación: ${d.saturacion.nota}`)

  L.push("\n── SECCIONES VISUALES ──")
  L.push(REPORT_SECTIONS.map((x) => {
    const has = sectionHasData(d, x.key)
    return `${x.key}: ${!has ? "sin datos" : sectionOn(s, x.key, true) ? "incluida" : "quitada"}`
  }).join(" · "))

  L.push("\n── NARRATIVA (editable con editar_reporte) ──")
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `  • ${x}`).join("\n") : "  (vacío)")
  L.push(`Resumen:\n  ${s.resumen || "(vacío)"}`)
  L.push(`Qué funcionó:\n${list(s.que_funciono)}`)
  L.push(`Qué no funcionó:\n${list(s.que_no_funciono)}`)
  L.push(`Contexto:\n  ${s.contexto || "(vacío)"}`)
  L.push(`Siguientes pasos:\n${list(s.siguientes_pasos)}`)
  L.push(`Nota de cierre:\n  ${s.nota_cierre || "(vacío)"}`)
  return L.join("\n")
}

export function registerReportTools(server: McpServer) {
  server.registerTool(
    "reportes_proyecto",
    {
      title: "Reportes de paid media del proyecto",
      description: "Lista los reportes de paid media de un proyecto (los del creador de reportes del dashboard: borradores y entregados) con su id y enlace, y los ciclos disponibles para generar uno nuevo. Admin/subadmin o miembros del proyecto.",
      inputSchema: z.object({ proyecto: z.string().min(1).describe("Nombre del proyecto (match parcial)") }),
    },
    async ({ proyecto }, ctx: ToolCtx) => {
      const profileId = requireProfileId(ctx)
      const p = await resolveProject(proyecto)
      const [list, { active, previous }] = await Promise.all([getReports(p.id, profileId), cyclesOf(p.id)])
      const L = [`Reportes de «${p.name}»:`]
      if (!list.length) L.push("  (todavía no hay reportes)")
      for (const r of list) {
        L.push(`• ${r.title ?? formatCycleRange(r.start_date, r.end_date)} — ${STATUS(r.status)} · creado ${r.created_at.slice(0, 10)}${r.delivered_at ? ` · entregado ${r.delivered_at.slice(0, 10)}` : ""}\n  id: ${r.id} · ${editorUrl({ id: r.id, project_id: p.id })}`)
      }
      L.push(`\nPara uno nuevo (crear_reporte): ${[
        active && `ciclo_actual (${formatCycleRange(active.start_date, active.end_date)})`,
        previous && `ciclo_anterior (${formatCycleRange(previous.start_date, previous.end_date)})`,
        "ultimos_14_dias",
        "rango (desde/hasta)",
      ].filter(Boolean).join(" · ")}`)
      return text(L.join("\n"))
    },
  )

  server.registerTool(
    "ver_reporte",
    {
      title: "Ver reporte de paid media",
      description: "Muestra un reporte completo del creador de reportes: números del dashboard (KPIs, canales, campañas, creativos, entregables, embudo, audiencia, ubicaciones, saturación), qué secciones visuales están incluidas y la narrativa actual, con enlaces al editor, PDF y Word. Sin reporte_id toma el más reciente del proyecto.",
      inputSchema: z.object({
        reporte_id: z.string().optional(),
        proyecto: z.string().optional().describe("Si no hay reporte_id: se toma el reporte más reciente de este proyecto"),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = requireProfileId(ctx)
      return text(renderReport(await pickReport(profileId, a)))
    },
  )

  server.registerTool(
    "crear_reporte",
    {
      title: "Crear reporte de paid media",
      description: "Crea un reporte en el creador de reportes del dashboard, con el mismo formato de siempre: toma los números del dashboard (Meta + campañas manuales) del periodo como snapshot y queda como BORRADOR (el cliente no lo ve hasta entregarlo). La narrativa: si mandas las secciones (resumen, que_funciono, …) se usan tal cual —útil para incluir información que solo tiene el chat, como ventas de la tienda o lo que dijo el cliente—; si no, la IA del dashboard escribe el borrador a partir de los números y las notas. Después se puede ajustar con editar_reporte y revisar con ver_reporte.",
      inputSchema: z.object({
        proyecto: z.string().min(1),
        periodo: z.enum(["ciclo_actual", "ciclo_anterior", "ultimos_14_dias", "rango"]).default("ciclo_actual").describe("ciclo_actual = del inicio del ciclo activo a hoy"),
        desde: z.string().optional().describe("YYYY-MM-DD, solo con periodo «rango»"),
        hasta: z.string().optional().describe("YYYY-MM-DD, solo con periodo «rango»"),
        notas: z.string().optional().describe("Notas del equipo para la IA: contexto de negocio, qué dijo el cliente, ventas reales, etc. Se guardan con el reporte."),
        ...narrativeSchema,
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = requireProfileId(ctx)
      const p = await resolveProject(a.proyecto)
      const { start, end, cycleId } = await resolvePeriod(p.id, a)
      const narrative = pickNarrative(a)
      const own = Object.keys(narrative).length > 0
      const id = await createReport(p.id, { start, end, notes: a.notas ?? "", cycleId, sections: own ? narrative : undefined }, profileId)
      const r = await getReport(id, profileId)
      if (!r) throw new Error("El reporte se creó pero no se pudo leer.")
      return text(`✅ Reporte creado como borrador (${own ? "narrativa escrita por ti" : "narrativa redactada por la IA del dashboard"}). El cliente todavía no lo ve: se entrega con editar_reporte (entregado: true) o desde el editor.\n\n${renderReport(r)}`)
    },
  )

  server.registerTool(
    "editar_reporte",
    {
      title: "Editar reporte de paid media",
      description: "Ajusta un reporte del creador de reportes. Los números no se editan (salen del dashboard). Se puede: reescribir secciones de la narrativa (solo las que mandes; las listas se reemplazan completas), volver a redactar con la IA (regenerar_con_ia, opcionalmente con notas nuevas y números actualizados), traer el estado actual de los entregables sin tocar la narrativa (actualizar_entregables), incluir o quitar secciones visuales, renombrar u ocultar filas de las tablas de campañas y entregables, y entregarlo al cliente (lo publica en su portal: pide confirmar: true) o regresarlo a borrador.",
      inputSchema: z.object({
        reporte_id: z.string().optional(),
        proyecto: z.string().optional().describe("Si no hay reporte_id: se edita el reporte más reciente de este proyecto"),
        ...narrativeSchema,
        regenerar_con_ia: z.boolean().optional().describe("Reescribe TODA la narrativa con la IA del dashboard (se aplica antes que las secciones que mandes)"),
        notas: z.string().optional().describe("Notas del equipo nuevas (se guardan; con regenerar_con_ia la IA las usa)"),
        actualizar_numeros: z.boolean().optional().describe("Con regenerar_con_ia: vuelve a tomar los números del dashboard para el mismo periodo"),
        actualizar_entregables: z.boolean().optional().describe("Vuelve a leer SOLO los entregables del período desde el dashboard (p. ej. se marcaron cumplidos después de generar el reporte). No toca la narrativa ni los demás números"),
        secciones: z.partialRecord(z.enum(SECTION_KEYS), z.boolean()).optional().describe(`Incluir (true) o quitar (false) secciones visuales: ${REPORT_SECTIONS.map((x) => `${x.key} = ${x.label}`).join("; ")}`),
        tabla_campanas: tableSchema,
        tabla_entregables: tableSchema,
        entregado: z.boolean().optional().describe("true = entregar al cliente (visible en su portal); false = volver a borrador"),
        confirmar: z.boolean().optional().describe("Requerido con entregado: true"),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = requireProfileId(ctx)
      let r = await pickReport(profileId, a)
      const done: string[] = []

      if (a.entregado === true && r.status !== "delivered" && !a.confirmar) {
        return text(`Vista previa: «${r.title ?? r.id}» pasará a ENTREGADO y el cliente lo verá en su portal (con PDF y Word). No se cambió nada todavía; vuelve a llamar con confirmar: true${Object.keys(pickNarrative(a)).length || a.regenerar_con_ia || a.secciones || a.tabla_campanas || a.tabla_entregables ? " (junto con los demás cambios)" : ""}.`)
      }

      if (a.regenerar_con_ia) {
        r = await regenerateReport(r.id, a.notas ?? r.notes ?? "", !!a.actualizar_numeros, profileId)
        done.push(`narrativa reescrita por la IA${a.actualizar_numeros ? " con números actualizados" : ""}`)
      }

      if (a.actualizar_entregables && !(a.regenerar_con_ia && a.actualizar_numeros)) {
        r = await refreshReportDeliverables(r.id, profileId)
        done.push(`entregables actualizados (${r.data.entregables.map((e) => `${e.texto} ${e.hecho}/${e.esperado}`).join("; ") || "ninguno en el período"})`)
      }

      const narrative = pickNarrative(a)
      const sections: ReportSections = { ...r.sections, ...narrative }
      let changed = Object.keys(narrative).length > 0
      if (changed) done.push(`secciones reescritas: ${Object.keys(narrative).join(", ")}`)
      if (a.secciones && Object.keys(a.secciones).length) {
        sections.secciones = { ...(r.sections.secciones ?? {}), ...a.secciones }
        changed = true
        done.push(`secciones visuales: ${Object.entries(a.secciones).map(([k, v]) => `${k} ${v ? "incluida" : "quitada"}`).join(", ")}`)
      }
      if (a.tabla_campanas) {
        sections.tablas = { ...(sections.tablas ?? {}), campanas: applyTable(sections.tablas?.campanas, r.data.campanas.map((c) => [campaignKey(c), c.nombre]), a.tabla_campanas, "campañas") }
        changed = true
        done.push("tabla de campañas ajustada")
      }
      if (a.tabla_entregables) {
        sections.tablas = { ...(sections.tablas ?? {}), entregables: applyTable(sections.tablas?.entregables, r.data.entregables.map((e) => [deliverableKey(e), e.texto]), a.tabla_entregables, "entregables") }
        changed = true
        done.push("tabla de entregables ajustada")
      }
      const notesChanged = a.notas !== undefined && !a.regenerar_con_ia
      if (changed || notesChanged) {
        await saveReportSections(r.id, sections, notesChanged ? a.notas!.trim() || "" : undefined, profileId)
        if (notesChanged) done.push("notas guardadas")
      }

      if (a.entregado !== undefined && (a.entregado ? r.status !== "delivered" : r.status === "delivered")) {
        await setReportDelivered(r.id, a.entregado, profileId)
        done.push(a.entregado ? "ENTREGADO al cliente (ya lo ve en su portal)" : "regresado a borrador (el cliente ya no lo ve)")
      }

      if (!done.length) return text("No hubo cambios que aplicar.")
      const fresh = await getReport(r.id, profileId)
      return text(`✅ ${done.join(" · ")}\n\n${fresh ? renderReport(fresh) : ""}`)
    },
  )
}
