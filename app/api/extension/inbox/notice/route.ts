import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { draftClientNotice, parseJid, resolveClientNotice } from "@/lib/inbox/chats"

// Piloto de WhatsApp: avisarle al cliente que una tarea de su chat quedó.
// POST { jid, taskId, action: "draft" } → { text } (no se envía nada)
// POST { jid, taskId, action: "sent" | "skipped" } → deja de mostrarse.
export async function POST(req: Request) {
  try {
    return json(await withExtensionAuth(req, async () => {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) throw new ExtensionError("Cuerpo inválido")
      const jid = parseJid(body.jid)
      const taskId = String(body.taskId ?? "")
      if (!/^[0-9a-f-]{36}$/i.test(taskId)) throw new ExtensionError("Tarea inválida")
      if (body.action === "draft") return { text: await draftClientNotice(jid, taskId) }
      if (body.action === "sent" || body.action === "skipped") return resolveClientNotice(jid, taskId, body.action)
      throw new ExtensionError("action debe ser draft, sent o skipped")
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
