"use client"

import { useRouter } from "next/navigation"
import { BrandLineInfoIcon, BrandLineChip } from "@/components/projects/hub/creatives/brand-line-info"
import { ScriptQuickView } from "./script-quick-view"
import { useEffect, useMemo, useState, useTransition } from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ConceptModal } from "./concept-modal"
import { AssetModal } from "./asset-modal"
import { generateCreativeConcepts, confirmAIDrafts, deleteConcept, bulkDeleteConcepts, deleteBrief, deleteAsset, toggleClientVisible, updateBriefTitle, setAssetBrief, moveAssetsToConcept, setAssetInternalApproval, autoApproveBriefScripts, setAssetOriginCycle } from "@/lib/actions/creatives"
import { CONCEPT_STATUS_COLORS, CONCEPT_STATUS_LABELS, AWARENESS_LABELS, ANGLE_GUIDE, PRODUCTION_STATUS_COLORS, VERDICT_COLORS } from "@/lib/constants/creatives"
import type { CreativeConcept, CreativeAsset, CreativeBrief, BrandLine, AdCloneLine } from "@/lib/types"
import type { AIDraftConcept } from "@/lib/actions/creatives"
import type { AssetMetaLinkStatus } from "@/lib/actions/paid-media-performance"
import { BriefCreator } from "./brief-creator"
import { AssetCopyBank } from "./asset-copy-bank"
import { QuickScriptModal } from "./quick-script-modal"
import { Plus, Sparkles, Check, X, Loader2, Star, ArrowUpRight, Pencil, Trash2, Link2, FileText, Upload, ChevronDown, Film, ImageIcon, Eye, EyeOff, MessageSquare, Clock, Radio, AlertTriangle, ArrowRightLeft, Share2, ScanSearch } from "lucide-react"
import { cn } from "@/lib/utils"
import { PortalReferencesToggle } from "./portal-references-toggle"
import { isNewInCycle } from "@/lib/utils/new-creatives"
import { NewCreativesCounter } from "./new-creatives-counter"
import { retryDriveImport } from "@/lib/actions/drive-import"
import { importProgressLabel } from "@/lib/utils/import-progress"
import { PlatformIcon } from "@/components/ui/platform-icon"
import { ConceptAnalysisModal } from "@/components/ad-lab/concept-analysis-modal"
import { toAnalysis } from "@/components/projects/hub/creatives/classify-uploader"
import { ClassifyUploader } from "@/components/projects/hub/creatives/classify-uploader"
import { UnassignedAssets } from "@/components/projects/hub/creatives/unassigned-assets"

function fmt$(v: number) {
  return `$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
}

// Rollup a nivel concepto — no todo asset tiene por qué estar corriendo
// (la mayoría son candidatos para revisión del cliente), así que esto
// solo suma los que SÍ tienen link real a un ad de Meta.
function conceptLiveRollup(conceptAssetIds: string[], assetLinkStatus: Record<string, AssetMetaLinkStatus>) {
  let anyActive = false
  let totalSpend = 0
  const metaAds = new Set<string>()
  const campaigns = new Set<string>()
  const manual = new Set<string>()
  for (const id of conceptAssetIds) {
    const s = assetLinkStatus[id]
    if (!s) continue
    anyActive = anyActive || s.anyActive
    totalSpend += s.totalSpend
    for (const ad of s.ads) if (ad.status === "ACTIVE") { metaAds.add(ad.adId); if (ad.campaignName) campaigns.add(ad.campaignName) }
    for (const ch of s.manualChannels) manual.add(ch)
  }
  // Un renglón por canal donde corre hoy: Meta (con # de anuncios) + manuales.
  const channels: { channel: string; count: number }[] = [
    ...(metaAds.size ? [{ channel: "Meta", count: metaAds.size }] : []),
    ...[...manual].map((ch) => ({ channel: ch, count: 0 })),
  ]
  return { anyActive, totalSpend, channels, campaigns: [...campaigns] }
}

// Medalla compacta: punto verde + logo de cada plataforma donde corre hoy.
function LiveMedal({ rollup }: { rollup: ReturnType<typeof conceptLiveRollup> }) {
  if (!rollup.anyActive || !rollup.channels.length) return null
  const title = `Corriendo en ${rollup.channels.map((c) => (c.count ? `${c.channel} (${c.count} anuncio${c.count === 1 ? "" : "s"})` : c.channel)).join(", ")}${rollup.campaigns.length ? ` — ${rollup.campaigns.join(" · ")}` : ""} — ${fmt$(rollup.totalSpend)} este ciclo`
  return (
    <span title={title} className="inline-flex items-center gap-1.5 h-5 pl-1.5 pr-2 rounded-full border border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
      {rollup.channels.map((c) => (
        <span key={c.channel} className="inline-flex items-center gap-0.5">
          <PlatformIcon channel={c.channel} size={11} className="text-foreground" />{c.count > 1 ? c.count : ""}
        </span>
      ))}
    </span>
  )
}

// One entry per script inside a brief's adapted_script — mirrors the
// normalization used on the client portal, so admin and client agree on
// what counts as "a script" and what its status/feedback is.
interface ScriptReviewEntry {
  key: string
  label: string
  status: "pending_review" | "approved" | "changes_requested"
  feedback: string | null
}

function scriptReviewEntries(brief: CreativeBrief): ScriptReviewEntry[] {
  const raw = brief.adapted_script as Record<string, AdCloneLine[]> | AdCloneLine[] | null
  if (!raw) return []
  const reviews = brief.script_reviews ?? {}
  const titles = brief.script_titles ?? {}
  if (Array.isArray(raw)) {
    if (!raw.length) return []
    const r = reviews["_single"]
    return [{ key: "_single", label: titles["_single"] || "Guión", status: r?.client_status ?? "pending_review", feedback: r?.client_feedback ?? null }]
  }
  return Object.entries(raw)
    .filter(([, lines]) => lines?.length)
    .map(([key, ], i) => {
      const r = reviews[key]
      const label = titles[key] || `Guión ${Object.keys(raw).length > 1 ? `#${i + 1}` : ""}`.trim()
      return { key, label, status: r?.client_status ?? "pending_review", feedback: r?.client_feedback ?? null }
    })
}

// Briefs del concepto que todavía no tienen ningún creativo ligado
// (creative_assets.brief_id). Es lo que el editor tiene pendiente de producir.
export function briefsWithoutAssets(conceptBriefs: CreativeBrief[], conceptAssets: CreativeAsset[]): CreativeBrief[] {
  const linked = new Set(conceptAssets.map((a) => a.brief_id).filter(Boolean))
  return conceptBriefs.filter((b) => !linked.has(b.id))
}

const SCRIPT_STATUS_STYLE: Record<ScriptReviewEntry["status"], { label: string; className: string }> = {
  pending_review:    { label: "Pendiente",       className: "bg-amber-50 text-amber-700 border-amber-200" },
  approved:          { label: "Aprobado",        className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  changes_requested: { label: "Cambios pedidos", className: "bg-red-50 text-red-700 border-red-200" },
}

// Pastillas de guion clickeables: abren la vista ligera para revisar y
// corregir el guion sin salir del concepto (ver script-quick-view.tsx).
export function BriefScriptStatus({ brief, canEdit, projectId, onRefresh }: { brief: CreativeBrief; canEdit: boolean; projectId?: string; onRefresh?: () => void }) {
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [approving, startApprove] = useTransition()
  const approve = (keys?: string[]) => projectId && startApprove(async () => { await autoApproveBriefScripts(brief.id, projectId, keys); onRefresh?.() })
  const entries = scriptReviewEntries(brief)
  if (entries.length === 0) return null
  const changes = entries.filter((e) => e.status === "changes_requested")

  return (
    <div className="mt-1.5 space-y-1">
      <div className="flex flex-wrap gap-1">
        {entries.map((e) => (
          <button type="button" key={e.key} onClick={() => setOpenKey(e.key)} title="Ver y editar guion"
            className={cn("text-[10px] font-medium px-1.5 py-0.5 rounded border hover:ring-1 hover:ring-current transition-shadow", SCRIPT_STATUS_STYLE[e.status].className)}>
            {e.label} · {SCRIPT_STATUS_STYLE[e.status].label}
          </button>
        ))}
        {canEdit && projectId && entries.some((e) => e.status !== "approved") && (
          <button type="button" onClick={() => approve(entries.length === 1 ? [entries[0].key] : undefined)} disabled={approving}
            title="Aprobar sin revisión del cliente"
            className="text-[10px] font-semibold px-1.5 py-0.5 rounded border border-emerald-300 text-emerald-700 hover:bg-emerald-50 inline-flex items-center gap-0.5 disabled:opacity-50 dark:text-emerald-300 dark:border-emerald-800">
            <Check className="w-2.5 h-2.5" />{entries.length === 1 ? "Aprobar" : "Aprobar guiones"}
          </button>
        )}
      </div>
      {changes.length > 0 && (
        <div className="space-y-1">
          {changes.filter((e) => e.feedback).map((e) => (
            <button type="button" key={e.key} onClick={() => setOpenKey(e.key)} className="block w-full text-left text-[11px] text-red-800 bg-red-50/70 border border-red-100 rounded-lg px-2.5 py-1.5 hover:bg-red-50">
              <span className="font-semibold">{e.label}:</span> &quot;{e.feedback}&quot;
            </button>
          ))}
        </div>
      )}
      {openKey && <ScriptQuickView brief={brief} scripts={entries} initialKey={openKey} canEdit={canEdit} onClose={() => setOpenKey(null)} onRefresh={onRefresh} />}
    </div>
  )
}

const FUNNEL_COLORS: Record<string, string> = {
  TOF: "bg-sky-100 text-sky-700",
  MOF: "bg-violet-100 text-violet-700",
  BOF: "bg-emerald-100 text-emerald-700",
}

interface ConceptsTableProps {
  // Ciclos del proyecto (para «De oct…» y mover un creativo de ciclo).
  cycleOptions?: { id: string; label: string }[]
  // Meta de creativos nuevos por ciclo del proyecto (migración 132). null = sin meta.
  newCreativesGoal?: number | null
  // Admin/subadmin aunque el ciclo esté cerrado (ajustes del proyecto).
  isProjectAdmin?: boolean
  // «Referencias en el panel» (ajuste del proyecto) y si quien ve puede cambiarlo.
  portalShowReferences?: boolean
  canConfigurePortal?: boolean
  concepts: CreativeConcept[]
  assets: CreativeAsset[]
  briefs?: CreativeBrief[]
  projectId: string
  cycleId: string | null
  isAdminOrSubadmin: boolean
  canManageAssets?: boolean
  onRefresh: () => void
  // Actualiza un asset en el state local del padre sin volver a pedir
  // concepts+assets+briefs completos — publicar/ocultar un asset para el
  // cliente es la acción más frecuente de esta pantalla y no cambia la
  // lista de conceptos ni de briefs, así que no necesita ese refetch de 3
  // queries (antes se sentía como recargar la página entera).
  onUpdateAsset: (assetId: string, patch: Partial<CreativeAsset>) => void
  // Vista inversa del link a Meta — qué assets están corriendo de verdad
  // como ad activo, y cuánto llevan gastado este ciclo. Ver
  // lib/actions/paid-media-performance.ts:getAssetMetaLinkStatus.
  assetLinkStatus: Record<string, AssetMetaLinkStatus>
  brandBrains?: any[]
  brandLines?: BrandLine[]
  projectBrandBrainId?: string
}

// ── Assets: piezas con versiones y estado escrito ───────────────────────────

const ASSET_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/creative-assets/`

function assetThumbUrl(a: CreativeAsset): string | null {
  if (a.thumbnail_path) return ASSET_BASE + a.thumbnail_path
  if (a.file_path) return ASSET_BASE + a.file_path
  return a.asset_url
}

function assetFileUrl(a: CreativeAsset): string | null {
  return a.file_path ? ASSET_BASE + a.file_path : a.asset_url
}

// Mini "deck de cartas" con las miniaturas de los 3 creativos más recientes
// del concepto (solo la versión vigente de cada pieza) y cuántos son.
function CreativeDeck({ assets }: { assets: CreativeAsset[] }) {
  const pieces = buildPieces(assets)
  const latest = pieces.map((p) => p.current).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 3)
  const n = pieces.length
  // Atrás la más vieja de las tres; enfrente la más reciente.
  const cards = [...latest].reverse()
  const tilt = cards.length === 3 ? [-9, 0, 9] : cards.length === 2 ? [-6, 6] : [0]
  return (
    <span className="relative inline-flex items-center pl-1 pr-1.5" title={`${n} creativo${n !== 1 ? "s" : ""}`}>
      <span className="relative h-9" style={{ width: 22 + (cards.length - 1) * 9 }}>
        {cards.map((a, i) => {
          const url = assetThumbUrl(a)
          const isVideo = (a.file_type ?? "").startsWith("video") && !a.thumbnail_path
          return (
            <span key={a.id}
              className="absolute top-0 w-[26px] h-9 rounded-[4px] overflow-hidden bg-muted ring-2 ring-background shadow-sm"
              style={{ left: i * 9, transform: `rotate(${tilt[i]}deg)`, transformOrigin: "50% 100%", zIndex: i }}>
              {url ? (
                isVideo
                  ? <video src={url} muted playsInline preload="metadata" className="w-full h-full object-cover pointer-events-none" />
                  // eslint-disable-next-line @next/next/no-img-element
                  : <img src={url} alt="" loading="lazy" className="w-full h-full object-cover" />
              ) : <ImageIcon className="w-3 h-3 m-auto mt-3 text-muted-foreground" />}
            </span>
          )
        })}
      </span>
      <span className="ml-1.5 text-[11px] font-semibold tabular-nums text-foreground/80">{n}</span>
    </span>
  )
}

// Una pieza = la versión vigente + las anteriores (encadenadas con
// revises_asset_id). Así una revisión no aparece como un asset más.
interface AssetPiece { current: CreativeAsset; versions: CreativeAsset[] }

function buildPieces(assets: CreativeAsset[]): AssetPiece[] {
  const byId = new Map(assets.map((a) => [a.id, a]))
  const superseded = new Set(assets.map((a) => a.revises_asset_id).filter((id): id is string => !!id))
  return assets
    .filter((a) => !superseded.has(a.id))
    .map((head) => {
      const versions = [head]
      let cur = head
      while (cur.revises_asset_id && byId.has(cur.revises_asset_id)) {
        cur = byId.get(cur.revises_asset_id)!
        versions.unshift(cur)
      }
      return { current: head, versions }
    })
}

// Estado escrito — antes eran ojitos de colores sin explicación.
function assetStatus(a: CreativeAsset): { label: string; detail: string } {
  if (a.client_status === "approved") return a.client_visible ? { label: "Aprobado", detail: "El cliente lo aprobó." } : { label: "Aprobado por el equipo", detail: "Sin revisión del cliente." }
  if (!a.client_visible) return { label: "Borrador", detail: "Solo el equipo lo ve." }
  if (a.client_status === "changes_requested") return { label: "Cambios pedidos", detail: "El cliente pidió cambios." }
  return { label: "En revisión del cliente", detail: "El cliente lo ve y aún no responde." }
}

export function AssetPieceCard({ piece, live, canManage, canApprove, onOpen, onNewVersion, onApprove, cycleTag, cycleOptions, onMoveCycle, onRetryImport }: {
  // Importación desde Drive que falló (ver lib/drive/import-jobs.ts).
  onRetryImport?: () => void
  piece: AssetPiece
  live: AssetMetaLinkStatus | undefined
  canManage: boolean
  canApprove?: boolean
  onOpen: () => void
  onNewVersion: () => void
  onApprove?: (approved: boolean) => void
  // "Nuevo del ciclo" o de qué ciclo viene (ver lib/utils/new-creatives.ts).
  cycleTag?: { isNew: boolean; label: string } | null
  cycleOptions?: { id: string; label: string }[]
  // Mover a mano el ciclo en el que cuenta la pieza (admin/subadmin).
  onMoveCycle?: (cycleId: string) => void
}) {
  const a = piece.current
  const thumb = assetThumbUrl(a)
  const importing = a.import_status === "pending" || a.import_status === "importing"
  const importFailed = a.import_status === "error"
  const status = importing
    ? { label: `Importando de Drive${importProgressLabel(a.import_bytes_done, a.import_bytes_total) ? ` · ${importProgressLabel(a.import_bytes_done, a.import_bytes_total)}` : "…"}`, detail: a.drive_file_name ?? "Copiando el archivo al Dashboard." }
    : importFailed
      ? { label: "Falló la importación", detail: a.drive_file_name ?? "Desde Google Drive" }
      : assetStatus(a)
  const needsChanges = a.client_visible && a.client_status === "changes_requested"
  // Mismo significado que las pastillas del tracker: rojo = cambios
  // pedidos, verde = aprobado, ámbar = borrador (sin publicar), neutro =
  // esperando al cliente.
  const tone = a.client_status === "approved"
    ? "bg-emerald-50 border-emerald-200 dark:bg-emerald-950/30 dark:border-emerald-900"
    : !a.client_visible
      ? "bg-amber-50 border-amber-200 dark:bg-amber-950/30 dark:border-amber-900"
      : needsChanges
        ? "bg-red-50 border-red-200 dark:bg-red-950/30 dark:border-red-900"
        : "bg-card"
  return (
    <div className={cn("rounded-xl border overflow-hidden flex flex-col", tone)}>
      <button type="button" onClick={onOpen} disabled={importing || importFailed} className="relative aspect-[4/5] bg-muted/50 flex items-center justify-center group disabled:cursor-default">
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumb} alt="" className="w-full h-full object-cover" />
        ) : (
          <ImageIcon className="w-6 h-6 text-muted-foreground/40" />
        )}
        {a.file_type === "video" && (
          <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 text-[10px] font-medium bg-black/60 text-white px-1.5 py-0.5 rounded">
            <Film className="w-3 h-3" /> Video
          </span>
        )}
        {(a.carousel_urls?.length ?? 0) > 1 && (
          <span className="absolute bottom-1.5 left-1.5 text-[10px] font-medium bg-black/60 text-white px-1.5 py-0.5 rounded">
            Carrusel · {a.carousel_urls!.length}
          </span>
        )}
        {piece.versions.length > 1 && (
          <span className="absolute top-1.5 left-1.5 text-[10px] font-semibold bg-black/60 text-white px-1.5 py-0.5 rounded">
            v{piece.versions.length}
          </span>
        )}
        {live?.anyActive && (
          <span className="absolute top-1.5 right-1.5 text-[10px] font-semibold bg-black/60 text-white px-1.5 py-0.5 rounded" title="Corriendo este ciclo">
            {[live.metaActive ? "Meta" : null, ...(live.manualChannels ?? [])].filter(Boolean).join(" + ")} · {fmt$(live.totalSpend)}
          </span>
        )}
        {(importing || importFailed) && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/40">
            <span className={cn("inline-flex items-center gap-1.5 text-[11px] font-medium text-white px-2 py-1 rounded", importFailed ? "bg-red-600/90" : "bg-black/60")}>
              {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <AlertTriangle className="w-3.5 h-3.5" />}
              {importing ? "Importando de Drive" : "No se pudo importar"}
            </span>
          </span>
        )}
        <span className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors" />
      </button>
      <div className="p-2.5 space-y-1.5 flex-1 flex flex-col">
        <div>
          <p className="text-xs font-medium">{status.label}</p>
          <p className="text-[11px] text-muted-foreground">{status.detail}</p>
        </div>
        {cycleTag && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", cycleTag.isNew ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>
              {cycleTag.isNew ? "Nuevo del ciclo" : cycleTag.label}
            </span>
            {onMoveCycle && cycleOptions && cycleOptions.length > 1 && (
              <select
                aria-label="Ciclo en que se produjo este creativo"
                title="Ciclo en que se produjo. Ahí suma para la meta de creativos nuevos."
                value={piece.versions[0].cycle_id ?? ""}
                onChange={(e) => { if (e.target.value && e.target.value !== piece.versions[0].cycle_id) onMoveCycle(e.target.value) }}
                className="h-6 max-w-full rounded border border-border bg-background px-1 text-[10px] text-muted-foreground"
              >
                {!piece.versions[0].cycle_id && <option value="">Sin ciclo</option>}
                {cycleOptions.map((o) => <option key={o.id} value={o.id}>Producido en {o.label}</option>)}
              </select>
            )}
          </div>
        )}
        {needsChanges && a.client_feedback && (
          <div className="text-xs bg-background/70 border-l-2 border-red-300 rounded-r px-2.5 py-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap leading-snug">
            <span className="block text-[10px] font-semibold text-muted-foreground mb-0.5">Lo que pidió el cliente</span>
            {a.client_feedback}
          </div>
        )}
        {importFailed && (
          <div className="text-[11px] space-y-1">
            {a.import_error && <p className="text-red-700 dark:text-red-400 leading-snug">{a.import_error}</p>}
            {canManage && onRetryImport && (
              <button type="button" onClick={onRetryImport} className="font-medium text-primary hover:underline">Reintentar</button>
            )}
          </div>
        )}
        {!importing && !importFailed && canApprove && onApprove && (a.client_status === "approved" ? (
          !a.client_visible && <button type="button" onClick={() => onApprove(false)} className="text-[11px] text-left text-muted-foreground hover:text-foreground">Quitar aprobación</button>
        ) : (
          <button type="button" onClick={() => onApprove(true)}
            className="mt-1 h-7 rounded-md border border-emerald-300 bg-background text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50 inline-flex items-center justify-center gap-1 dark:text-emerald-300 dark:border-emerald-800">
            <Check className="w-3 h-3" /> Aprobar
          </button>
        ))}
        {canManage && (
          <button
            type="button"
            onClick={onNewVersion}
            className={cn(
              "mt-auto text-[11px] font-medium text-left",
              needsChanges ? "text-primary hover:underline" : "text-muted-foreground hover:text-foreground"
            )}
          >
            + Subir nueva versión
          </button>
        )}
      </div>
    </div>
  )
}

// ── Concept detail modal (read-only) ─────────────────────────────────────────

function ConceptDetailModal({
  concept,
  conceptAssets,
  conceptBriefs,
  focusBriefId,
  projectId,
  isAdminOrSubadmin,
  canManageAssets,
  onEdit,
  onClose,
  onNewAsset,
  onNewBrief,
  onQuickScript,
  onAddScriptToBrief,
  onRefresh,
  onUpdateAsset,
  assetLinkStatus,
  allConcepts = [],
  brandLine = null,
  onLineSaved,
  cycleId,
  cycleOptions = [],
  canMoveCycle = false,
}: {
  cycleOptions?: { id: string; label: string }[]
  canMoveCycle?: boolean
  brandLine?: BrandLine | null
  onLineSaved: (l: BrandLine) => void
  allConcepts?: CreativeConcept[]
  concept: CreativeConcept
  conceptAssets: CreativeAsset[]
  conceptBriefs: CreativeBrief[]
  focusBriefId?: string | null
  projectId: string
  cycleId: string | null
  isAdminOrSubadmin: boolean
  canManageAssets: boolean
  onEdit: () => void
  onClose: () => void
  onNewAsset: (opts?: { briefId?: string | null; revisesAssetId?: string }) => void
  onNewBrief: () => void
  onQuickScript: () => void
  onAddScriptToBrief: (brief: CreativeBrief) => void
  onRefresh: () => void
  onUpdateAsset: (assetId: string, patch: Partial<CreativeAsset>) => void
  assetLinkStatus: Record<string, AssetMetaLinkStatus>
}) {
  const [isPending, startTransition] = useTransition()
  const [activeTab, setActiveTab] = useState<"id" | "angle" | "mech">("id")
  const [lightboxAsset, setLightboxAsset] = useState<CreativeAsset | null>(null)
  const [lightboxVideoError, setLightboxVideoError] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [analysisFor, setAnalysisFor] = useState<CreativeAsset | null>(null)
  const [moveQuery, setMoveQuery] = useState("")
  const [editingBriefId, setEditingBriefId] = useState<string | null>(null)
  const [briefTitleDraft, setBriefTitleDraft] = useState("")
  const noAssetIds = new Set(briefsWithoutAssets(conceptBriefs, conceptAssets).map((b) => b.id))
  // Desde el aviso "Sin creativo" del renglón: llevar al editor directo al brief.
  useEffect(() => {
    if (!focusBriefId) return
    const t = setTimeout(() => document.getElementById(`brief-${focusBriefId}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 150)
    return () => clearTimeout(t)
  }, [focusBriefId])
  const angleEntry  = ANGLE_GUIDE.find((a) => a.name === concept.angle_type)
  const liveRollup  = conceptLiveRollup(conceptAssets.map((a) => a.id), assetLinkStatus)
  const archivedButLive = concept.status === "Archived" && liveRollup.anyActive

  function handleDelete() {
    if (!confirm("¿Eliminar este concepto?")) return
    startTransition(async () => {
      await deleteConcept(concept.id, projectId)
      onRefresh()
      onClose()
    })
  }

  const grpLabel = "text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/50 mb-3"
  const fLabel   = "text-[11px] font-medium text-muted-foreground/80 mb-0.5"
  const fValue   = "text-sm leading-snug"
  const fEmpty   = "text-sm text-muted-foreground/30 italic"

  function F({ label, value }: { label: string; value?: string | number | null }) {
    return (
      <div>
        <p className={fLabel}>{label}</p>
        {value ? <p className={fValue}>{value}</p> : <p className={fEmpty}>—</p>}
      </div>
    )
  }

  const pieces = buildPieces(conceptAssets)
  const [cycleError, setCycleError] = useState<string | null>(null)
  const cycleLabel = (id: string | null) => cycleOptions.find((o) => o.id === id)?.label ?? null
  function tagFor(p: AssetPiece): { isNew: boolean; label: string } | null {
    if (!cycleId) return null
    if (isNewInCycle(p, cycleId)) return { isNew: true, label: "" }
    const origin = p.versions[0]
    if (origin.revises_asset_id) return { isNew: false, label: "Versión corregida" }
    const l = cycleLabel(origin.cycle_id)
    return { isNew: false, label: l ? `De ${l}` : "Sin ciclo" }
  }
  function moveCycle(p: AssetPiece, toCycleId: string) {
    setCycleError(null)
    startTransition(async () => {
      const r = await setAssetOriginCycle(p.versions[0].id, projectId, toCycleId).catch(() => ({ error: "No se pudo mover el creativo de ciclo." }))
      if (r.error) setCycleError(r.error)
      else onRefresh()
    })
  }
  const briefGroups = [
    ...conceptBriefs.map((b) => ({
      key: b.id,
      title: b.title || b.brand_brain?.name || "Brief",
      pieces: pieces.filter((p) => p.current.brief_id === b.id),
    })),
    {
      key: "_none",
      title: "Sin brief asignado",
      pieces: pieces.filter((p) => !p.current.brief_id || !conceptBriefs.some((b) => b.id === p.current.brief_id)),
    },
  ].filter((g) => g.pieces.length > 0 || g.key !== "_none")
  const unpublished = pieces.filter((p) => !p.current.client_visible && p.current.client_status !== "approved")
  const unapproved = pieces.filter((p) => p.current.client_status !== "approved")
  const pendingScripts = conceptBriefs.some((b) => scriptReviewEntries(b).some((e) => e.status !== "approved"))

  function approveAssets(ids: string[], approved: boolean) {
    for (const id of ids) onUpdateAsset(id, { client_status: approved ? "approved" : null, client_feedback: null })
    startTransition(async () => { await setAssetInternalApproval(ids, projectId, approved) })
  }
  function approveEverything() {
    if (!confirm("¿Aprobar todas las piezas y guiones de este concepto sin revisión del cliente?")) return
    approveAssets(unapproved.map((p) => p.current.id), true)
    startTransition(async () => {
      await Promise.all(conceptBriefs.map((b) => autoApproveBriefScripts(b.id, projectId)))
      onRefresh()
    })
  }

  function publishAll() {
    for (const p of unpublished) {
      onUpdateAsset(p.current.id, { client_visible: true, client_status: "pending_review", client_feedback: null })
      if (p.current.revises_asset_id) onUpdateAsset(p.current.revises_asset_id, { client_visible: false })
    }
    startTransition(async () => {
      await Promise.all(unpublished.map((p) => toggleClientVisible(p.current.id, projectId, true)))
    })
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-6xl h-[90vh] flex flex-col overflow-hidden">

        {/* ── Header ── */}
        <DialogHeader className="pb-0 flex-shrink-0">
          <div className="space-y-1 min-w-0">
            <DialogTitle className="text-xl leading-tight">
              {concept.name || "Concepto"}
            </DialogTitle>
            <div className="flex items-center gap-2 flex-wrap">
              {CONCEPT_STATUS_LABELS[concept.status] && (
                <Badge className={cn("text-xs border-0", CONCEPT_STATUS_COLORS[concept.status])}>{CONCEPT_STATUS_LABELS[concept.status]}</Badge>
              )}
              {angleEntry && (
                <span className="text-sm text-muted-foreground flex items-center gap-1">
                  <span className="text-base">{angleEntry.emoji}</span>
                  {concept.angle_type}
                </span>
              )}
              {concept.funnel_stage && (
                <Badge className={cn("text-xs border-0", FUNNEL_COLORS[concept.funnel_stage] ?? "bg-gray-100 text-gray-600")}>
                  {concept.funnel_stage}
                </Badge>
              )}
              {concept.awareness_stage && (
                <span className="text-xs text-muted-foreground">
                  Stage {concept.awareness_stage} · {AWARENESS_LABELS[concept.awareness_stage]}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Línea</span>
              <BrandLineChip line={brandLine} canEdit={isAdminOrSubadmin} onSaved={onLineSaved} />
            </div>
          </div>
        </DialogHeader>

        {archivedButLive && (
          <div className="flex-shrink-0 text-xs text-destructive bg-destructive/10 rounded-lg px-3 py-2 flex items-center gap-2 font-medium">
            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
            Este concepto está archivado, pero sigue corriendo en Meta — {fmt$(liveRollup.totalSpend)} gastados este ciclo.
          </div>
        )}

        {/* ── Body: ficha a la izquierda, assets (el centro del modal) a la derecha ── */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-4">
          <div className="min-h-0 overflow-y-auto space-y-4 pr-1">
            {concept.parent && (
              <div className="text-xs text-muted-foreground bg-muted/40 rounded-lg px-3 py-2 flex items-center gap-2">
                <ArrowUpRight className="w-3.5 h-3.5 flex-shrink-0" />
                Evolución de: <span className="font-medium">{concept.parent.angle_type ?? "concepto anterior"}</span>
              </div>
            )}

            {/* Ficha del concepto */}
            <div className="border rounded-xl overflow-hidden">
              <div className="flex border-b bg-muted/30">
                {([
                  { key: "id" as const, label: "Identificación" },
                  { key: "angle" as const, label: "Ángulo" },
                  { key: "mech" as const, label: "Mecanismo" },
                ]).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveTab(tab.key)}
                    className={cn(
                      "flex-1 px-2 py-2 text-[11px] font-semibold uppercase tracking-wide transition-colors relative",
                      activeTab === tab.key ? "text-foreground bg-background" : "text-muted-foreground hover:text-foreground/70"
                    )}
                  >
                    {tab.label}
                    {activeTab === tab.key && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary" />}
                  </button>
                ))}
              </div>
              <div className="px-4 py-4">
                {activeTab === "id" && (
                  <div className="space-y-4">
                    <F label="Principio organizador" value={concept.organizing_principle} />
                    <div>
                      <p className={fLabel}>Persona objetivo</p>
                      {concept.target_persona ? <p className="text-sm leading-snug">{concept.target_persona}</p> : <p className={fEmpty}>—</p>}
                    </div>
                    <F label="Awareness Stage" value={concept.awareness_stage ? `${concept.awareness_stage} — ${AWARENESS_LABELS[concept.awareness_stage]}` : null} />
                  </div>
                )}
                {activeTab === "angle" && (
                  <div className="space-y-3">
                    {angleEntry ? (
                      <>
                        <div className="flex items-center gap-3">
                          <span className="text-3xl leading-none">{angleEntry.emoji}</span>
                          <div>
                            <p className="text-sm font-semibold">{concept.angle_type}</p>
                            <p className="text-xs text-muted-foreground italic leading-snug">{angleEntry.guiding_question}</p>
                          </div>
                        </div>
                        {angleEntry.mechanism && <p className="text-sm text-muted-foreground leading-relaxed">{angleEntry.mechanism}</p>}
                      </>
                    ) : (
                      <p className={fEmpty}>Sin ángulo asignado</p>
                    )}
                  </div>
                )}
                {activeTab === "mech" && (
                  <div className="space-y-0 divide-y divide-border">
                    {[
                      { label: "¿Por qué va a funcionar?", value: concept.why_it_works },
                      { label: "Pain Point específico",    value: concept.pain_point },
                      { label: "Objeción que derrumba",    value: concept.objection },
                      { label: "Transformación prometida", value: concept.transformation },
                    ].map(({ label, value }) => (
                      <div key={label} className="py-3 first:pt-0 last:pb-0">
                        <p className={fLabel}>{label}</p>
                        {value ? <p className="text-sm leading-relaxed">{value}</p> : <p className={fEmpty}>—</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Briefs */}
            {(conceptBriefs.length > 0 || isAdminOrSubadmin) && (
              <div className="border rounded-xl px-4 py-3">
                <div className="flex items-center justify-between mb-2">
                  <p className={grpLabel + " mb-0"}>
                    <FileText className="w-3 h-3 inline mr-1" />
                    Briefs {conceptBriefs.length > 0 && `(${conceptBriefs.length})`}
                  </p>
                  {isAdminOrSubadmin && (
                    <div className="flex items-center gap-3">
                      <button type="button" onClick={onQuickScript} className="flex items-center gap-1 text-xs text-violet-600 hover:text-violet-800 transition-colors">
                        <Sparkles className="w-3 h-3" />
                        Guión
                      </button>
                      <button type="button" onClick={onNewBrief} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors">
                        <Plus className="w-3 h-3" />
                        Brief
                      </button>
                    </div>
                  )}
                </div>
                {conceptBriefs.length > 0 ? (
                  <div className="space-y-1.5">
                    {conceptBriefs.map((b) => (
                      <div key={b.id} id={`brief-${b.id}`} className={cn("text-xs py-2 px-3 rounded-lg bg-muted/30 border group", focusBriefId === b.id && "ring-2 ring-violet-400 bg-violet-50/60 dark:bg-violet-950/30")}>
                        {editingBriefId === b.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              autoFocus
                              value={briefTitleDraft}
                              onChange={(e) => setBriefTitleDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  startTransition(async () => {
                                    await updateBriefTitle(b.id, projectId, briefTitleDraft)
                                    setEditingBriefId(null)
                                    onRefresh()
                                  })
                                }
                                if (e.key === "Escape") setEditingBriefId(null)
                              }}
                              placeholder="Ej. Escasez — Black Friday"
                              className="flex-1 min-w-0 text-xs bg-background border rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-ring"
                            />
                            <button type="button" className="p-1 rounded text-muted-foreground hover:text-foreground" onClick={() => setEditingBriefId(null)}>
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-2">
                            <a href={`/share/brief/${b.share_token}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 min-w-0 flex-1 hover:opacity-80">
                              <FileText className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                              <span className="font-medium truncate">{b.title || b.brand_brain?.name || "Brief"}</span>
                              <span className="text-muted-foreground text-[10px] flex-shrink-0">Abrir ↗</span>
                            </a>
                            {isAdminOrSubadmin && (
                              <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100">
                                <button type="button" title="Agregar guión a este brief" className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted" onClick={() => onAddScriptToBrief(b)}>
                                  <Plus className="w-3 h-3" />
                                </button>
                                <button type="button" title="Renombrar" className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted" onClick={() => { setBriefTitleDraft(b.title ?? ""); setEditingBriefId(b.id) }}>
                                  <Pencil className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  title="Eliminar brief"
                                  className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                                  onClick={() => {
                                    if (!confirm("¿Eliminar este brief?")) return
                                    startTransition(async () => { await deleteBrief(b.id, projectId); onRefresh() })
                                  }}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                        <BriefScriptStatus brief={b} canEdit={isAdminOrSubadmin} projectId={projectId} onRefresh={onRefresh} />
                        <div className="mt-1.5 flex items-center gap-2">
                          {noAssetIds.has(b.id) ? (
                            <>
                              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded border bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950 dark:text-violet-300 dark:border-violet-800">Sin creativo todavía</span>
                              {canManageAssets && (
                                <button type="button" onClick={() => onNewAsset({ briefId: b.id })} className="text-[10px] font-semibold inline-flex items-center gap-0.5 text-violet-700 hover:text-violet-900 dark:text-violet-300">
                                  <Upload className="w-2.5 h-2.5" />Subir creativo de este brief
                                </button>
                              )}
                            </>
                          ) : (() => {
                            const n = pieces.filter((p) => p.current.brief_id === b.id).length
                            return <span className="text-[10px] text-muted-foreground inline-flex items-center gap-0.5"><Check className="w-2.5 h-2.5" />{n} creativo{n !== 1 ? "s" : ""} ligado{n !== 1 ? "s" : ""}</span>
                          })()}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className={fEmpty}>Sin briefs — crea uno para compartir con tu editor</p>
                )}
              </div>
            )}

            {(concept.ref_links || (isAdminOrSubadmin && concept.insight)) && (
              <div className="border rounded-xl px-4 py-3 space-y-3">
                {concept.ref_links && <F label="Referencias / Inspiración" value={concept.ref_links} />}
                {isAdminOrSubadmin && concept.insight && (
                  <div>
                    <div className="flex items-center gap-1 mb-0.5">
                      <Star className="w-3 h-3 text-amber-500" />
                      <p className={fLabel}>Insight estratégico</p>
                    </div>
                    <p className={fValue}>{concept.insight}</p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ── Assets ── */}
          <div className="min-h-0 overflow-y-auto border rounded-xl">
            <div className="sticky top-0 z-10 bg-background border-b px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="text-sm font-semibold">Assets</p>
                <p className="text-[11px] text-muted-foreground">
                  {pieces.length} pieza{pieces.length !== 1 ? "s" : ""}
                  {unpublished.length > 0 && ` · ${unpublished.length} sin publicar`}
                  {liveRollup.anyActive && ` · ${fmt$(liveRollup.totalSpend)} en Meta este ciclo`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {isAdminOrSubadmin && (unapproved.length > 0 || pendingScripts) && (
                  <Button type="button" variant="outline" size="sm" onClick={approveEverything} disabled={isPending}
                    title="Para conceptos sin revisión del cliente: aprueba piezas y guiones aquí mismo">
                    <Check className="w-3.5 h-3.5 mr-1.5" />
                    Aprobar todo
                  </Button>
                )}
                {isAdminOrSubadmin && unpublished.length > 0 && (
                  <Button type="button" variant="outline" size="sm" onClick={publishAll} disabled={isPending}>
                    <Eye className="w-3.5 h-3.5 mr-1.5" />
                    Mostrar todos al cliente
                  </Button>
                )}
                {canManageAssets && (
                  <Button type="button" size="sm" onClick={() => onNewAsset()}>
                    <Plus className="w-3.5 h-3.5 mr-1" />
                    Subir asset
                  </Button>
                )}
              </div>
            </div>

            <div className="p-4 space-y-6">
              {cycleError && <p className="text-xs text-destructive">{cycleError}</p>}
              {briefGroups.length === 0 && <p className={fEmpty}>Crea un brief primero — cada asset sale de uno.</p>}
              {briefGroups.map((g) => (
                <div key={g.key}>
                  <p className="text-xs font-semibold text-foreground mb-2 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-muted-foreground" />
                    {g.key === "_none" ? g.title : `Brief: ${g.title}`}
                    <span className="font-normal text-muted-foreground">· {g.pieces.length} pieza{g.pieces.length !== 1 ? "s" : ""}</span>
                  </p>
                  {g.key === "_none" && (
                    <p className="text-[11px] text-muted-foreground mb-2">Subidos antes de que se guardara el brief. Ábrelos para asignarles uno.</p>
                  )}
                  {g.pieces.length === 0 ? (
                    <p className="text-xs text-muted-foreground/60 italic">Sin assets de este brief todavía.</p>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
                      {g.pieces.map((p) => (
                        <AssetPieceCard
                          key={p.current.id}
                          piece={p}
                          live={assetLinkStatus[p.current.id]}
                          canManage={canManageAssets}
                          onOpen={() => { setLightboxVideoError(false); setLightboxAsset(p.current) }}
                          onNewVersion={() => onNewAsset({ briefId: p.current.brief_id, revisesAssetId: p.current.id })}
                          canApprove={isAdminOrSubadmin}
                          onApprove={(ok) => approveAssets([p.current.id], ok)}
                          cycleTag={tagFor(p)}
                          cycleOptions={cycleOptions}
                          onMoveCycle={canMoveCycle && !p.versions[0].revises_asset_id ? (id) => moveCycle(p, id) : undefined}
                          onRetryImport={() => {
                            onUpdateAsset(p.current.id, { import_status: "pending", import_error: null })
                            retryDriveImport(projectId, p.current.id).catch((e) => {
                              onUpdateAsset(p.current.id, { import_status: "error", import_error: e instanceof Error ? e.message : String(e) })
                            })
                          }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── Visor del asset — pantalla dividida: info y copies a la izquierda, media a la derecha ── */}
        {analysisFor && (() => {
          const ai = (analysisFor as CreativeAsset & { ai_analysis?: any; transcript?: string | null }).ai_analysis
          const isImage = analysisFor.file_type === "image"
          return (
            <ConceptAnalysisModal open mode="asset" onClose={() => setAnalysisFor(null)}
              ad={{ adArchiveId: analysisFor.id, pageId: null, pageName: concept.name ?? "Creativo", body: null, title: null, caption: null, cta: null, linkUrl: null,
                videoUrl: isImage ? null : assetFileUrl(analysisFor), imageUrl: isImage ? assetFileUrl(analysisFor) : null, isActive: false, startDate: null }}
              initial={toAnalysis({ breakdown: ai.breakdown, summary: ai.summary ?? "", new_concept: ai.new_concept, video: ai.video ?? null, transcript: (analysisFor as any).transcript ?? null, visionError: null })} />
          )
        })()}
        {lightboxAsset && (() => {
          const a = lightboxAsset
          const piece = pieces.find((p) => p.versions.some((v) => v.id === a.id))
          const versionIdx = piece ? piece.versions.findIndex((v) => v.id === a.id) : 0
          const fileUrl = assetFileUrl(a)
          const status = assetStatus(a)
          return (
            <Dialog open onOpenChange={() => setLightboxAsset(null)}>
              <DialogContent className="max-w-6xl h-[88vh] p-0 overflow-hidden">
                <div className="h-full grid grid-cols-1 md:grid-cols-[400px_1fr] min-h-0">
                  <div className="min-h-0 overflow-y-auto border-r bg-background">
                    <div className="px-5 pt-5 pb-4 border-b space-y-1">
                      <DialogTitle className="text-base">{a.format || (a.file_type === "video" ? "Video" : "Imagen")}{a.platform ? ` · ${a.platform}` : ""}</DialogTitle>
                      {piece && piece.versions.length > 1 && (
                        <p className="text-xs text-muted-foreground">Versión {versionIdx + 1} de {piece.versions.length}{versionIdx === piece.versions.length - 1 ? " (vigente)" : ""}</p>
                      )}
                    </div>

                    <div className="px-5 py-4 border-b space-y-3">
                      {isAdminOrSubadmin ? (
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={a.client_visible}
                            disabled={isPending}
                            onClick={() => {
                              const nextVisible = !a.client_visible
                              const patch = { client_visible: nextVisible, client_status: nextVisible ? "pending_review" as const : null, client_feedback: null }
                              setLightboxAsset((prev) => prev ? { ...prev, ...patch } : prev)
                              onUpdateAsset(a.id, patch)
                              if (nextVisible && a.revises_asset_id) onUpdateAsset(a.revises_asset_id, { client_visible: false })
                              startTransition(async () => { await toggleClientVisible(a.id, projectId, nextVisible) })
                            }}
                            className={cn(
                              "relative mt-0.5 h-5 w-9 flex-shrink-0 rounded-full transition-colors disabled:opacity-50",
                              a.client_visible ? "bg-primary" : "bg-muted-foreground/30"
                            )}
                          >
                            <span className={cn("absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform", a.client_visible && "translate-x-4")} />
                          </button>
                          <div>
                            <p className="text-sm font-medium">Visible para el cliente: {a.client_visible ? "Sí" : "No"}</p>
                            <p className="text-xs text-muted-foreground">
                              {a.client_visible
                                ? "El cliente lo ve en su panel y puede aprobarlo o pedir cambios."
                                : "Solo el equipo lo ve. Actívalo cuando esté listo para que el cliente lo revise."}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm">Visible para el cliente: {a.client_visible ? "Sí" : "No"}</p>
                      )}

                      <div>
                        <p className="text-xs font-medium">Estado: {status.label}</p>
                        <p className="text-xs text-muted-foreground">{status.detail}</p>
                      </div>
                      {a.client_status === "changes_requested" && a.client_feedback && (
                        <blockquote className="text-xs bg-muted/40 border-l-2 border-foreground/30 rounded-r px-3 py-2">
                          <span className="block text-[10px] font-semibold text-muted-foreground mb-0.5">Lo que pidió el cliente</span>
                          {a.client_feedback}
                        </blockquote>
                      )}

                      {canManageAssets && conceptBriefs.length > 0 && (
                        <label className="block text-xs">
                          <span className="text-muted-foreground">Brief del que sale</span>
                          <select
                            value={a.brief_id ?? ""}
                            onChange={(e) => {
                              const briefId = e.target.value || null
                              setLightboxAsset((prev) => prev ? { ...prev, brief_id: briefId } : prev)
                              onUpdateAsset(a.id, { brief_id: briefId })
                              startTransition(async () => { await setAssetBrief(a.id, projectId, briefId) })
                            }}
                            className="mt-0.5 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
                          >
                            <option value="">Sin brief asignado</option>
                            {conceptBriefs.map((b) => <option key={b.id} value={b.id}>{b.title || b.brand_brain?.name || "Brief"}</option>)}
                          </select>
                        </label>
                      )}
                    </div>

                    {(a as CreativeAsset & { ai_analysis?: { breakdown?: unknown } | null }).ai_analysis?.breakdown ? (
                      <div className="px-5 py-3 border-b flex items-center gap-2">
                        <ScanSearch className="w-4 h-4 text-primary" />
                        <span className="text-sm flex-1">Análisis del creativo</span>
                        <Button type="button" size="sm" variant="outline" onClick={() => setAnalysisFor(a)}>Ver análisis</Button>
                      </div>
                    ) : null}
                    {piece && piece.versions.length > 1 && (
                      <div className="px-5 py-4 border-b">
                        <p className="text-xs font-semibold mb-2">Versiones</p>
                        <div className="space-y-1">
                          {[...piece.versions].reverse().map((v) => {
                            const n = piece.versions.indexOf(v) + 1
                            return (
                              <button
                                key={v.id}
                                type="button"
                                onClick={() => { setLightboxVideoError(false); setLightboxAsset(v) }}
                                className={cn("w-full text-left text-xs px-2.5 py-1.5 rounded-md hover:bg-muted", v.id === a.id && "bg-muted font-medium")}
                              >
                                v{n}{n === piece.versions.length ? " · vigente" : ""} — {assetStatus(v).label}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}

                    <AssetCopyBank key={a.id} assetId={a.id} projectId={projectId} hasConcept={!!a.concept_id} canManage={canManageAssets} embedded />

                    {canManageAssets && moveOpen && (
                      <div className="mx-5 mt-3 rounded-lg border bg-background shadow-sm">
                        <div className="px-3 pt-3 pb-2">
                          <p className="text-xs font-semibold">Mover a otro concepto</p>
                          <p className="text-[11px] text-muted-foreground">Se mueven todas sus versiones{a.brief_id ? "; quedará sin brief" : ""}. El archivo no se vuelve a subir.</p>
                          <input autoFocus value={moveQuery} onChange={(e) => setMoveQuery(e.target.value)} placeholder="Buscar concepto…"
                            className="mt-2 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm" />
                        </div>
                        <div className="max-h-48 overflow-y-auto border-t">
                          {allConcepts.filter((c) => c.id !== concept.id && (c.name ?? c.angle_type ?? "").toLowerCase().includes(moveQuery.toLowerCase())).map((c) => (
                            <button key={c.id} type="button" disabled={isPending}
                              onClick={() => {
                                const ids = piece ? piece.versions.map((v) => v.id) : [a.id]
                                startTransition(async () => {
                                  await moveAssetsToConcept(ids, projectId, c.id)
                                  for (const id of ids) onUpdateAsset(id, { concept_id: c.id })
                                  setMoveOpen(false); setLightboxAsset(null); onRefresh()
                                })
                              }}
                              className="w-full text-left px-3 py-2 text-sm hover:bg-muted disabled:opacity-50">
                              {c.name ?? c.angle_type ?? "Concepto"}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {canManageAssets && (
                      <div className="px-5 py-4 border-t flex items-center gap-2 mt-3">
                        <Button type="button" size="sm" variant="outline" onClick={() => { setLightboxAsset(null); onNewAsset({ briefId: a.brief_id, revisesAssetId: piece?.current.id ?? a.id }) }}>
                          <Plus className="w-3.5 h-3.5 mr-1" />
                          Subir nueva versión
                        </Button>
                        <span className="flex-1" />
                        {allConcepts.length > 1 && (
                          <Button type="button" size="sm" variant="ghost" disabled={isPending} onClick={() => { setMoveOpen((v) => !v); setMoveQuery("") }} title="Mover a otro concepto">
                            {isPending && moveOpen ? <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" /> : <ArrowRightLeft className="w-3.5 h-3.5 mr-1" />}
                            Mover
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isPending}
                          className="text-destructive hover:text-destructive hover:bg-destructive/10"
                          onClick={() => {
                            if (!confirm("¿Eliminar este asset?")) return
                            startTransition(async () => { await deleteAsset(a.id, projectId); onRefresh(); setLightboxAsset(null) })
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5 mr-1" />
                          Eliminar
                        </Button>
                      </div>
                    )}
                  </div>

                  <div className="bg-black flex items-center justify-center min-h-[300px] overflow-hidden">
                    {a.file_type === "video" && fileUrl ? (
                      lightboxVideoError ? (
                        <p className="text-white/70 text-sm py-16 px-6 text-center">Este video ya no se puede reproducir — probablemente venció el enlace original.</p>
                      ) : (
                        <video key={a.id} controls autoPlay className="max-w-full max-h-full" onError={() => setLightboxVideoError(true)}>
                          <source src={fileUrl} />
                        </video>
                      )
                    ) : (a.carousel_urls?.length ?? 0) > 1 ? (
                      // Carrusel: todos los slides, desplazables.
                      <div className="w-full h-full flex gap-2 overflow-x-auto p-3 items-center">
                        {a.carousel_urls!.map((u, i) => (
                          <a key={i} href={u} target="_blank" rel="noopener noreferrer" className="relative shrink-0 h-full max-h-[70vh]">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={u} alt="" className="h-full max-h-[70vh] w-auto object-contain rounded" />
                            <span className="absolute top-1.5 left-1.5 text-[10px] font-bold bg-black/60 text-white px-1.5 py-0.5 rounded">{i + 1}/{a.carousel_urls!.length}</span>
                          </a>
                        ))}
                      </div>
                    ) : fileUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={fileUrl} alt="" className="max-w-full max-h-full object-contain" />
                    ) : (
                      <div className="text-white/40 text-sm py-20">Sin archivo</div>
                    )}
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          )
        })()}

        {/* ── Footer ── */}
        <DialogFooter className="flex-shrink-0 flex items-center justify-between pt-2 gap-2">
          <div className="flex gap-2">
            {isAdminOrSubadmin && (
              <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={handleDelete} disabled={isPending}>
                <Trash2 className="w-3.5 h-3.5" />
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>Cerrar</Button>
            {isAdminOrSubadmin && (
              <Button size="sm" onClick={onEdit} disabled={isPending}>
                <Pencil className="w-3.5 h-3.5 mr-1" />
                Editar
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Draft preview modal ──────────────────────────────────────────────────────

function DraftPreviewModal({
  draft,
  onConfirm,
  onDiscard,
  isPending,
}: {
  draft: AIDraftConcept
  onConfirm: () => void
  onDiscard: () => void
  isPending: boolean
}) {
  const angleEntry = ANGLE_GUIDE.find((a) => a.name === draft.angle_type)
  const sectionLabel = "text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60 mb-2"
  const fieldLabel   = "text-[11px] font-medium text-muted-foreground"
  const fieldValue   = "text-sm mt-0.5 leading-snug"
  const fieldEmpty   = "text-sm mt-0.5 text-muted-foreground/40 italic"

  function Field({ label, value }: { label: string; value: string | number | null | undefined }) {
    return (
      <div>
        <p className={fieldLabel}>{label}</p>
        {value ? <p className={fieldValue}>{value}</p> : <p className={fieldEmpty}>—</p>}
      </div>
    )
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onDiscard() }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-purple-500" />
            {draft.name || "Borrador IA"}
            <Badge className="text-xs bg-purple-100 text-purple-700 border-0 ml-1">AI Draft</Badge>
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-5">
            <div>
              <p className={sectionLabel}>Identificación</p>
              <div className="space-y-3">
                <Field label="Principio organizador" value={draft.organizing_principle} />
                <Field label="Persona objetivo" value={draft.target_persona} />
              </div>
            </div>
            <div>
              <p className={sectionLabel}>Teoría del Ángulo</p>
              <div className="space-y-3">
                <div>
                  <p className={fieldLabel}>Ángulo</p>
                  <p className={fieldValue}>
                    {angleEntry ? `${angleEntry.emoji} ${draft.angle_type}` : draft.angle_type || "—"}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <p className={fieldLabel}>Awareness Stage</p>
                    <p className={draft.awareness_stage ? fieldValue : fieldEmpty}>
                      {draft.awareness_stage
                        ? `${draft.awareness_stage} — ${AWARENESS_LABELS[draft.awareness_stage] ?? ""}`
                        : "—"}
                    </p>
                  </div>
                  <div>
                    <p className={fieldLabel}>Funnel Stage</p>
                    {draft.funnel_stage
                      ? <Badge className={cn("text-xs border-0 mt-0.5", FUNNEL_COLORS[draft.funnel_stage] ?? "bg-gray-100 text-gray-600")}>{draft.funnel_stage}</Badge>
                      : <p className={fieldEmpty}>—</p>
                    }
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-5">
            <div>
              <p className={sectionLabel}>Mecanismo</p>
              <div className="space-y-4">
                <Field label="¿Por qué va a funcionar este ángulo?" value={draft.why_it_works} />
                <Field label="Pain Point específico" value={draft.pain_point} />
                <Field label="Objeción que derrumba" value={draft.objection} />
                <Field label="Transformación prometida" value={draft.transformation} />
              </div>
            </div>
          </div>
        </div>

        <DialogFooter className="flex items-center justify-between pt-4 mt-2 border-t gap-2">
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={onDiscard} disabled={isPending}>
            <X className="w-3.5 h-3.5 mr-1" />
            Descartar
          </Button>
          <Button size="sm" className="bg-purple-600 hover:bg-purple-700" onClick={onConfirm} disabled={isPending}>
            {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : <Check className="w-3.5 h-3.5 mr-1" />}
            Confirmar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── AI draft rows ────────────────────────────────────────────────────────────

function AIDraftRows({
  drafts,
  onPreview,
  onConfirm,
  onDiscard,
  onDiscardAll,
  onConfirmAll,
  isConfirming,
}: {
  drafts: AIDraftConcept[]
  onPreview: (idx: number) => void
  onConfirm: (idx: number) => void
  onDiscard: (idx: number) => void
  onDiscardAll: () => void
  onConfirmAll: () => void
  isConfirming: boolean
}) {
  if (!drafts.length) return null
  return (
    <>
      <tr>
        <td colSpan={6} className="px-4 py-2 bg-purple-50 border-t border-purple-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-purple-700 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              {drafts.length} borrador{drafts.length !== 1 ? "es" : ""} generados por IA — revisa y confirma los que quieras guardar
            </span>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" className="text-xs h-7 text-destructive" onClick={onDiscardAll} disabled={isConfirming}>
                Descartar todos
              </Button>
              <Button size="sm" className="text-xs h-7 bg-purple-600 hover:bg-purple-700" onClick={onConfirmAll} disabled={isConfirming}>
                {isConfirming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5 mr-1" />}
                Confirmar todos
              </Button>
            </div>
          </div>
        </td>
      </tr>
      {drafts.map((draft, idx) => {
        const angleEntry = ANGLE_GUIDE.find((a) => a.name === draft.angle_type)
        return (
          <tr
            key={idx}
            className="border-t bg-purple-50/40 hover:bg-purple-50/70 transition-colors cursor-pointer"
            onClick={() => onPreview(idx)}
          >
            <td className="px-3 py-3">
              <Badge className="text-xs bg-purple-100 text-purple-700 border-0">AI</Badge>
            </td>
            <td className="px-3 py-3">
              <div className="text-sm font-medium">{draft.name || "—"}</div>
            </td>
            <td className="px-3 py-3">
              <div className="text-xs line-clamp-2">{draft.target_persona}</div>
            </td>
            <td className="px-3 py-3">
              <span className="text-xs">{angleEntry ? `${angleEntry.emoji} ${draft.angle_type}` : draft.angle_type || "—"}</span>
            </td>
            <td className="px-3 py-3">
              {draft.funnel_stage ? (
                <Badge className={cn("text-xs border-0 h-5 px-1.5", FUNNEL_COLORS[draft.funnel_stage] ?? "bg-gray-100 text-gray-600")}>
                  {draft.funnel_stage}
                </Badge>
              ) : <span className="text-xs text-muted-foreground">—</span>}
            </td>
            <td className="px-3 py-3">
              <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive hover:text-destructive" onClick={() => onDiscard(idx)} disabled={isConfirming} title="Descartar">
                  <X className="w-3.5 h-3.5" />
                </Button>
                <Button variant="ghost" size="icon" className="h-7 w-7 text-emerald-600 hover:text-emerald-700" onClick={() => onConfirm(idx)} disabled={isConfirming} title="Confirmar">
                  <Check className="w-3.5 h-3.5" />
                </Button>
              </div>
            </td>
          </tr>
        )
      })}
    </>
  )
}

// ── Mecanismo cell — 4 sub-fields stacked ────────────────────────────────────

function MecanismoCell({
  why_it_works,
  pain_point,
  objection,
  transformation,
}: {
  why_it_works?: string | null
  pain_point?: string | null
  objection?: string | null
  transformation?: string | null
}) {
  const hasAny = why_it_works || pain_point || objection || transformation
  if (!hasAny) return <span className="text-xs text-muted-foreground">—</span>

  return (
    <div className="space-y-1 min-w-[200px]">
      {why_it_works && (
        <p className="text-xs leading-snug line-clamp-1" title={why_it_works}>
          <span className="text-muted-foreground/50 font-medium select-none">¿Por qué? </span>
          {why_it_works}
        </p>
      )}
      {pain_point && (
        <p className="text-xs leading-snug line-clamp-1" title={pain_point}>
          <span className="text-muted-foreground/50 font-medium select-none">Pain: </span>
          {pain_point}
        </p>
      )}
      {objection && (
        <p className="text-xs leading-snug line-clamp-1" title={objection}>
          <span className="text-muted-foreground/50 font-medium select-none">Objeción: </span>
          {objection}
        </p>
      )}
      {transformation && (
        <p className="text-xs leading-snug line-clamp-1" title={transformation}>
          <span className="text-muted-foreground/50 font-medium select-none">Transf.: </span>
          {transformation}
        </p>
      )}
    </div>
  )
}

// ── Main table ───────────────────────────────────────────────────────────────

export function ConceptsTable({ concepts: allConcepts, assets: allAssets, briefs = [], projectId, cycleId, isAdminOrSubadmin, canManageAssets = isAdminOrSubadmin, onRefresh, onUpdateAsset, assetLinkStatus, brandBrains = [], brandLines: brandLinesProp = [], projectBrandBrainId, portalShowReferences = false, canConfigurePortal = false, cycleOptions = [], newCreativesGoal = null, isProjectAdmin = false }: ConceptsTableProps) {
  // Creativos nuevos del ciclo (regla en lib/utils/new-creatives.ts) y filtro «Solo nuevos».
  const [onlyNew, setOnlyNew] = useState(false)
  const newPieces = useMemo(() => buildPieces(allAssets).filter((p) => isNewInCycle(p, cycleId)), [allAssets, cycleId])
  const newAssetIds = useMemo(() => new Set(newPieces.flatMap((p) => p.versions.map((v) => v.id))), [newPieces])
  const assets = useMemo(() => (onlyNew ? allAssets.filter((a) => newAssetIds.has(a.id)) : allAssets), [onlyNew, allAssets, newAssetIds])
  const concepts = useMemo(() => (onlyNew ? allConcepts.filter((c) => assets.some((a) => a.concept_id === c.id)) : allConcepts), [onlyNew, allConcepts, assets])
  // Líneas editadas desde aquí (tooltip/ficha): se ven al instante; router.refresh() trae las del servidor.
  const router = useRouter()
  const [editedLines, setEditedLines] = useState<Record<string, BrandLine>>({})
  const brandLines = brandLinesProp.map((l) => editedLines[l.id] ?? l)
  const onLineSaved = (l: BrandLine) => { setEditedLines((m) => ({ ...m, [l.id]: l })); router.refresh() }
  const [detailConcept, setDetailConcept]   = useState<CreativeConcept | null>(null)
  const [focusBriefId, setFocusBriefId]     = useState<string | null>(null)
  const [editConcept,   setEditConcept]     = useState<CreativeConcept | null>(null)
  const [createForLineId, setCreateForLineId] = useState<string | null | undefined>(undefined)
  // undefined = cerrado; null = línea General
  const [videosForLineId, setVideosForLineId] = useState<string | null | undefined>(undefined)
  const [aiDrafts,      setAiDrafts]        = useState<AIDraftConcept[]>([])
  const [aiDraftsLineId, setAiDraftsLineId] = useState<string | null>(null)
  const [previewIdx,    setPreviewIdx]      = useState<number | null>(null)
  // Para qué concepto se sube el asset, y opcionalmente de qué brief sale y
  // de qué pieza es nueva versión ("Subir nueva versión").
  const [newAssetFor, setNewAssetFor] = useState<{ conceptId: string; briefId?: string | null; revisesAssetId?: string } | null>(null)
  const [briefForConcept, setBriefForConcept] = useState<CreativeConcept | null>(null)
  const [quickScriptForConcept, setQuickScriptForConcept] = useState<CreativeConcept | null>(null)
  const [addScriptToBrief, setAddScriptToBrief] = useState<CreativeBrief | null>(null)
  const [copied,        setCopied]          = useState(false)
  const [showBrainPicker, setShowBrainPicker] = useState(false)
  const [generateForLineId, setGenerateForLineId] = useState<string | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [isDeleting, startDelete] = useTransition()
  const [isGenerating, startGenerate] = useTransition()
  const [isConfirming, startConfirm]  = useTransition()

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectAll(ids: string[]) {
    setSelectedIds((prev) => {
      const allSelected = ids.every((id) => prev.has(id))
      const next = new Set(prev)
      if (allSelected) ids.forEach((id) => next.delete(id))
      else ids.forEach((id) => next.add(id))
      return next
    })
  }

  function handleBulkDelete() {
    if (selectedIds.size === 0) return
    if (!confirm(`¿Eliminar ${selectedIds.size} concepto${selectedIds.size !== 1 ? "s" : ""}?`)) return
    startDelete(async () => {
      await bulkDeleteConcepts(Array.from(selectedIds), projectId)
      setSelectedIds(new Set())
      onRefresh()
    })
  }

  function handleShareProject() {
    const url = `${window.location.origin}/share/concepts/${projectId}`
    navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 2500)
  }

  function toggleGroup(groupId: string) {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }

  function openBrainPicker(lineId?: string) {
    setGenerateForLineId(lineId ?? null)
    setShowBrainPicker(true)
  }

  function handleGenerate(brainId?: string, lineId?: string) {
    if (!cycleId) return
    const resolvedLineId = lineId ?? generateForLineId
    setShowBrainPicker(false)
    setGenerateForLineId(null)
    startGenerate(async () => {
      const drafts = await generateCreativeConcepts(projectId, cycleId, brainId, resolvedLineId ?? undefined)
      setAiDrafts(drafts)
      setAiDraftsLineId(resolvedLineId)
    })
  }

  function discardDraft(idx: number) {
    setAiDrafts((prev) => prev.filter((_, i) => i !== idx))
    if (previewIdx === idx) setPreviewIdx(null)
  }

  function confirmSingle(idx: number) {
    const draft = aiDrafts[idx]
    if (!draft || !cycleId) return
    setPreviewIdx(null)
    startConfirm(async () => {
      await confirmAIDrafts(projectId, cycleId, [draft], aiDraftsLineId ?? undefined)
      setAiDrafts((prev) => prev.filter((_, i) => i !== idx))
      onRefresh()
    })
  }

  function confirmAll() {
    if (!cycleId || !aiDrafts.length) return
    setPreviewIdx(null)
    startConfirm(async () => {
      await confirmAIDrafts(projectId, cycleId, aiDrafts, aiDraftsLineId ?? undefined)
      setAiDrafts([])
      setAiDraftsLineId(null)
      onRefresh()
    })
  }

  function openDetailAsNewAsset(opts?: { briefId?: string | null; revisesAssetId?: string }) {
    if (!detailConcept) return
    const id = detailConcept.id
    setDetailConcept(null)
    setNewAssetFor({ conceptId: id, ...opts })
  }

  function openEditFromDetail() {
    if (!detailConcept) return
    const c = detailConcept
    setDetailConcept(null)
    setEditConcept(c)
  }

  // ── Group concepts by brand line ──
  // Show ALL brand lines (even empty ones), plus a "General" group for ungrouped concepts
  const allLines = [...brandLines].sort((a, b) => a.position - b.position)
  const ungrouped = concepts.filter((c) => !c.brand_line_id)

  type LineGroup = { line: BrandLine | null; concepts: CreativeConcept[]; groupId: string }
  const groups: LineGroup[] = [
    ...allLines.map((l) => ({
      line: l,
      concepts: concepts.filter((c) => c.brand_line_id === l.id),
      groupId: l.id,
    })),
    { line: null, concepts: ungrouped, groupId: "__general__" },
  ]

  // Empty groups start collapsed
  const [initializedCollapsed, setInitializedCollapsed] = useState(false)
  if (!initializedCollapsed && allLines.length > 0) {
    const emptyIds = groups.filter((g) => g.concepts.length === 0 && g.line).map((g) => g.groupId)
    if (emptyIds.length > 0) {
      setCollapsedGroups(new Set(emptyIds))
    }
    setInitializedCollapsed(true)
  }

  const groupTh = "px-3 py-1.5 text-center text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/70 border-b border-border bg-muted/30"
  const subTh   = "px-3 py-2 text-left text-xs font-medium text-muted-foreground bg-muted/50"

  function renderTableHeader(groupConceptIds?: string[]) {
    return (
      <thead>
        <tr className="border-b">
          {isAdminOrSubadmin && (
            <th className={cn(subTh, "w-10 align-middle text-center")}>
              {groupConceptIds && groupConceptIds.length > 0 && (
                <input
                  type="checkbox"
                  className="rounded border-muted-foreground/30 cursor-pointer"
                  checked={groupConceptIds.length > 0 && groupConceptIds.every((id) => selectedIds.has(id))}
                  onChange={() => toggleSelectAll(groupConceptIds)}
                />
              )}
            </th>
          )}
          <th className={cn(subTh, "w-44")}>Concepto</th>
          <th className={cn(subTh, "w-52")}>Persona</th>
          <th className={cn(subTh, "w-36")}>Ángulo</th>
          <th className={cn(subTh, "w-16")}>Funnel</th>
          <th className={cn(subTh, "w-16 text-right")}></th>
        </tr>
      </thead>
    )
  }

  function renderConceptRows(groupConcepts: CreativeConcept[]) {
    const evergreen = groupConcepts.filter((c) => c.status === "Evergreen")
    const cycleOnly = groupConcepts.filter((c) => c.status !== "Evergreen")
    return (
      <>
        {evergreen.length > 0 && (
          <tr>
            <td colSpan={6} className="px-4 py-1.5 bg-amber-50/60 border-t">
              <span className="text-xs font-semibold text-amber-700 flex items-center gap-1">
                <Star className="w-3 h-3" />
                Evergreen
              </span>
            </td>
          </tr>
        )}
        {evergreen.map((c) => (
          <ConceptRow
            key={c.id}
            concept={c}
            conceptAssets={assets.filter((a) => a.concept_id === c.id)}
            conceptBriefs={briefs.filter((b) => b.concept_id === c.id)}
            assetLinkStatus={assetLinkStatus}
            isAdminOrSubadmin={isAdminOrSubadmin}
            canManageAssets={canManageAssets}
            selected={selectedIds.has(c.id)}
            onToggleSelect={() => toggleSelect(c.id)}
            onClick={() => { setFocusBriefId(null); setDetailConcept(c) }}
            onOpenBrief={(id) => { setFocusBriefId(id); setDetailConcept(c) }}
            onNewBrief={() => setBriefForConcept(c)}
            onNewAsset={() => setNewAssetFor({ conceptId: c.id })}
          />
        ))}
        {cycleOnly.map((c) => (
          <ConceptRow
            key={c.id}
            concept={c}
            conceptAssets={assets.filter((a) => a.concept_id === c.id)}
            conceptBriefs={briefs.filter((b) => b.concept_id === c.id)}
            assetLinkStatus={assetLinkStatus}
            isAdminOrSubadmin={isAdminOrSubadmin}
            canManageAssets={canManageAssets}
            selected={selectedIds.has(c.id)}
            onToggleSelect={() => toggleSelect(c.id)}
            onClick={() => { setFocusBriefId(null); setDetailConcept(c) }}
            onOpenBrief={(id) => { setFocusBriefId(id); setDetailConcept(c) }}
            onNewBrief={() => setBriefForConcept(c)}
            onNewAsset={() => setNewAssetFor({ conceptId: c.id })}
          />
        ))}
      </>
    )
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-xs text-muted-foreground">
          {concepts.filter((c) => c.status !== "Evergreen").length} concepto{concepts.filter((c) => c.status !== "Evergreen").length !== 1 ? "s" : ""} en este ciclo
          {concepts.filter((c) => c.status === "Evergreen").length > 0 && ` · ${concepts.filter((c) => c.status === "Evergreen").length} evergreen`}
        </p>
        <div className="flex flex-wrap items-start gap-2">
          <Button
            variant="outline"
            size="sm"
            className={cn("text-xs", copied && "text-emerald-600 border-emerald-300")}
            onClick={handleShareProject}
            title="Copia el link del panel donde el cliente ve y aprueba conceptos y creativos"
          >
            <Share2 className="w-3.5 h-3.5 mr-1" />
            {copied ? "¡Link copiado!" : "Panel del cliente"}
          </Button>
          {canConfigurePortal && <PortalReferencesToggle projectId={projectId} initial={portalShowReferences} />}
          {cycleId && (
            <NewCreativesCounter
              projectId={projectId}
              count={newPieces.length}
              goal={newCreativesGoal}
              canEditGoal={isProjectAdmin}
              onlyNew={onlyNew}
              onToggleOnlyNew={() => setOnlyNew((v) => !v)}
            />
          )}
          {isAdminOrSubadmin && cycleId && (
            <Button size="sm" className="text-xs" onClick={() => setCreateForLineId(null)}>
              <Plus className="w-3.5 h-3.5 mr-1" />Nuevo concepto
            </Button>
          )}
          {canManageAssets && cycleId && (
            <Button variant="outline" size="sm" className="text-xs" onClick={() => setVideosForLineId(null)}
              title="Videos o imágenes que no salieron de un brief: la IA los analiza y propone a qué concepto pertenecen o uno nuevo">
              <Film className="w-3.5 h-3.5 mr-1" />Crear desde asset existente
            </Button>
          )}
        </div>
      </div>

      {/* Brand Brain picker dialog */}
      <Dialog open={showBrainPicker} onOpenChange={setShowBrainPicker}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-purple-500" />
              Generar conceptos con IA
            </DialogTitle>
          </DialogHeader>
          <div className="py-2 space-y-3">
            <p className="text-xs text-muted-foreground">
              Selecciona un Brand Brain para que la IA genere conceptos basados en la identidad de la marca.
            </p>
            {brandBrains.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4 text-center border rounded-lg">
                No hay Brand Brains. Crea uno en Ad Lab.
              </p>
            ) : (
              <div className="grid gap-2">
                {brandBrains.map((b: any) => (
                  <button
                    key={b.id}
                    onClick={() => handleGenerate(b.id)}
                    className="flex items-center gap-3 p-4 rounded-xl border text-left hover:border-primary/40 hover:bg-primary/5 transition-all"
                  >
                    <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
                      <Sparkles className="w-4 h-4 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{b.name}</p>
                      {b.industry && (
                        <p className="text-xs text-muted-foreground truncate">{b.industry}</p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={() => handleGenerate()}>
              Generar sin Brand Brain
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Creativos sin concepto: si no, no se ven en ningún lado */}
      {canManageAssets && (
        <UnassignedAssets assets={allAssets.filter((a) => !a.concept_id)} concepts={allConcepts} projectId={projectId} onDone={onRefresh} />
      )}

      {/* Grouped concept tables */}
      {groups.map(({ line, concepts: groupConcepts, groupId }) => {
        const isCollapsed = collapsedGroups.has(groupId)
        const showDraftsHere = (aiDraftsLineId ?? null) === (line?.id ?? null)
        const count = groupConcepts.length
        const groupConceptIds = new Set(groupConcepts.map((c) => c.id))
        const unpublishedInGroup = buildPieces(assets.filter((a) => a.concept_id && groupConceptIds.has(a.concept_id)))
          .filter((p) => !p.current.client_visible && p.current.client_status !== "approved").length

        return (
          <div key={groupId} className="border rounded-lg overflow-hidden bg-card">
            {/* Group header */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => toggleGroup(groupId)}
              onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleGroup(groupId) } }}
              className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/30 transition-colors cursor-pointer"
            >
              <div
                className="w-3 h-3 rounded-full flex-shrink-0"
                style={{ backgroundColor: line?.color ?? "#9ca3af" }}
              />
              <span className="text-sm font-semibold flex-1">
                {line?.name ?? "General"}
                {line && <span className="ml-1.5 align-middle"><BrandLineInfoIcon line={line} canEdit={isAdminOrSubadmin} onSaved={onLineSaved} /></span>}
              </span>
              {unpublishedInGroup > 0 && (
                <AttentionPill tone="warn" title="Assets que el cliente todavía no puede ver ni revisar">
                  {unpublishedInGroup} asset{unpublishedInGroup !== 1 ? "s" : ""} sin publicar
                </AttentionPill>
              )}
              <span className={cn("text-xs mr-2", count === 0 ? "text-muted-foreground/40 italic" : "text-muted-foreground")}>
                {count === 0 ? "Sin conceptos" : `${count} concepto${count !== 1 ? "s" : ""}`}
              </span>
              <ChevronDown className={cn(
                "w-4 h-4 text-muted-foreground transition-transform",
                isCollapsed && "-rotate-90"
              )} />
            </div>

            {/* Group content */}
            {!isCollapsed && (
              <div className="border-t overflow-x-auto">
                <table className="w-full text-sm min-w-[700px]">
                  {renderTableHeader(groupConcepts.map((c) => c.id))}
                  <tbody>
                    {showDraftsHere && (
                      <AIDraftRows
                        drafts={aiDrafts}
                        onPreview={setPreviewIdx}
                        onConfirm={confirmSingle}
                        onDiscard={discardDraft}
                        onDiscardAll={() => setAiDrafts([])}
                        onConfirmAll={confirmAll}
                        isConfirming={isConfirming}
                      />
                    )}
                    {renderConceptRows(groupConcepts)}
                    {groupConcepts.length === 0 && !(showDraftsHere && aiDrafts.length > 0) && (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center">
                          <div className="flex flex-col items-center gap-2">
                            <p className="text-sm text-muted-foreground">
                              {line ? `Sin conceptos para ${line.name}` : "Sin conceptos"}
                            </p>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )
      })}

      {/* Draft preview modal */}
      {previewIdx !== null && aiDrafts[previewIdx] && (
        <DraftPreviewModal
          draft={aiDrafts[previewIdx]}
          onConfirm={() => confirmSingle(previewIdx)}
          onDiscard={() => { discardDraft(previewIdx); setPreviewIdx(null) }}
          isPending={isConfirming}
        />
      )}

      {/* Concept detail modal (read-only) */}
      {detailConcept && (
        <ConceptDetailModal
          concept={detailConcept}
          conceptAssets={assets.filter((a) => a.concept_id === detailConcept.id)}
          conceptBriefs={briefs.filter((b) => b.concept_id === detailConcept.id)}
          focusBriefId={focusBriefId}
          projectId={projectId}
          cycleId={cycleId}
          isAdminOrSubadmin={isAdminOrSubadmin}
          canManageAssets={canManageAssets}
          onEdit={openEditFromDetail}
          onClose={() => setDetailConcept(null)}
          onNewAsset={openDetailAsNewAsset}
          onNewBrief={() => { const c = detailConcept; setDetailConcept(null); setBriefForConcept(c) }}
          onQuickScript={() => { const c = detailConcept; setDetailConcept(null); setQuickScriptForConcept(c) }}
          onAddScriptToBrief={(b) => { setDetailConcept(null); setAddScriptToBrief(b) }}
          onRefresh={onRefresh}
          onUpdateAsset={onUpdateAsset}
          assetLinkStatus={assetLinkStatus}
          allConcepts={concepts}
          brandLine={brandLines.find((l) => l.id === detailConcept.brand_line_id) ?? null}
          onLineSaved={onLineSaved}
          cycleOptions={cycleOptions}
          canMoveCycle={isProjectAdmin}
        />
      )}

      <ClassifyUploader
        projectId={projectId}
        cycleId={cycleId}
        brandLines={brandLines as BrandLine[]}
        lineId={videosForLineId ?? null}
        open={videosForLineId !== undefined}
        onOpenChange={(v) => { if (!v) setVideosForLineId(undefined) }}
        onDone={onRefresh}
      />

      {/* Edit modal — opens from detail modal "Editar" button */}
      {editConcept && (
        <ConceptModal
          projectId={projectId}
          cycleId={cycleId}
          concept={editConcept}
          assets={assets.filter((a) => a.concept_id === editConcept.id)}
          isAdminOrSubadmin={isAdminOrSubadmin}
          open={!!editConcept}
          brandLines={brandLines as BrandLine[]}
          brandBrainId={projectBrandBrainId}
          onRefresh={onRefresh}
          onClose={() => setEditConcept(null)}
          onNewAsset={() => {
            const id = editConcept.id
            setEditConcept(null)
            setNewAssetFor({ conceptId: id })
          }}
        />
      )}

      {/* Create concept modal */}
      {createForLineId !== undefined && (
        <ConceptModal
          projectId={projectId}
          cycleId={cycleId}
          isAdminOrSubadmin={isAdminOrSubadmin}
          brandLineId={createForLineId}
          brandBrainId={projectBrandBrainId}
          brandLines={brandLines as BrandLine[]}
          open={createForLineId !== undefined}
          onRefresh={onRefresh}
          onClose={() => setCreateForLineId(undefined)}
        />
      )}

      {/* Asset creation pre-linked to concept */}
      {newAssetFor && (
        <AssetModal
          projectId={projectId}
          cycleId={cycleId}
          conceptId={newAssetFor.conceptId}
          briefId={newAssetFor.briefId ?? null}
          briefs={briefs
            .filter((b) => b.concept_id === newAssetFor.conceptId)
            .map((b) => ({ id: b.id, title: b.title || b.brand_brain?.name || "Brief" }))}
          siblingAssets={assets.filter((a) => a.concept_id === newAssetFor.conceptId)}
          defaultRevisesAssetId={newAssetFor.revisesAssetId}
          isAdminOrSubadmin={isAdminOrSubadmin}
          canManageAssets={canManageAssets}
          brandBrains={brandBrains}
          open
          onRefresh={onRefresh}
          onClose={() => setNewAssetFor(null)}
        />
      )}

      {/* Brief creator */}
      {briefForConcept && (
        <BriefCreator
          concept={briefForConcept}
          projectId={projectId}
          brandBrains={brandBrains}
          projectBrandBrainId={projectBrandBrainId}
          onClose={() => setBriefForConcept(null)}
          onCreated={() => { setBriefForConcept(null); onRefresh(); }}
        />
      )}

      {/* Quick Create — scripts from scratch, no reference ad */}
      {quickScriptForConcept && (
        <QuickScriptModal
          concept={quickScriptForConcept}
          projectId={projectId}
          brandBrains={brandBrains}
          projectBrandBrainId={projectBrandBrainId}
          onClose={() => setQuickScriptForConcept(null)}
          onCreated={() => { setQuickScriptForConcept(null); onRefresh(); }}
        />
      )}

      {/* Add another script (manual or AI) to a brief that already exists */}
      {addScriptToBrief && (() => {
        const scriptConcept = concepts.find((c) => c.id === addScriptToBrief.concept_id)
        if (!scriptConcept) return null
        return (
          <QuickScriptModal
            concept={scriptConcept}
            projectId={projectId}
            brandBrains={brandBrains}
            existingBrief={addScriptToBrief}
            onClose={() => setAddScriptToBrief(null)}
            onCreated={() => { setAddScriptToBrief(null); onRefresh(); }}
          />
        )
      })()}

      {/* Floating bulk action bar */}
      {selectedIds.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-background border shadow-lg rounded-lg px-4 py-2.5 flex items-center gap-3">
          <span className="text-sm font-medium">
            {selectedIds.size} concepto{selectedIds.size !== 1 ? "s" : ""} seleccionado{selectedIds.size !== 1 ? "s" : ""}
          </span>
          <Button
            variant="destructive"
            size="sm"
            onClick={handleBulkDelete}
            disabled={isDeleting}
          >
            <Trash2 className="w-3.5 h-3.5 mr-1" />
            {isDeleting ? "Eliminando..." : "Eliminar"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSelectedIds(new Set())}
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      )}
    </div>
  )
}

// ── Concept row ──────────────────────────────────────────────────────────────

// Lo que antes vivía en el bloque "Requiere tu atención", ahora en el
// renglón de cada concepto — escrito, no codificado con colores, y solo
// cuando hay algo pendiente.
// Color con significado fijo (siempre con texto e ícono, nunca solo color):
// rojo = el cliente pidió cambios (lo más urgente), ámbar = pendiente del
// equipo (sin publicar), gris = esperando al cliente.
const ATTENTION_TONES = {
  urgent: { className: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300", Icon: MessageSquare },
  warn:   { className: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300", Icon: EyeOff },
  wait:   { className: "bg-muted text-muted-foreground", Icon: Clock },
  todo:   { className: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300", Icon: FileText },
} as const

function AttentionPill({ tone, title, children }: { tone: keyof typeof ATTENTION_TONES; title?: string; children: React.ReactNode }) {
  const { className, Icon } = ATTENTION_TONES[tone]
  return (
    <span title={title} className={cn("inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap", className)}>
      <Icon className="w-3 h-3" />
      {children}
    </span>
  )
}

// Lo que antes vivía en el bloque "Requiere tu atención", ahora en el
// renglón de cada concepto, y solo cuando hay algo pendiente.
function ConceptAttentionNotes({ conceptAssets, conceptBriefs, onOpenBrief }: { conceptAssets: CreativeAsset[]; conceptBriefs: CreativeBrief[]; onOpenBrief?: (briefId: string) => void }) {
  const noAsset = briefsWithoutAssets(conceptBriefs, conceptAssets)
  // Solo la versión vigente de cada pieza — una versión anterior ya
  // reemplazada no es algo pendiente.
  const current = buildPieces(conceptAssets).map((p) => p.current)
  const unpublished = current.filter((a) => !a.client_visible && a.client_status !== "approved").length
  const assetChanges = current.filter((a) => a.client_visible && a.client_status === "changes_requested").length
  const scriptEntries = conceptBriefs.flatMap((b) => scriptReviewEntries(b))
  const scriptChanges = scriptEntries.filter((e) => e.status === "changes_requested").length
  const scriptPending = scriptEntries.filter((e) => e.status === "pending_review").length
  const notes: { tone: keyof typeof ATTENTION_TONES; text: string }[] = []
  if (assetChanges > 0) notes.push({ tone: "urgent", text: `${assetChanges} asset${assetChanges !== 1 ? "s" : ""} con cambios pedidos` })
  if (scriptChanges > 0) notes.push({ tone: "urgent", text: `${scriptChanges} guión${scriptChanges !== 1 ? "es" : ""} con cambios pedidos` })
  if (unpublished > 0) notes.push({ tone: "warn", text: `${unpublished} asset${unpublished !== 1 ? "s" : ""} sin publicar` })
  if (scriptPending > 0) notes.push({ tone: "wait", text: `${scriptPending} guión${scriptPending !== 1 ? "es" : ""} en revisión del cliente` })
  if (notes.length === 0 && noAsset.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {noAsset.map((b) => {
        const n = scriptReviewEntries(b).length
        return (
          <button type="button" key={b.id} onClick={(e) => { e.stopPropagation(); onOpenBrief?.(b.id) }} className="hover:opacity-80"
            title="Este brief aún no tiene creativo ligado — clic para ver el brief y su guion">
            <AttentionPill tone="todo">Sin creativo: {b.title || b.brand_brain?.name || "Brief"}{n > 0 ? ` · ${n} guión${n !== 1 ? "es" : ""}` : ""} →</AttentionPill>
          </button>
        )
      })}
      {notes.map((n) => <AttentionPill key={n.text} tone={n.tone}>{n.text}</AttentionPill>)}
    </div>
  )
}

function ConceptRow({
  concept,
  conceptAssets,
  conceptBriefs,
  isAdminOrSubadmin,
  canManageAssets = isAdminOrSubadmin,
  selected,
  onToggleSelect,
  onClick,
  onNewBrief,
  onNewAsset,
  onOpenBrief,
  assetLinkStatus,
}: {
  onOpenBrief?: (briefId: string) => void
  concept: CreativeConcept
  conceptAssets: CreativeAsset[]
  conceptBriefs: CreativeBrief[]
  isAdminOrSubadmin: boolean
  canManageAssets?: boolean
  selected?: boolean
  onToggleSelect?: () => void
  onClick: () => void
  onNewBrief: () => void
  onNewAsset: () => void
  assetLinkStatus: Record<string, AssetMetaLinkStatus>
}) {
  const angleEntry = ANGLE_GUIDE.find((a) => a.name === concept.angle_type)
  const liveRollup  = conceptLiveRollup(conceptAssets.map((a) => a.id), assetLinkStatus)
  const archivedButLive = concept.status === "Archived" && liveRollup.anyActive
  const archived = concept.status === "Archived"

  return (
    <tr className={cn("border-t hover:bg-muted/30 transition-colors cursor-pointer", selected && "bg-purple-50/50", archived && "opacity-60 hover:opacity-100")} onClick={onClick}>
      {isAdminOrSubadmin && (
        <td className="px-3 py-3 text-center" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            className="rounded border-muted-foreground/30 cursor-pointer"
            checked={!!selected}
            onChange={onToggleSelect}
          />
        </td>
      )}
      <td className="px-3 py-3">
        {/* Sin columna de status: solo se marcan las excepciones (archivado,
            evergreen) y las señales (en Meta, evolución de otro concepto). */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {archivedButLive ? (
            <span title={`Archivado pero sigue corriendo en Meta — ${fmt$(liveRollup.totalSpend)} este ciclo`}>
              <AlertTriangle className="w-3.5 h-3.5 text-destructive" />
            </span>
          ) : <LiveMedal rollup={liveRollup} />}
          <span className={cn("text-sm font-medium", archived && "text-muted-foreground")}>{concept.name || "—"}</span>
          {concept.parent_concept_id && (
            <span title="Evolución de concepto anterior">
              <ArrowUpRight className="w-3 h-3 text-muted-foreground" />
            </span>
          )}
          {CONCEPT_STATUS_LABELS[concept.status] && (
            <span className={cn("text-[10px] font-semibold px-1.5 py-0.5 rounded-full", CONCEPT_STATUS_COLORS[concept.status])}>{CONCEPT_STATUS_LABELS[concept.status]}</span>
          )}
        </div>
        <ConceptAttentionNotes conceptAssets={conceptAssets} conceptBriefs={conceptBriefs} onOpenBrief={onOpenBrief} />
      </td>
      <td className="px-3 py-3">
        <div className="text-xs line-clamp-2">{concept.target_persona || "—"}</div>
      </td>
      <td className="px-3 py-3">
        <span className="text-xs font-medium">
          {angleEntry ? `${angleEntry.emoji} ${concept.angle_type}` : concept.angle_type ?? "—"}
        </span>
      </td>
      <td className="px-3 py-3">
        {concept.funnel_stage ? (
          <Badge className={cn("text-xs border-0 h-5 px-1.5", FUNNEL_COLORS[concept.funnel_stage] ?? "bg-gray-100 text-gray-600")}>
            {concept.funnel_stage}
          </Badge>
        ) : <span className="text-xs text-muted-foreground">—</span>}
      </td>
      <td className="px-3 py-3">
        <div className="flex items-center justify-end gap-1.5">
          {conceptBriefs.length > 0 && (() => {
            const hasChanges = conceptBriefs.some((b) => scriptReviewEntries(b).some((e) => e.status === "changes_requested"))
            return (
              <span
                className={cn(
                  "relative inline-flex items-center gap-0.5 text-xs px-1.5 py-0.5 rounded-full",
                  hasChanges ? "text-sky-700 bg-sky-50" : "text-violet-600 bg-violet-50"
                )}
                title={hasChanges ? "Hay cambios pedidos por el cliente en un guión" : `${conceptBriefs.length} brief${conceptBriefs.length !== 1 ? "s" : ""}`}
              >
                <FileText className="w-3 h-3" />
                {conceptBriefs.length}
                {hasChanges && <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-sky-500" />}
              </span>
            )
          })()}
          {conceptAssets.length > 0 && <CreativeDeck assets={conceptAssets} />}
          {!isAdminOrSubadmin && conceptBriefs.length === 0 && conceptAssets.length === 0 && (
            <span className="text-xs text-muted-foreground">Ver →</span>
          )}
        </div>
      </td>
    </tr>
  )
}
