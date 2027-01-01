// Cliente de la API de GHL (HighLevel v2) con el token de integración privada
// GHL_PRIVATE_TOKEN. Toca contactos (y su nota de próximo paso) y oportunidades
// de "aM Lead Pipeline"; las conversaciones solo las lee: no manda mensajes. SIN "use server": nada de esto debe ser un endpoint.
// Docs: https://marketplace.gohighlevel.com/docs/

import { sameFullName } from "@/lib/inbox/names"
import { phoneKey, phoneVariants, type GhlOpp, type Touch } from "@/lib/sales/core"

const BASE = "https://services.leadconnectorhq.com"
const LOCATION = "S5lOIhxrnLnJ0FNRMgi2"
const PIPELINE = "X9Y532sKJoFyhZFrSVYr"

export const ghlReady = () => !!process.env.GHL_PRIVATE_TOKEN

export class GhlError extends Error {
  code?: string
  existingId?: string
  constructor(message: string, code?: string, existingId?: string) { super(message); this.code = code; this.existingId = existingId }
}

async function call<T>(method: "GET" | "POST" | "PUT", path: string, opts: { query?: Record<string, string>; body?: unknown; version?: string } = {}): Promise<T> {
  const token = process.env.GHL_PRIVATE_TOKEN
  if (!token) throw new GhlError("Falta configurar GHL_PRIVATE_TOKEN en Vercel.")
  const res = await fetch(`${BASE}${path}${opts.query ? `?${new URLSearchParams(opts.query)}` : ""}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Version: opts.version ?? "v4", Accept: "application/json", ...(opts.body ? { "Content-Type": "application/json" } : {}) },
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

interface Contact { id: string; phone?: string | null; email?: string | null; contactName?: string | null }

const searchContacts = async (query: string) => (await call<{ contacts: Contact[] }>("GET", "/contacts/", { query: { locationId: LOCATION, query, limit: "20" } })).contacts ?? []

// El contacto con ese nombre y apellido exactos, solo si hay uno y tiene
// teléfono. Sirve para los chats donde WhatsApp ya no muestra el número.
export async function contactByName(name: string): Promise<{ id: string; phone: string; email: string | null } | null> {
  if (!sameFullName(name, name)) return null
  const hits = (await searchContacts(name)).filter((c) => sameFullName(c.contactName, name))
  const [c] = hits
  return hits.length === 1 && phoneKey(c.phone) ? { id: c.id, phone: c.phone!, email: c.email ?? null } : null
}

// Busca a la persona por teléfono (en sus dos formatos) o correo; si no está,
// la crea. Nunca cambia el nombre ni los datos de un contacto que ya existe.
export async function findOrCreateContact(p: { name: string; company?: string | null; phone?: string | null; email?: string | null }): Promise<string | null> {
  const variants = phoneVariants(p.phone)
  for (const v of variants) {
    const hit = (await searchContacts(v)).find((c) => phoneKey(c.phone) === phoneKey(p.phone))
    if (hit) return hit.id
  }
  const email = p.email?.trim().toLowerCase()
  if (email) {
    const hit = (await searchContacts(email)).find((c) => c.email?.toLowerCase() === email)
    if (hit) return hit.id
  }
  if (!variants.length && !email) return null
  const { contact } = await call<{ contact: Contact }>("POST", "/contacts/upsert", {
    body: { name: p.name, ...(p.company ? { companyName: p.company } : {}), ...(variants.length ? { phone: variants[0] } : {}), ...(email ? { email } : {}), source: "Dashboard" },
  })
  return contact.id
}

export const ghlContactUrl = (contactId: string) => `https://app.gohighlevel.com/v2/location/${LOCATION}/contacts/detail/${contactId}`

// ── Conversaciones (solo lectura) ─────────────────────────────────

const V2021 = "2021-07-28" // conversaciones y notas todavía no existen en v4
interface Conversation { contactId: string; lastMessageDate?: number | string; lastMessageDirection?: string; lastMessageBody?: string; sort?: number[] }

// Último mensaje de cada contacto (las 200 conversaciones más recientes).
let touches: { at: number; map: Map<string, Touch> } | null = null
export async function lastTouches(): Promise<Map<string, Touch>> {
  if (touches && Date.now() - touches.at < 60_000) return touches.map
  const map = new Map<string, Touch>()
  let after = ""
  for (let page = 0; page < 2; page++) {
    const { conversations } = await call<{ conversations: Conversation[] }>("GET", "/conversations/search", {
      version: V2021, query: { locationId: LOCATION, sortBy: "last_message_date", sort: "desc", limit: "100", ...(after ? { startAfterDate: after } : {}) },
    })
    for (const c of conversations) {
      const at = Number(c.lastMessageDate)
      if (!at || !c.lastMessageDirection || map.has(c.contactId)) continue
      map.set(c.contactId, { from: c.lastMessageDirection === "inbound" ? "ellos" : "nosotros", at: new Date(at).toISOString(), text: c.lastMessageBody?.slice(0, 240) || null })
    }
    const last = conversations.at(-1)
    after = String(last?.sort?.[0] ?? last?.lastMessageDate ?? "")
    if (conversations.length < 100 || !after) break
  }
  touches = { at: Date.now(), map }
  return map
}

// ── Próximo paso ──────────────────────────────────────────────────

const NOTE = "Próximo paso (dashboard)"
// Una sola nota por contacto, que se actualiza: así GHL no se llena de notas.
export async function saveNextStep(contactId: string, step: string | null, date: string | null): Promise<void> {
  const path = `/contacts/${encodeURIComponent(contactId)}/notes`
  const { notes } = await call<{ notes?: { id: string; body?: string; bodyText?: string }[] }>("GET", path, { version: V2021 })
  const mine = (notes ?? []).find((n) => (n.bodyText ?? n.body ?? "").includes(NOTE))
  const text = [step, date].filter(Boolean).join(" · ")
  if (!text && !mine) return
  const body = { body: `${NOTE}: ${text || "sin pendiente"}` }
  await call(mine ? "PUT" : "POST", mine ? `${path}/${encodeURIComponent(mine.id)}` : path, { version: V2021, body })
}
