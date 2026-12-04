import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { getInboxOptions, parseMessages, parseOptions, processInbox } from "@/lib/inbox/whatsapp"
import { parseJid } from "@/lib/inbox/chats"

// Piloto de WhatsApp (extension/content/whatsapp*.js). Solo admin/subadmin.
// GET → proyectos activos, equipo, quién eres y los chats configurados.
// POST { jid, messages, isGroup?, review?: { days, output }, autoCreate? } →
// transcribe, decide pasos con la configuración guardada del chat, ejecuta lo
// seguro (solo con Autopiloto) y deja lo demás en whatsapp_items. Mensajes con
// context: true son contexto ya usado (no se sacan pasos de ellos); los demás
// quedan registrados en whatsapp_messages. Con review, los audios llegan ya
// transcritos (ver inbox/transcribe). Ver docs/agent-guides/piloto-whatsapp.md.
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
      return processInbox(profileId, parseJid(body.jid), parseMessages(body.messages), parseOptions(body))
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
