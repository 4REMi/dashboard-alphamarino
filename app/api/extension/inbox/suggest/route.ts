import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { suggestKind } from "@/lib/inbox/board"

// Piloto de WhatsApp: ¿qué es este chat? (cliente, prospecto, equipo,
// proveedor u otro). Busca primero en el dashboard (equipo, proyectos,
// clientes, hub de cotizaciones) y, si no, lo lee la IA.
// POST { name, isGroup, messages: [{ mine, sender, text }] } → { kind, reason, projectId?, quoteLeadId?, … }
export async function POST(req: Request) {
  try {
    return json(await withExtensionAuth(req, async () => {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
      const name = typeof body?.name === "string" ? body.name.trim().slice(0, 200) : ""
      if (!name) throw new ExtensionError("Falta el nombre del chat")
      const raw = Array.isArray(body?.messages) ? (body.messages as unknown[]).slice(-30) : []
      const messages = raw.map((m) => {
        const o = (m ?? {}) as Record<string, unknown>
        return { mine: o.mine === true, sender: typeof o.sender === "string" ? o.sender.slice(0, 120) : "", text: typeof o.text === "string" ? o.text.slice(0, 1000) : "" }
      })
      return suggestKind({ name, isGroup: body?.isGroup === true, messages })
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
