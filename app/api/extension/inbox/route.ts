import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { getInboxOptions, parseConfig, parseMessages, parseOptions, processInbox } from "@/lib/inbox/whatsapp"

// Piloto de WhatsApp (extension/content/whatsapp*.js). Solo admin/subadmin.
// GET → proyectos activos, equipo y quién eres (para configurar cada chat).
// POST { chat, config, messages, isGroup?, review?: { days, output } } →
// transcribe, decide pasos, crea lo seguro y regresa lo dudoso. Con review,
// los audios llegan ya transcritos (ver inbox/transcribe). Ver docs/agent-guides/piloto-whatsapp.md.
export const maxDuration = 300

export async function GET(req: Request) {
  try {
    return json(await withExtensionAuth(req, (profileId) => getInboxOptions(profileId), "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export async function POST(req: Request) {
  try {
    return json(await withExtensionAuth(req, async (profileId) => {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) throw new ExtensionError("Cuerpo inválido")
      const chat = typeof body.chat === "string" ? body.chat.trim().slice(0, 200) : ""
      if (!chat) throw new ExtensionError("Falta el nombre del chat")
      return processInbox(profileId, chat, parseConfig(body.config), parseMessages(body.messages), parseOptions(body))
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
