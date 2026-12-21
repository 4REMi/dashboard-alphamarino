// Watcher de WhatsApp: describe en texto una imagen que llegó a un grupo
// (captura de pantalla, foto, comprobante…) para que la lectura y la revisión
// del grupo la entiendan como si fuera un mensaje más. La descripción se guarda
// una sola vez en agent_wa_messages.transcript (ver agent-groups.ts).
//
// Modelo barato a propósito: una imagen de WhatsApp son ~1,500 tokens de
// entrada; el costo queda en Costos como watcher.ver_imagen.
//
// SIN "use server": solo lo llama lib/inbox/agent-groups.ts, que a su vez solo
// llaman las herramientas del MCP después de verificar el rol.

import { anthropicClient } from "@/lib/api-costs/log"

const MODEL = "claude-haiku-5-5"
const MIMES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"])

const PROMPT = [
  "Esta imagen se mandó en un grupo de WhatsApp de trabajo entre una agencia de marketing y su cliente.",
  "Descríbela en español para alguien que no puede verla, en 1 a 4 frases: qué es (captura de pantalla, foto, comprobante, diseño, documento…) y lo que importa para el trabajo.",
  "Si tiene texto relevante (un error, un mensaje, cifras, un dominio, nombres, fechas), transcríbelo tal cual.",
  "No inventes nada que no se vea. Responde solo con la descripción.",
].join(" ")

export async function describeImage(image: { base64: string; mime: string }): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY no configurado")
  const mime = MIMES.has(image.mime) ? image.mime : "image/jpeg"
  const client = anthropicClient({ feature: "watcher.ver_imagen" }, { apiKey })
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: 600,
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: mime as "image/jpeg", data: image.base64 } },
        { type: "text", text: PROMPT },
      ],
    }],
  })
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim()
  if (!text) throw new Error("la IA no devolvió descripción")
  return text
}
