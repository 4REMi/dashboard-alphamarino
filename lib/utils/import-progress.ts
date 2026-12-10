// "45% de 1.2 GB" para importaciones desde Google Drive en curso.
export function importProgressLabel(done: number | null | undefined, total: number | null | undefined): string | null {
  if (!total) return null
  const size = total >= 1024 ** 3 ? `${Math.round((total / 1024 ** 3) * 10) / 10} GB` : `${Math.round(total / 1024 / 1024)} MB`
  const pct = Math.min(100, Math.floor(((done ?? 0) / total) * 100))
  return `${pct}% de ${size}`
}
