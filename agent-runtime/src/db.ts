import { createClient } from "@supabase/supabase-js"
import { config } from "./config.js"

// Service role: el runtime es un servidor de confianza. Lo que hace el agente
// en el dashboard NO pasa por aquí: pasa por el MCP con la API key del agente,
// con sus permisos de empleado.
export const db = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

export interface ChatRow {
  id: string
  jid: string
  name: string
  project_id: string | null
  client_context: string | null
}

export interface AgentRow {
  id: string
  profile_id: string
  name: string
  role: string
  instructions: string
  model: string
  effort: "low" | "medium" | "high" | "xhigh" | "max"
  tools: string[] | null
  enabled: boolean
  limits: { max_msgs_per_hour?: number; debounce_seconds?: number } | null
}

export interface JobRow {
  id: string
  agent_id: string
  chat_id: string | null
  kind: "mensaje" | "horario" | "manual"
  payload: Record<string, unknown>
  attempts: number
}

export async function must<T>(p: PromiseLike<{ data: T; error: unknown }>): Promise<T> {
  const { data, error } = await p
  if (error) throw error instanceof Error ? error : new Error(JSON.stringify(error))
  return data
}

// Igual que must, pero la fila tiene que existir (para .single()).
export async function one<T>(p: PromiseLike<{ data: T | null; error: unknown }>, what: string): Promise<T> {
  const data = await must(p)
  if (data == null) throw new Error(`No se encontró ${what}`)
  return data
}
