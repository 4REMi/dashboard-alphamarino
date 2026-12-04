import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { parseAudios, transcribeMany } from "@/lib/inbox/transcribe"

// Piloto de WhatsApp — revisión de historial: transcribe una tanda de notas
// de voz (máx. 12 / ~3 MB) y regresa el texto; no guarda el audio ni crea
// nada. La extensión manda luego todo el historial ya en texto a /inbox.
export const maxDuration = 300

export async function POST(req: Request) {
  try {
    return json(await withExtensionAuth(req, async () => {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) throw new ExtensionError("Cuerpo inválido")
      return transcribeMany(parseAudios(body.audios))
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
