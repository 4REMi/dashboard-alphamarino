import type { Pieza } from "./types"

// Ediciones del cliente a las líneas de un guion: número de línea → texto nuevo.
export type LineEdits = Record<number, string>

export interface LineChange { n: number; antes: string; despues: string }

/** Solo las líneas que de verdad cambiaron (ignora espacios). */
export function changedLines(pieza: Pieza, edits: LineEdits | undefined): LineChange[] {
  if (!edits || !pieza.guion) return []
  const out: LineChange[] = []
  for (const l of pieza.guion) {
    const v = edits[l.n]
    if (v === undefined) continue
    if (v.trim() !== l.t.trim()) out.push({ n: l.n, antes: l.t, despues: v.trim() })
  }
  return out
}

/**
 * Las ediciones se mandan como un «pedir cambios» normal: este texto va en el
 * comentario del cliente, así el equipo lo ve donde ya ve los cambios pedidos
 * (brief, dashboard, avisos) y aplica las líneas al editar el guion.
 */
export function changesToText(changes: LineChange[]): string {
  if (changes.length === 0) return ""
  return [
    `Cambios en el guion (${changes.length} ${changes.length === 1 ? "línea" : "líneas"}):`,
    ...changes.map((c) => `Línea ${c.n}: «${c.antes}» → ${c.despues ? `«${c.despues}»` : "(quitar esta línea)"}`),
  ].join("\n")
}
