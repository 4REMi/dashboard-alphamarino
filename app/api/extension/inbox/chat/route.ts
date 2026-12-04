import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { getChatState, parseJid, upsertChat } from "@/lib/inbox/chats"

// Piloto de WhatsApp: configuración y estado de un chat. Solo admin/subadmin.
// GET ?jid= → { config, pending (pasos por aprobar), notices (tareas
//   terminadas sin avisar al cliente), used (mensajes ya procesados, con
//   transcripción), runs (run_id → qué salió de ese procesamiento) }
// POST { jid, name, isGroup, projectId, mode, defaultAssigneeId, autoCreate,
//   clientContext } → guarda.
export async function GET(req: Request) {
  try {
    const jid = parseJid(new URL(req.url).searchParams.get("jid"))
    return json(await withExtensionAuth(req, () => getChatState(jid), "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export async function POST(req: Request) {
  try {
    return json(await withExtensionAuth(req, async (profileId) => {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) throw new ExtensionError("Cuerpo inválido")
      return upsertChat(profileId, body)
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
