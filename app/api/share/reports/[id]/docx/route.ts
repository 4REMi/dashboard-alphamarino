import { NextResponse } from "next/server"
import { getClientReport } from "@/lib/reports/public"
import { buildReportDocx } from "@/lib/reports/docx"

// Descarga en Word de un reporte ENTREGADO desde el portal del cliente.
// Público (como todo /api), así que se valida aquí: el reporte debe estar
// entregado y pertenecer al proyecto indicado en ?p=.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const projectId = new URL(req.url).searchParams.get("p")
  const report = projectId ? await getClientReport(projectId, id).catch(() => null) : null
  if (!report) return NextResponse.json({ error: "No encontrado" }, { status: 404 })
  const buf = await buildReportDocx(report.data, report.sections)
  const name = `${report.data.cliente.replace(/\s+/g, "_")}_Reporte_${report.start_date}_${report.end_date}.docx`
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": `attachment; filename="${name}"`,
      "X-Robots-Tag": "noindex",
    },
  })
}
