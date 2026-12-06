import { NextResponse } from "next/server"
import { registerSite } from "@/lib/bridge/core"
import { fail, parseJson, readBody } from "../_shared"

// POST /api/bridge/register — el plugin se reporta al activarse. Público a
// propósito (aún no hay llave compartida), con topes en registerSite. El sitio
// queda "pendiente": no recibe ningún acceso hasta que un admin abra la
// compuerta en /bridge (o aplique el autoaprobar del empleado que lo instaló).
export async function POST(req: Request) {
  const raw = await readBody(req)
  if (raw === null) return fail(413, "cuerpo demasiado grande")
  const body = parseJson(raw)
  if (!body) return fail(400, "JSON inválido")
  const result = await registerSite(body)
  if ("error" in result) return fail(400, result.error)
  return NextResponse.json({ ok: true, ...result })
}
