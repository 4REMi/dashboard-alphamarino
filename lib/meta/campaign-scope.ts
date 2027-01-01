// Qué campañas de la cuenta cuentan en un ciclo: todas las que tuvieron
// actividad, menos las excluidas a mano. Sin dependencias (ver
// scripts/test-campaign-scope.mjs).

export interface ExcludedCampaign { id: string; name: string; spend: number }

export interface SpendCheck {
  accountSpend: number | null
  recordedSpend: number
  excluded: ExcludedCampaign[]
}

type Row = { campaign_id: string; campaign_name: string; spend?: string }

const cents = (n: number) => Math.round(n * 100) / 100

export function splitByExclusion<T extends Row>(rows: T[], excludedIds: string[]): { included: T[]; excluded: ExcludedCampaign[] } {
  const out = new Set(excludedIds)
  const included: T[] = []
  const byId = new Map<string, ExcludedCampaign>()
  for (const r of rows) {
    if (!out.has(r.campaign_id)) { included.push(r); continue }
    const c = byId.get(r.campaign_id) ?? { id: r.campaign_id, name: r.campaign_name, spend: 0 }
    c.spend += Number(r.spend ?? 0)
    byId.set(r.campaign_id, c)
  }
  return { included, excluded: [...byId.values()].map((c) => ({ ...c, spend: cents(c.spend) })) }
}

export const sumSpend = (rows: { spend?: string }[]) => cents(rows.reduce((n, r) => n + Number(r.spend ?? 0), 0))

// Diferencia entre el total de la cuenta y lo que el dashboard conoce
// (registrado + excluido). null = cuadra o no hay total con qué comparar.
// Tolera 0.5% (mínimo 1): los centavos por anuncio y día se redondean, y con
// campañas activas el gasto avanza entre una consulta y otra.
export function spendGap(c: SpendCheck): number | null {
  if (c.accountSpend === null) return null
  const gap = cents(c.accountSpend - c.recordedSpend - c.excluded.reduce((n, x) => n + x.spend, 0))
  return Math.abs(gap) > Math.max(1, c.accountSpend * 0.005) ? gap : null
}
