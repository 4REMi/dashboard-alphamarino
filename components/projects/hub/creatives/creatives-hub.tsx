"use client"

import { useState, useEffect, useTransition } from "react"
import { useRouter } from "next/navigation"
import { ConceptsTable } from "./concepts-table"
import { RelationshipMap } from "./relationship-map"
import { LayoutGrid, Share2, X } from "lucide-react"
import { getCreativeConcepts, getCreativeAssets, getBriefsForProject } from "@/lib/actions/creatives"
import { getDriveImportStatus } from "@/lib/actions/drive-import"
import { getAssetMetaLinkStatus, type AssetMetaLinkStatus } from "@/lib/actions/paid-media-performance"
import type { CreativeConcept, CreativeAsset, CreativeBrief, PaidMediaCycle } from "@/lib/types"
import { formatCycleRange, cn } from "@/lib/utils"
import { Loader2, ChevronDown } from "lucide-react"

interface CreativesHubProps {
  projectId: string
  cycles: PaidMediaCycle[]
  // Ciclo elegido en la URL (?ciclo=…); por default el activo.
  initialCycleId?: string | null
  initialConcepts: CreativeConcept[]
  initialAssets: CreativeAsset[]
  isAdminOrSubadmin: boolean
  isProjectMember?: boolean
  brandBrains?: any[]
  brandLines?: any[]
  projectBrandBrainId?: string
  // «Referencias en el panel» del proyecto (migración 131).
  portalShowReferences?: boolean
  // Meta de creativos nuevos por ciclo (migración 132).
  newCreativesGoal?: number | null
}

export function CreativesHub({
  projectId,
  cycles,
  initialCycleId,
  initialConcepts,
  initialAssets,
  isAdminOrSubadmin,
  isProjectMember = false,
  brandBrains = [],
  brandLines = [],
  projectBrandBrainId,
  portalShowReferences = false,
  newCreativesGoal = null,
}: CreativesHubProps) {
  const activeCycle = cycles.find((c) => c.is_active) ?? cycles[0] ?? null
  // Lo que eligió el usuario; el ciclo que se usa se calcula abajo.
  const [pickedCycleId, setPickedCycleId] = useState<string | null>(initialCycleId ?? activeCycle?.id ?? null)
  // Si el ciclo de la página cambia desde fuera (p. ej. «Ver este ciclo» en el
  // historial de ciclos), el tracker lo sigue.
  const [prevInitialCycleId, setPrevInitialCycleId] = useState(initialCycleId)
  if (initialCycleId !== prevInitialCycleId) {
    setPrevInitialCycleId(initialCycleId)
    setPickedCycleId(initialCycleId ?? activeCycle?.id ?? null)
  }
  // En un proyecto recién creado el primer ciclo aparece DESPUÉS (router.refresh):
  // si lo elegido no es un ciclo válido, se usa el de la URL o el activo. Antes
  // quedaba en null y ConceptsTable ocultaba "Nuevo concepto" (exige cycleId).
  const selectedCycleId =
    pickedCycleId && cycles.some((c) => c.id === pickedCycleId) ? pickedCycleId
    : (initialCycleId && cycles.some((c) => c.id === initialCycleId) ? initialCycleId : null) ?? activeCycle?.id ?? null
  const router = useRouter()
  // Cambiar de ciclo actualiza la URL: la página vuelve a renderizar
  // "Anuncios en Meta" y campañas manuales para ese mismo ciclo.
  function selectCycle(id: string | null) {
    setPickedCycleId(id)
    router.replace(id ? `?ciclo=${id}#creative-tracker` : "#creative-tracker", { scroll: false })
  }
  const [concepts, setConcepts] = useState<CreativeConcept[]>(initialConcepts)
  const [assets, setAssets]     = useState<CreativeAsset[]>(initialAssets)
  const [briefs, setBriefs]     = useState<CreativeBrief[]>([])
  const [assetLinkStatus, setAssetLinkStatus] = useState<Record<string, AssetMetaLinkStatus>>({})
  const [isLoading, startLoad]  = useTransition()
  const [view, setView] = useState<"table" | "map">("table")

  const selectedCycle = cycles.find((c) => c.id === selectedCycleId) ?? null
  const isActiveCycle = selectedCycle?.is_active ?? false
  const canEdit         = isAdminOrSubadmin && isActiveCycle
  const canManageAssets = (isAdminOrSubadmin || isProjectMember) && isActiveCycle

  function reload() {
    if (!selectedCycleId) return
    startLoad(async () => {
      const [c, a, b, links] = await Promise.all([
        getCreativeConcepts(projectId, selectedCycleId),
        getCreativeAssets(projectId, selectedCycleId),
        getBriefsForProject(projectId),
        getAssetMetaLinkStatus(projectId, selectedCycleId),
      ])
      setConcepts(c)
      setAssets(a)
      setBriefs(b)
      setAssetLinkStatus(links)
    })
  }

  // Actualizar un asset puntual (ej. publicar/ocultar al cliente) sin
  // pedir de vuelta concepts+assets+briefs completos — antes cualquier
  // toggle de visibilidad disparaba ese refetch de 3 queries y se sentía
  // como recargar la página entera.
  function updateAssetLocal(assetId: string, patch: Partial<CreativeAsset>) {
    setAssets((prev) => prev.map((a) => a.id === assetId ? { ...a, ...patch } : a))
  }

  useEffect(() => {
    reload()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCycleId, projectId])

  // Importaciones desde Google Drive en curso: preguntar cada 5 s y
  // recargar cuando alguna termine (o falle). Ver lib/drive/import-jobs.ts.
  const importingIds = assets
    .filter((a) => a.import_status === "pending" || a.import_status === "importing")
    .map((a) => a.id)
  const importingKey = importingIds.join(",")
  useEffect(() => {
    if (!importingKey) return
    const ids = importingKey.split(",")
    let stopped = false
    const timer = setInterval(async () => {
      try {
        const states = await getDriveImportStatus(projectId, ids)
        if (stopped) return
        if (states.some((s) => s.status !== "pending" && s.status !== "importing")) reload()
        else for (const s of states) updateAssetLocal(s.id, { import_status: s.status, import_bytes_done: s.bytesDone, import_bytes_total: s.bytesTotal })
      } catch { /* siguiente vuelta */ }
    }, 5000)
    return () => { stopped = true; clearInterval(timer) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importingKey, projectId])

  if (cycles.length === 0) {
    return (
      <div className="text-center py-12 text-muted-foreground text-sm">
        <p>No hay ciclos activos.</p>
        <p className="text-xs mt-1">Abre un ciclo mensual desde el Hub Paid Media para empezar a trackear creativos.</p>
      </div>
    )
  }

  const cycleSelector = (
    <div className="relative">
      <select
        value={selectedCycleId ?? ""}
        onChange={(e) => selectCycle(e.target.value || null)}
        className="appearance-none text-sm border rounded-lg px-3 py-1.5 pr-8 bg-background focus:outline-none focus:ring-1 focus:ring-ring font-medium"
      >
        {cycles.map((cycle) => (
          <option key={cycle.id} value={cycle.id}>
            {formatCycleRange(cycle.start_date, cycle.end_date)}
            {cycle.is_active ? " (activo)" : ""}
          </option>
        ))}
      </select>
      <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
    </div>
  )

  const viewToggle = (
    <div className="flex items-center gap-1 border rounded-lg p-0.5">
      <button
        onClick={() => setView("table")}
        className={cn("flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md transition-colors", view === "table" ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
      >
        <LayoutGrid className="w-3.5 h-3.5" /> Tabla
      </button>
      <button
        onClick={() => setView("map")}
        className={cn("flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md transition-colors", view === "map" ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
      >
        <Share2 className="w-3.5 h-3.5" /> Mapa
      </button>
    </div>
  )

  // El mapa toma toda la pantalla — con muchos conceptos/assets el
  // layout crece bastante, y el espacio de una tarjeta normal del hub se
  // queda corto para navegarlo cómodo.
  if (view === "map") {
    return (
      <div className="fixed inset-0 z-50 bg-background flex flex-col">
        <div className="flex items-center gap-3 flex-wrap px-4 py-3 border-b border-border flex-shrink-0">
          <button onClick={() => setView("table")} className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors">
            <X className="w-4 h-4" /> Cerrar mapa
          </button>
          <div className="w-px h-5 bg-border" />
          {cycleSelector}
          {isLoading && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Cargando…
            </span>
          )}
          <div className="ml-auto">{viewToggle}</div>
        </div>
        <div className="flex-1 min-h-0">
          <RelationshipMap projectId={projectId} cycleId={selectedCycleId} />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Ciclo que se está viendo. Se cambia desde el Historial de Ciclos (arriba),
          que mueve toda la página; aquí solo se indica. El mapa (pantalla
          completa) conserva su selector porque desde ahí no se ve el historial. */}
      <div className="flex items-center gap-3 flex-wrap">
        {selectedCycle && (
          <span className="inline-flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Ciclo</span>
            <span className="font-medium text-foreground">{formatCycleRange(selectedCycle.start_date, selectedCycle.end_date)}</span>
            {selectedCycle.is_active && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">Activo</span>}
          </span>
        )}
        <a href="#historial-ciclos" className="text-xs font-medium text-primary hover:underline">Cambiar ciclo ↑</a>

        {isLoading && (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Cargando…
          </span>
        )}

        {!isActiveCycle && selectedCycle && (
          <span className="text-xs text-muted-foreground bg-muted px-2 py-1 rounded-full">
            Solo lectura — ciclo cerrado
          </span>
        )}

        <div className="ml-auto">{viewToggle}</div>
      </div>

      <ConceptsTable
        concepts={concepts}
        assets={assets}
        briefs={briefs}
        projectId={projectId}
        cycleId={selectedCycleId}
        isAdminOrSubadmin={canEdit}
        canManageAssets={canManageAssets}
        onRefresh={reload}
        onUpdateAsset={updateAssetLocal}
        assetLinkStatus={assetLinkStatus}
        brandBrains={brandBrains}
        brandLines={brandLines}
        projectBrandBrainId={projectBrandBrainId}
        portalShowReferences={portalShowReferences}
        // Ajuste del proyecto: no depende de que el ciclo esté activo.
        canConfigurePortal={isAdminOrSubadmin}
        isProjectAdmin={isAdminOrSubadmin}
        newCreativesGoal={newCreativesGoal}
        cycleOptions={cycles.map((c) => ({ id: c.id, label: formatCycleRange(c.start_date, c.end_date) }))}
      />
    </div>
  )
}
