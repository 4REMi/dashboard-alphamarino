import { NextResponse } from "next/server"
import { authenticateSite, ingestEvents } from "@/lib/bridge/core"
import { fail, parseJson, readBody, unauthorized } from "../_shared"

// POST /api/bridge/events — bitácora del sitio: cambios, rechazos y ciclo de
// vida. Hasta 200 eventos por envío; reenviar el mismo evento no lo duplica.
export async function POST(req: Request) {
  const raw = await readBody(req)
  if (raw === null) return fail(413, "cuerpo demasiado grande")
  const site = await authenticateSite(req, raw)
  if (!site) return unauthorized()
  const body = parseJson(raw)
  if (!body) return fail(400, "JSON inválido")
  const result = await ingestEvents(site, body.events)
  if ("error" in result) return fail(400, result.error)
  return NextResponse.json({ ok: true, ...result })
}
