import { NextRequest, NextResponse } from "next/server"
import { timingSafeEqual } from "crypto"
import { runTrusted } from "@/lib/trusted-context"
import { createAdminClient } from "@/lib/supabase/admin"
import { syncSales } from "@/lib/sales/sync"

// Ventas: deja iguales las fichas del dashboard y las oportunidades de GHL
// (lib/sales/sync.ts). Vercel Cron lo llama cada 10 minutos (vercel.json) con
// `Authorization: Bearer <CRON_SECRET>`.
export const maxDuration = 300

function isAuthorized(req: NextRequest, secret: string): boolean {
  const provided = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "")
  if (!provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(secret)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ ok: false, error: "CRON_SECRET no configurado" }, { status: 500 })
  if (!isAuthorized(req, secret)) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })
  try {
    const result = await runTrusted("cron", () => syncSales(createAdminClient()))
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
