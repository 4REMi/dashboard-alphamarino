import { NextResponse } from "next/server"
import { authenticateSite, releaseFor } from "@/lib/bridge/core"
import { fail, parseJson, readBody, unauthorized } from "../_shared"

// POST /api/bridge/update — ¿hay versión nueva? Devuelve URL temporal (10 min),
// sha256 y firma Ed25519; el plugin no instala nada sin firma válida.
export async function POST(req: Request) {
  const raw = await readBody(req)
  if (raw === null) return fail(413, "cuerpo demasiado grande")
  const site = await authenticateSite(req, raw)
  if (!site) return unauthorized()
  const body = parseJson(raw) ?? {}
  const current = typeof body.current_version === "string" ? body.current_version.slice(0, 20) : "0"
  return NextResponse.json({ ok: true, ...(await releaseFor(current)) })
}
