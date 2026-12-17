// Configuración por variables de entorno (Railway → Variables).
// Ver agent-runtime/README.md para la lista completa y de dónde sale cada una.

function required(name: string): string {
  const v = process.env[name]?.trim()
  if (!v) throw new Error(`Falta la variable de entorno ${name}`)
  return v
}

const int = (name: string, fallback: number) => {
  const n = Number.parseInt(process.env[name] ?? "", 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export const config = {
  supabaseUrl: required("SUPABASE_URL"),
  supabaseServiceRoleKey: required("SUPABASE_SERVICE_ROLE_KEY"),
  // El SDK de Anthropic la lee solo de ANTHROPIC_API_KEY; aquí solo se valida que exista.
  anthropicApiKey: required("ANTHROPIC_API_KEY"),
  // URL pública del dashboard (Vercel). Los servidores de Anthropic llaman a
  // `${dashboardUrl}/api/mcp` con la API key del agente.
  dashboardUrl: required("DASHBOARD_URL").replace(/\/+$/, ""),
  // Carpeta de la sesión de WhatsApp. En Railway: un volumen montado en /data,
  // para no volver a escanear el QR en cada deploy.
  authDir: process.env.AUTH_DIR?.trim() || "/data/wa-auth",
  // Protege /qr (el QR para vincular el número).
  adminToken: required("RUNTIME_ADMIN_TOKEN"),
  port: int("PORT", 8080),
  // Interruptor global: con "true" el runner no ejecuta agentes (el gateway
  // sigue guardando mensajes, así nadie pierde contexto).
  paused: process.env.AGENTS_PAUSED?.trim().toLowerCase() === "true",
  runnerConcurrency: int("RUNNER_CONCURRENCY", 2),
  historyMessages: int("HISTORY_MESSAGES", 40),
}
