// Contrato de datos del portal del cliente. Lo arma
// app/share/concepts/[projectId]/page.tsx — no cambiar la forma sin tocarlo.

export interface Pieza {
  id:              string
  tipo:            "guion" | "video" | "imagen"
  titulo:          string
  sub:             string
  guion?:          { n: number; t: string }[]
  mediaUrl?:       string | null
  // Preview liviano (thumbnail_path) para grids; el original solo se carga
  // al darle play o abrir el visor.
  thumbUrl?:       string | null
  assetId?:        string
  briefId?:        string
  scriptKey?:      string
  client_status:   string | null
  client_feedback: string | null
  createdAt:       string
  // Reemplaza a una versión anterior (el cliente pidió cambios).
  nuevaVersion?:   boolean
  // Carrusel: todas sus imágenes en orden.
  carouselUrls?:   string[] | null
}

export interface Concepto {
  id:         string
  nombre:     string | null
  angulo:     string | null
  angleEmoji: string | null
  funnelCode: string | null
  funnel:     string | null
  vigencia:   "actual" | "evergreen" | "archivado"
  mes:        string | null
  estrategia: {
    principio:       string | null
    quien:           string
    awareness:       string | null
    teoriaGuiding:   string | null
    teoriaMecanismo: string | null
    porque:          string | null
    problema:        string | null
    objecion:        string | null
    transformacion:  string | null
  }
  piezas: Pieza[]
}

export interface Servicio {
  id:        string
  nombre:    string
  color:     string | null
  conceptos: Concepto[]
}

export interface PortalData {
  clienteNombre:    string
  logoUrl:          string | null
  cicloActualLabel: string | null
  diasRestantes:    number | null
  metricas: {
    inversion: number
    resultados: number
    resultadoLabel: string
    costoPorResultado: number | null
    impresiones: number
    clics: number
    moneda: string | null
  } | null
  ciclosResumen: Record<string, { inversion: number | null; resultados: number | null; roas: number | null; cpa: number | null; inicio: string }>
  servicios:        Servicio[]
}

export type Status = "pendiente" | "aprobada" | "cambios"
export type Entry = { pieza: Pieza; servicio: Servicio; concepto: Concepto }
