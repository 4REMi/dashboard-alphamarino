"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import { submitClientReview, submitBriefClientReview } from "@/lib/actions/client-review"
import type { Entry, Pieza, PortalData, Status } from "./types"

export function statusOf(clientStatus: string | null): Status {
  if (clientStatus === "approved") return "aprobada"
  if (clientStatus === "changes_requested") return "cambios"
  return "pendiente"
}

export interface Counts { pend: number; apr: number; cam: number; total: number }

function without<T>(obj: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _omit, ...rest } = obj
  void _omit
  return rest
}

/**
 * Estado único del portal: decisiones optimistas, comentarios y listas
 * derivadas. Si el servidor rechaza un guardado se revierte esa pieza y se
 * avisa — antes el cliente veía "aprobada" aunque no se hubiera guardado.
 */
export function usePortal(data: PortalData) {
  const [overrides, setOverrides] = useState<Record<string, Status>>({})
  const [feedbacks, setFeedbacks] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState<Set<string>>(new Set())
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const getStatus = useCallback((p: Pieza): Status => overrides[p.id] ?? statusOf(p.client_status), [overrides])
  const getFeedback = useCallback((p: Pieza): string | null => feedbacks[p.id] ?? p.client_feedback, [feedbacks])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 4500)
  }, [])

  // Todas las piezas con su contexto (servicio/concepto), incluidas las archivadas.
  const all = useMemo<Entry[]>(() => {
    const out: Entry[] = []
    for (const s of data.servicios) for (const c of s.conceptos) for (const p of c.piezas) out.push({ pieza: p, servicio: s, concepto: c })
    return out
  }, [data])

  // Solo lo vigente (la vista de trabajo del cliente).
  const active = useMemo(() => all.filter((e) => e.concepto.vigencia !== "archivado"), [all])

  const byId = useMemo(() => new Map(all.map((e) => [e.pieza.id, e])), [all])
  const find = useCallback((id: string) => byId.get(id) ?? null, [byId])

  const pending = useMemo(() => active.filter((e) => getStatus(e.pieza) === "pendiente"), [active, getStatus])
  const changes = useMemo(() => active.filter((e) => getStatus(e.pieza) === "cambios"), [active, getStatus])
  const approved = useMemo(() => active.filter((e) => getStatus(e.pieza) === "aprobada"), [active, getStatus])
  const totals: Counts = { pend: pending.length, apr: approved.length, cam: changes.length, total: active.length }

  const countsOf = useCallback((piezas: Pieza[]): Counts => {
    let pend = 0, apr = 0, cam = 0
    for (const p of piezas) {
      const st = getStatus(p)
      if (st === "aprobada") apr++
      else if (st === "cambios") cam++
      else pend++
    }
    return { pend, apr, cam, total: piezas.length }
  }, [getStatus])

  const decide = useCallback((p: Pieza, status: "aprobada" | "cambios", text?: string) => {
    const prevStatus = overrides[p.id]
    const prevFeedback = feedbacks[p.id]
    const clean = text?.trim() || null
    if (status === "cambios" && !clean) return

    setOverrides((o) => ({ ...o, [p.id]: status }))
    if (status === "cambios" && clean) setFeedbacks((f) => ({ ...f, [p.id]: clean }))
    setSaving((s) => new Set(s).add(p.id))

    const apiStatus = status === "aprobada" ? "approved" : "changes_requested"
    const feedback = status === "cambios" ? clean : null
    const run = p.tipo === "guion"
      ? submitBriefClientReview(p.briefId!, p.scriptKey!, apiStatus, feedback)
      : submitClientReview(p.assetId!, apiStatus, feedback)

    run.catch(() => {
      setOverrides((o) => (prevStatus ? { ...o, [p.id]: prevStatus } : without(o, p.id)))
      setFeedbacks((f) => (prevFeedback !== undefined ? { ...f, [p.id]: prevFeedback } : without(f, p.id)))
      showToast("No pudimos guardar tu respuesta. Revisa tu conexión e inténtalo de nuevo.")
    }).finally(() => {
      setSaving((s) => { const n = new Set(s); n.delete(p.id); return n })
    })
  }, [overrides, feedbacks, showToast])

  return {
    getStatus, getFeedback, decide, find, countsOf,
    all, active, pending, changes, approved, totals,
    saving, toast, dismissToast: () => setToast(null),
  }
}

export type Portal = ReturnType<typeof usePortal>
