import { NextResponse } from "next/server"
import { accessFor, authenticateSite } from "@/lib/bridge/core"
import { fail, parseJson, readBody, unauthorized } from "../_shared"

// POST /api/bridge/access — quién puede usar el Bridge en este sitio ahora.
// Respuesta firmada con Ed25519; el plugin la guarda 5 minutos.
export async function POST(req: Request) {
  const raw = await readBody(req)
  if (raw === null) return fail(413, "cuerpo demasiado grande")
  const site = await authenticateSite(req, raw)
  if (!site) return unauthorized()
  const body = parseJson(raw) ?? {}
  const nonce = typeof body.nonce === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.nonce) ? body.nonce : ""
  if (!nonce) return fail(400, "nonce inválido")
  let signed
  try {
    signed = await accessFor(site, nonce, {
      wp: typeof body.wp_version === "string" ? body.wp_version : null,
      bridge: typeof body.bridge_version === "string" ? body.bridge_version : null,
    })
  } catch (e) {
    // Sin lista firmada el plugin se queda cerrado (hub_unreachable), nunca abierto.
    console.error(e)
    return fail(503, "no se pudo leer los accesos")
  }
  return NextResponse.json({ ok: true, ...signed })
}
