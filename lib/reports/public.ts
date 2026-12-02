import { createAdminClient } from "@/lib/supabase/admin"
import type { PaidMediaReport } from "@/lib/reports/types"

// Lectura de reportes para el portal del cliente (/share, sin sesión).
// NO es "use server": no es un endpoint, solo lo importan páginas y rutas del
// servidor. Solo devuelve reportes ENTREGADOS y únicamente si pertenecen al
// proyecto del enlace; un borrador nunca sale por aquí.
export async function getClientReport(projectId: string, reportId: string): Promise<PaidMediaReport | null> {
  const { data } = await createAdminClient()
    .from("paid_media_reports")
    .select("*")
    .eq("id", reportId)
    .eq("project_id", projectId)
    .eq("status", "delivered")
    .maybeSingle()
  return (data as PaidMediaReport | null) ?? null
}
