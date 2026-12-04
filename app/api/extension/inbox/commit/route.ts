import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { commitInboxItems, parseItems } from "@/lib/inbox/whatsapp"

// Piloto de WhatsApp: crea los pasos que quedaron pendientes y se aprobaron
// (ya editados) en la extensión. Solo admin/subadmin.
export async function POST(req: Request) {
  try {
    return json(await withExtensionAuth(req, async (profileId) => {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) throw new ExtensionError("Cuerpo inválido")
      const chat = typeof body.chat === "string" ? body.chat.trim().slice(0, 200) : "WhatsApp"
      return commitInboxItems(profileId, chat, parseItems(body.items))
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
