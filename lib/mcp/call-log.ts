import { after } from "next/server"
import type { McpServer } from "@modelcontextprotocol/server"
import { createAdminClient } from "@/lib/supabase/admin"

// Registro de llamadas al MCP (tabla mcp_tool_calls, migración 140): una
// fila por herramienta llamada, con quién, qué argumentos (recortados y con
// secretos tapados), si salió bien, cuánto tardó y por qué conexión (API key
// u OAuth). Se engancha a server.registerTool igual que withToolDeadlines,
// así que TODA herramienta registrada pasa por aquí sin tocar cada archivo,
// y como corre en el servidor no se puede saltar desde el cliente.
//
// Debe llamarse ANTES que withToolDeadlines (lib/mcp/tools.ts): el primer
// parche queda por fuera, así el registro también ve los tiempos agotados.
//
// El insert va en after() (se completa después de responder, sin sumar
// latencia) y nunca rompe la herramienta si falla.
//
// SIN "use server" a propósito: nada de esto debe ser un endpoint.

const MAX_STRING = 300
const MAX_ARRAY = 20
const MAX_DEPTH = 4
const MAX_ERROR = 500
const SECRET_KEY = /token|secret|password|contrase|api_?key|authorization|bearer/i

export function sanitizeArgs(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value
  if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}… (+${value.length - MAX_STRING} caracteres)` : value
  if (depth >= MAX_DEPTH) return "[…]"
  if (Array.isArray(value)) {
    const out = value.slice(0, MAX_ARRAY).map((v) => sanitizeArgs(v, depth + 1))
    if (value.length > MAX_ARRAY) out.push(`… (+${value.length - MAX_ARRAY} elementos)`)
    return out
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = SECRET_KEY.test(k) ? "[oculto]" : sanitizeArgs(v, depth + 1)
    return out
  }
  return String(value)
}

type Extra = { profileId?: unknown; via?: unknown; apiKeyId?: unknown; oauthGrantId?: unknown }
type Ctx = { http?: { authInfo?: { extra?: Extra } }; authInfo?: { extra?: Extra } }

// El SDK pasa (args, ctx) a las herramientas con inputSchema y (ctx) a las
// que no tienen: se busca el objeto que trae authInfo.
function findAuth(args: unknown[]): Extra {
  for (const a of args) {
    const c = a as Ctx | null
    const extra = c?.http?.authInfo?.extra ?? c?.authInfo?.extra
    if (extra) return extra
  }
  return {}
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null)
const clip = (s: string) => (s.length > MAX_ERROR ? `${s.slice(0, MAX_ERROR)}…` : s)

function resultError(result: unknown): string | null {
  const r = result as { isError?: boolean; content?: { type?: string; text?: string }[] } | null
  if (!r?.isError) return null
  return clip(r.content?.find((c) => c.type === "text")?.text ?? "Error sin mensaje")
}

function record(row: Record<string, unknown>) {
  const insert = async () => {
    const { error } = await createAdminClient().from("mcp_tool_calls").insert(row)
    if (error) console.error("[mcp] no se pudo registrar la llamada:", error.message)
  }
  try {
    after(insert)
  } catch {
    // Fuera del contexto de una petición de Next (no debería pasar): se manda igual.
    insert().catch(() => {})
  }
}

export function withCallLog(server: McpServer) {
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown
  ;(server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, cb: unknown) => {
    const handler = cb as (...args: unknown[]) => Promise<unknown>
    const tool = String(name)
    const wrapped = async (...args: unknown[]) => {
      const started = Date.now()
      const auth = findAuth(args)
      const input = args.length > 1 ? args[0] : null
      const base = {
        tool,
        profile_id: str(auth.profileId),
        via: str(auth.via),
        api_key_id: str(auth.apiKeyId),
        oauth_grant_id: str(auth.oauthGrantId),
        args: input && typeof input === "object" && Object.keys(input).length ? sanitizeArgs(input) : null,
      }
      try {
        const result = await handler(...args)
        const error = resultError(result)
        record({ ...base, ok: !error, error, duration_ms: Date.now() - started })
        return result
      } catch (e) {
        record({ ...base, ok: false, error: clip(e instanceof Error ? e.message : String(e)), duration_ms: Date.now() - started })
        throw e
      }
    }
    return register(name, config, wrapped)
  }
}

// Retención: borra lo de más de `days` días. La llama el cron diario.
export async function purgeOldToolCalls(days = 180): Promise<{ deleted: number }> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString()
  const { count, error } = await createAdminClient().from("mcp_tool_calls").delete({ count: "exact" }).lt("created_at", cutoff)
  if (error) throw new Error(error.message)
  return { deleted: count ?? 0 }
}
