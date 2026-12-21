// Catálogo de "funciones" del dashboard que llaman APIs externas: la clave se
// guarda en api_calls.feature y aquí vive su nombre para la pestaña Costos.
// Una clave que no esté aquí se muestra tal cual (no rompe nada).
//
// SIN "use server": no es un endpoint.

export type FeatureInfo = { label: string; area: string }

export const FEATURES = {
  // Piloto de WhatsApp (extensión de Chrome)
  "whatsapp.interpretar":   { label: "Interpretar mensajes", area: "Piloto WhatsApp" },
  "whatsapp.clasificar":    { label: "Clasificar chat", area: "Piloto WhatsApp" },
  "whatsapp.aviso":         { label: "Redactar aviso al cliente", area: "Piloto WhatsApp" },
  "whatsapp.transcribir":   { label: "Transcribir notas de voz", area: "Piloto WhatsApp" },

  // Watcher de WhatsApp (Arturo on-demand: el número de los agentes, por MCP)
  "watcher.interpretar":    { label: "Revisar grupos (Watcher)", area: "Watcher WhatsApp" },
  "watcher.transcribir":    { label: "Transcribir notas de voz (Watcher)", area: "Watcher WhatsApp" },
  "watcher.ver_imagen":     { label: "Describir imágenes (Watcher)", area: "Watcher WhatsApp" },

  // Agentes autónomos (agent-runtime, vía agent_runs)
  "agentes.corrida":        { label: "Corrida de agente", area: "Agentes" },

  // Ad Lab y creativos
  "adlab.desde_cero":       { label: "Anuncio desde cero", area: "Ad Lab" },
  "adlab.desde_cero.imagen": { label: "Anuncio desde cero · imagen", area: "Ad Lab" },
  "anuncios.analizar":      { label: "Analizar anuncio", area: "Ad Lab" },
  "clonar_anuncio.adaptar": { label: "Clonar anuncio · adaptar", area: "Ad Lab" },
  "clonar_anuncio.guion":   { label: "Clonar anuncio · guion", area: "Ad Lab" },
  "clonar_imagen.extraer":  { label: "Clonar imagen · extraer", area: "Ad Lab" },
  "clonar_imagen.direccion": { label: "Clonar imagen · dirección visual", area: "Ad Lab" },
  "clonar_imagen.compatibilidad": { label: "Clonar imagen · compatibilidad", area: "Ad Lab" },
  "clonar_imagen.generar":  { label: "Clonar imagen · generar", area: "Ad Lab" },
  "carrusel.clonar":        { label: "Clonar carrusel", area: "Ad Lab" },
  "ad_nodes.llm":           { label: "Ad Nodes · texto", area: "Ad Nodes" },
  "ad_nodes.analisis":      { label: "Ad Nodes · análisis", area: "Ad Nodes" },
  "ad_nodes.generar":       { label: "Ad Nodes · imagen y video", area: "Ad Nodes" },
  "imagenes.redimensionar": { label: "Redimensionar imagen", area: "Ad Lab" },
  "video.describir":        { label: "Describir video o imagen", area: "Ad Lab" },
  "creativos.clasificar":   { label: "Clasificar creativo", area: "Creativos" },
  "creativos.brief":        { label: "Contenido del brief", area: "Creativos" },
  "creativos.conceptos":    { label: "Conceptos creativos", area: "Creativos" },
  "creativos.copy":         { label: "Copy del concepto", area: "Creativos" },
  "creativos.concepto_desde_creativo": { label: "Concepto desde creativo", area: "Creativos" },
  "creativos.autollenar":   { label: "Autollenar concepto", area: "Creativos" },
  "guiones.generar":        { label: "Generar guiones", area: "Creativos" },

  // Marcas, auditorías, reportes
  "brand_brains.importar":  { label: "Importar Brand Brain", area: "Brand Brains" },
  "brand_brains.lineas":    { label: "Líneas de marca", area: "Brand Brains" },
  "auditorias.anuncio":     { label: "Auditoría de anuncio", area: "Auditorías" },
  "auditorias.marca":       { label: "Auditoría de marca", area: "Auditorías" },
  "reportes.generar":       { label: "Generar reporte", area: "Reportes" },

  // Operación
  "ofertas.control":        { label: "Control de oferta", area: "Ofertas" },
  "servicios.sugerir":      { label: "Sugerir oferta de servicio", area: "Servicios" },
  "tareas.sugerir":         { label: "Sugerir tarea", area: "Tareas" },
  "captura_rapida.dashboard": { label: "Captura rápida", area: "Dashboard" },
  "captura_rapida.mcp":     { label: "Captura rápida", area: "MCP" },
  "telegram.clasificar":    { label: "Clasificar mensaje", area: "Bot de Telegram" },
  // Antes del 2026-12-18 la Captura rápida (dashboard y MCP) se registraba así.
  "telegram.standup":       { label: "Captura rápida (sin separar)", area: "Captura rápida" },
  "telegram.recibos":       { label: "Leer recibo", area: "Bot de Telegram" },
} satisfies Record<string, FeatureInfo>

export type FeatureKey = keyof typeof FEATURES

export function featureInfo(key: string): FeatureInfo {
  return (FEATURES as Record<string, FeatureInfo>)[key] ?? { label: key, area: "Otros" }
}

export const PROVIDERS: Record<string, string> = {
  anthropic: "Claude",
  gemini: "Gemini",
  groq: "Groq",
  apimart: "APIMart",
  replicate: "Replicate",
  openai: "OpenAI",
}
