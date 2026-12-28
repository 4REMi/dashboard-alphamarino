import { withExtensionAuth, ExtensionError } from "@/lib/ad-lab/extension"
import { errorResponse, json, preflight } from "@/lib/ad-lab/extension-http"
import { editSale } from "@/lib/inbox/prospect"
import { getChatState, parseJid, recordActivity, requireChat, upsertChat } from "@/lib/inbox/chats"

// Piloto de WhatsApp: configuración y estado de un chat. Solo admin/subadmin.
// GET ?jid= → { config, pending (pasos por aprobar), notices (tareas
//   terminadas sin avisar al cliente), used (mensajes ya procesados, con
//   transcripción), runs (run_id → qué salió de ese procesamiento), lead y
//   stageLabel (prospectos) }
// POST { jid, name, isGroup, kind, projectId, mode, defaultAssigneeId,
//   autoCreate, clientContext, (prospecto: dealId, negocio, necesidad, talk) }
//   → guarda; marcarlo prospecto lo mete a Ventas.
// POST { jid, sale: { link | separate | phone | nextStep, followUpAt } } →
//   cambia la venta de un chat de prospecto.
// POST { jid, activity: { lastIn, lastOut } } → actividad del chat (bandeja).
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
      if (body.activity) return recordActivity(parseJid(body.jid), body.activity)
      if (body.sale && typeof body.sale === "object") return editSale(await requireChat(parseJid(body.jid)), profileId, body.sale as Record<string, unknown>)
      return upsertChat(profileId, body)
    }, "inbox"))
  } catch (e) {
    return errorResponse(e)
  }
}

export const OPTIONS = preflight
