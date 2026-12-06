import { withExtensionAuth } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { getBoard } from "@/lib/inbox/board"

// Piloto de WhatsApp: la bandeja de todo el número (seguimientos de hoy, quién
// espera respuesta, propuestas pendientes, prospectos que se enfrían, lo que
// espera aprobación). Solo admin/subadmin.
export async function GET(req: Request) {
  try {
    return json(await withExtensionAuth(req, () => getBoard(), "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
