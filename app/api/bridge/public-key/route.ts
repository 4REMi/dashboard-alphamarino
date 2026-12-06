import { NextResponse } from "next/server"
import { bridgePublicKey } from "@/lib/bridge/crypto"

// GET /api/bridge/public-key — la llave PÚBLICA que build.sh graba en el
// plugin. Es pública por diseño (solo sirve para verificar firmas).
export async function GET() {
  try {
    return NextResponse.json({ ok: true, public_key: bridgePublicKey(), alg: "ed25519" })
  } catch {
    return NextResponse.json({ ok: false, error: "BRIDGE_SIGNING_SEED no configurado" }, { status: 503 })
  }
}
