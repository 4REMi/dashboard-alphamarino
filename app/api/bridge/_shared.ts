import { NextResponse } from "next/server"

// Utilidades de las rutas /api/bridge/*. Estas rutas NO usan sesión: el plugin
// se autentica con HMAC (authenticateSite en lib/bridge/core.ts). proxy.ts deja
// pasar /api sin login a propósito.

export const MAX_BODY_BYTES = 512 * 1024

export async function readBody(req: Request): Promise<string | null> {
  const len = Number(req.headers.get("content-length") ?? "0")
  if (len > MAX_BODY_BYTES) return null
  const text = await req.text()
  return text.length > MAX_BODY_BYTES ? null : text
}

export function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text || "{}")
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export const fail = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status })
export const unauthorized = () => fail(401, "firma inválida")
