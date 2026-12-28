import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { resolveItem, undoSaved } from "@/lib/inbox/whatsapp"

// Piloto de WhatsApp: aprobar (ya editado) o descartar un paso pendiente.
// POST { id, action: "approve" | "discard", item? }.
// POST { action: "undo", events } → deshace lo que la IA guardó sola en Ventas.
// Solo admin/subadmin.
export async function POST(req: Request) {
  try {
    return json(await withExtensionAuth(req, async (profileId) => {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) throw new ExtensionError("Cuerpo inválido")
      if (body.action === "undo") return undoSaved(profileId, body.events)
      const action = body.action === "discard" ? "discard" : "approve"
      return resolveItem(profileId, String(body.id ?? ""), action, body.item)
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
