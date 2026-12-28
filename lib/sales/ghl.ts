// Cliente de la API de GHL (HighLevel v2) con el token de integración privada
// GHL_PRIVATE_TOKEN. Solo toca contactos y oportunidades de "aM Lead Pipeline";
// no manda mensajes. SIN "use server": nada de esto debe ser un endpoint.
// Docs: https://marketplace.gohighlevel.com/docs/

import { phoneKey, phoneVariants, type GhlOpp } from "@/lib/sales/core"

const BASE = "https://services.leadconnectorhq.com"
const LOCATION = "S5lOIhxrnLnJ0FNRMgi2"
const PIPELINE = "X9Y532sKJoFyhZFrSVYr"

export const ghlReady = () => !!process.env.GHL_PRIVATE_TOKEN

export class GhlError extends Error {
  code?: string
  existingId?: string
  constructor(message: string, code?: string, existingId?: string) { super(message); this.code = code; this.existingId = existingId }
}

async function call<T>(method: "GET" | "POST" | "PUT", path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<T> {
  const token = process.env.GHL_PRIVATE_TOKEN
  if (!token) throw new GhlError("Falta configurar GHL_PRIVATE_TOKEN en Vercel.")
  const res = await fetch(`${BASE}${path}${opts.query ? `?${new URLSearchParams(opts.query)}` : ""}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Version: "v4", Accept: "application/json", ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  })
  const data = await res.json().catch(() => null) as (T & { message?: unknown; code?: string; meta?: { existingId?: string } }) | null
  if (!res.ok) throw new GhlError(`GHL ${method} ${path} respondió ${res.status}: ${String(data?.message ?? "").slice(0, 200)}`, data?.code, data?.meta?.existingId)
  return data as T
}

export async function listOpportunities(filter: { contactId?: string } = {}): Promise<GhlOpp[]> {
  const out: GhlOpp[] = []
  for (let page = 1; page <= 50; page++) {
    const { opportunities } = await call<{ opportunities: GhlOpp[] }>("GET", "/opportunities/search", {
      query: { pipelineId: PIPELINE, status: "all", limit: "100", page: String(page), ...(filter.contactId ? { contactId: filter.contactId } : {}) },
    })
    out.push(...opportunities)
    if (opportunities.length < 100) break
  }
  return out
}

export interface OppPatch { pipelineStageId?: string; status?: string; monetaryValue?: number }

export async function updateOpportunity(id: string, patch: OppPatch): Promise<void> {
  await call("PUT", `/opportunities/${encodeURIComponent(id)}`, { body: patch })
}

export async function createOpportunity(input: OppPatch & { name: string; contactId: string; status: string }): Promise<string> {
  const { opportunity } = await call<{ opportunity: { id: string } }>("POST", "/opportunities/", /* sin la diagonal final GHL responde 404 */ { body: { ...input, name: input.name.slice(0, 255), pipelineId: PIPELINE } })
  return opportunity.id
}

interface Contact { id: string; phone?: string | null; email?: string | null }

// Busca a la persona por teléfono (en sus dos formatos) o correo; si no está,
// la crea. Nunca cambia el nombre ni los datos de un contacto que ya existe.
export async function findOrCreateContact(p: { name: string; company?: string | null; phone?: string | null; email?: string | null }): Promise<string | null> {
  const search = async (query: string) => (await call<{ contacts: Contact[] }>("GET", "/contacts/", { query: { locationId: LOCATION, query, limit: "20" } })).contacts ?? []
  const variants = phoneVariants(p.phone)
  for (const v of variants) {
    const hit = (await search(v)).find((c) => phoneKey(c.phone) === phoneKey(p.phone))
    if (hit) return hit.id
  }
  const email = p.email?.trim().toLowerCase()
  if (email) {
    const hit = (await search(email)).find((c) => c.email?.toLowerCase() === email)
    if (hit) return hit.id
  }
  if (!variants.length && !email) return null
  const { contact } = await call<{ contact: Contact }>("POST", "/contacts/upsert", {
    body: { name: p.name, ...(p.company ? { companyName: p.company } : {}), ...(variants.length ? { phone: variants[0] } : {}), ...(email ? { email } : {}), source: "Dashboard" },
  })
  return contact.id
}
