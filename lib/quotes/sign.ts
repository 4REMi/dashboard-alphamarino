import { createHmac, timingSafeEqual } from "node:crypto"

// Firma del aviso de Make para UNA cotización (QUOTES_WEBHOOK_SECRET nunca
// sale del servidor). Solo permite ligar los links de esa cotización.
export function signLead(leadId: string): string | null {
  const secret = process.env.QUOTES_WEBHOOK_SECRET
  return secret ? createHmac("sha256", secret).update(`make-callback:${leadId}`).digest("hex") : null
}
export function validLeadSignature(leadId: string | null, sig: string | null): boolean {
  const expected = leadId && sig ? signLead(leadId) : null
  if (!expected || !sig || sig.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
}
