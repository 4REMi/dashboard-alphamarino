import { notFound } from "next/navigation"
import type { Metadata } from "next"
import { getClientReport } from "@/lib/reports/public"
import { ReportDocument } from "@/components/reports/report-document"
import { PrintButton } from "@/components/reports/print-button"

export const metadata: Metadata = { robots: { index: false, follow: false } }

// Reporte entregado, visto desde el portal del cliente. Misma vista que usa
// el equipo para imprimir, pero sin sesión: solo reportes ENTREGADOS del
// proyecto del enlace (getClientReport).
export default async function ClientReportPage({ params }: { params: Promise<{ projectId: string; reportId: string }> }) {
  const { projectId, reportId } = await params
  const report = await getClientReport(projectId, reportId).catch(() => null)
  if (!report) notFound()
  return (
    <div className="min-h-dvh bg-neutral-200 py-6 print:bg-white print:py-0">
      <style>{`@page { size: letter; margin: 0.6in 0.5in; } @media print { article { padding: 0 !important; max-width: none !important; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[816px] items-center gap-3 px-3 print:hidden">
        <a href={`/share/concepts/${projectId}`} className="text-sm text-neutral-600 hover:text-neutral-900">← Volver al portal</a>
        <span className="flex-1" />
        <PrintButton auto={false} label="Guardar como PDF" />
      </div>
      <div className="mx-auto max-w-[816px] shadow-lg print:shadow-none">
        <ReportDocument data={report.data} sections={report.sections} />
      </div>
    </div>
  )
}
