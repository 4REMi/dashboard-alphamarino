"use client"

import { Download, FileText } from "lucide-react"
import type { PortalData, ReporteEntregado } from "./types"

const fecha = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" }) : null

/** Una fila de reporte: abre el documento (PDF desde el navegador) o baja el Word. */
export function ReportRow({ r, projectId }: { r: ReporteEntregado; projectId: string }) {
  const entregado = fecha(r.entregadoEn)
  return (
    <li className="flex items-center gap-3 py-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-p-accent-soft text-p-accent"><FileText className="h-[18px] w-[18px]" /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-semibold text-p-ink">{r.titulo}</span>
        <span className="block truncate text-[11.5px] text-p-mute">{r.periodo}{entregado ? ` · entregado el ${entregado}` : ""}</span>
      </span>
      <a href={`/share/concepts/${projectId}/reportes/${r.id}`} target="_blank" rel="noopener noreferrer"
        className="shrink-0 rounded-full bg-p-navy px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:bg-p-navy-2">Ver</a>
      <a href={`/api/share/reports/${r.id}/docx?p=${projectId}`} aria-label={`Descargar ${r.titulo} en Word`} title="Descargar en Word"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-p-line text-p-mute transition hover:bg-p-sunken hover:text-p-ink"><Download className="h-3.5 w-3.5" /></a>
    </li>
  )
}

export function ReportsView({ data }: { data: PortalData }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-[24px] font-semibold tracking-tight text-p-ink sm:text-[28px]" style={{ fontFamily: "var(--font-heading)" }}>Reportes</h1>
        <p className="mt-1.5 text-[13.5px] text-p-mute">Los reportes de resultados que el equipo te ha entregado. Puedes verlos, guardarlos como PDF o bajarlos en Word.</p>
      </div>
      {data.reportes.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-p-line bg-p-surface px-6 py-14 text-center">
          <p className="text-[14px] font-medium text-p-ink-2">Aún no hay reportes entregados</p>
          <p className="mt-1 text-[12.5px] text-p-faint">Cuando el equipo te entregue uno, aparecerá aquí.</p>
        </div>
      ) : (
        <ul className="divide-y divide-p-line rounded-3xl border border-p-line bg-p-surface px-5">
          {data.reportes.map((r) => <ReportRow key={r.id} r={r} projectId={data.projectId} />)}
        </ul>
      )}
    </div>
  )
}
