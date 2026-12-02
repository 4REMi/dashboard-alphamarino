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
  // Solo guiones, y solo si el proyecto tiene encendido "Referencias en el
  // panel": los anuncios de referencia de su brief y el enlace al brief.
  referencias?:    Referencia[]
  briefUrl?:       string | null
}

export interface Referencia {
  id:       string
  tipo:     "video" | "imagen"
  // "guion" = el anuncio que se tropicalizó en este guion; "formato" = imagen
  // de referencia del mismo brief (sin guion propio).
  rol:      "guion" | "formato"
  thumbUrl: string | null
  // Solo copias propias en Storage (no caducan). Sin ellas la miniatura no se puede abrir.
  playUrl:  string | null
  fullUrl:  string | null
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

export interface ReporteEntregado {
  id:         string
  titulo:     string
  periodo:    string
  entregadoEn: string | null
}

export interface PortalData {
  projectId:        string
  clienteNombre:    string
  logoUrl:          string | null
  // Logo de la marca del cliente (Brand Brain); si hay, el portal se co-brandea.
  clienteLogoUrl:   string | null
  cicloActualLabel: string | null
  diasRestantes:    number | null
  // Solo lo que el cliente necesita saber: cuánto se ha invertido en el ciclo.
  metricas: { inversion: number; moneda: string | null } | null
  // Reportes de paid media que el equipo marcó como "Entregado".
  reportes:         ReporteEntregado[]
  ciclosResumen: Record<string, { inversion: number | null; resultados: number | null; roas: number | null; cpa: number | null; inicio: string }>
  servicios:        Servicio[]
}

export type Status = "pendiente" | "aprobada" | "cambios"
export type Entry = { pieza: Pieza; servicio: Servicio; concepto: Concepto }
