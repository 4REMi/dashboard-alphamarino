// Regla única de "creativo nuevo del ciclo" (sin "use server": la usan
// componentes y acciones). Una pieza = versión original + sus correcciones
// (encadenadas con revises_asset_id). Es nueva en el ciclo donde nació la
// ORIGINAL. Una corrección nunca cuenta como creativo nuevo; si la original no
// está a la vista (otro ciclo), la primera que se ve es una corrección y
// tampoco cuenta.
export interface PieceLike<T extends { cycle_id: string | null; revises_asset_id: string | null }> { versions: T[] }

export function pieceOrigin<T extends { cycle_id: string | null; revises_asset_id: string | null }>(piece: PieceLike<T>): T {
  return piece.versions[0]
}

export function isNewInCycle<T extends { cycle_id: string | null; revises_asset_id: string | null }>(piece: PieceLike<T>, cycleId: string | null): boolean {
  if (!cycleId) return false
  const origin = pieceOrigin(piece)
  return !origin.revises_asset_id && origin.cycle_id === cycleId
}
