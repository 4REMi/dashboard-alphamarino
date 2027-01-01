// Supabase corta cada respuesta en 1,000 filas aunque se pida un rango mayor,
// sin avisar. Todo lo que SUME filas (gasto diario por anuncio) tiene que
// leerse por páginas. La consulta debe traer un orden único (p. ej. por id):
// sin él, las páginas pueden repetir o saltarse filas.
const PAGE = 1000

export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<{ data: T[]; error: null } | { data: null; error: { message: string } }> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1)
    // Un total a medias es peor que ninguno.
    if (error) return { data: null, error }
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < PAGE) return { data: out, error: null }
  }
}
