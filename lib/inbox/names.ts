// Reconocer por nombre a quién pertenece un chat de WhatsApp. Reglas puras.

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()
// Palabras que no identifican a nadie (los grupos suelen llamarse «Marca x Alpha Marino»).
const STOP = new Set(["alpha", "marino", "am", "x", "y", "de", "la", "el", "los", "las", "grupo", "equipo", "team", "the", "and", "con", "del", "agencia", "soporte"])
export const tokens = (s: string) => norm(s).split(" ").filter((t) => t.length >= 3 && !STOP.has(t))

// ¿El nombre del chat corresponde a este nombre? Solo coincidencias claras.
export function matches(chatName: string, candidate: string | null | undefined): boolean {
  if (!candidate) return false
  const c = tokens(candidate)
  if (!c.length) return false
  const chat = new Set(tokens(chatName))
  // Todas las palabras significativas del candidato están en el nombre del chat
  // (o todas las del chat en el candidato, para chats con solo el nombre de pila).
  if (c.every((t) => chat.has(t))) return true
  const chatList = [...chat]
  return chatList.length >= 2 && chatList.every((t) => c.includes(t))
}

// La venta de este chat por nombre: el negocio, o la persona con nombre y
// apellido, y solo si hay una sola. Con una duda no se liga nada.
export function saleByName<T extends { name: string; company: string | null }>(chatName: string, sales: T[]): T | null {
  const hits = sales.filter((d) => matches(chatName, d.company) || (tokens(d.name).length >= 2 && tokens(chatName).length >= 2 && matches(chatName, d.name)))
  return hits.length === 1 ? hits[0] : null
}

// Teléfono del chat: viene en el id viejo de WhatsApp o en el nombre cuando la
// persona no está guardada en contactos. Un grupo o un id interno no lo tiene.
export function chatPhone(jid: string, name: string): string | null {
  const m = jid.match(/^(\d{10,15})@(?:c\.us|s\.whatsapp\.net)$/)
  if (m) return `+${m[1]}`
  if (jid.endsWith("@g.us")) return null
  const digits = name.replace(/[^0-9]/g, "")
  return /^\+?[\d\s()\-. ]+$/.test(name.trim()) && digits.length >= 10 && digits.length <= 15 ? `+${digits.length === 10 ? "52" : ""}${digits}` : null
}
