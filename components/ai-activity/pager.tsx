import Link from "next/link"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

// Paginación por URL (?page=N) que conserva los demás parámetros (pestaña,
// filtros). Server component: sin estado en el cliente.
export function pageHref(base: string, params: Record<string, string | undefined>, page: number) {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v)
  if (page > 1) sp.set("page", String(page))
  else sp.delete("page")
  const qs = sp.toString()
  return qs ? `${base}?${qs}` : base
}

export function Pager({ base, params, page, pageSize, total, hasMore, noun }: {
  base: string
  params: Record<string, string | undefined>
  page: number
  pageSize: number
  total?: number | null    // si se conoce (count exact)
  hasMore?: boolean        // si no se conoce el total
  noun: string
}) {
  const pages = total != null ? Math.max(1, Math.ceil(total / pageSize)) : null
  const next = pages != null ? page < pages : !!hasMore
  const from = (page - 1) * pageSize + 1
  const to = total != null ? Math.min(page * pageSize, total) : page * pageSize
  const btn = cn(buttonVariants({ variant: "outline", size: "sm" }))
  const off = "pointer-events-none opacity-40"
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span>
        {total === 0 ? `Sin ${noun}` : total != null ? `${from}–${to} de ${total.toLocaleString("es-MX")} ${noun}` : `Página ${page}`}
        {pages != null && pages > 1 ? ` · página ${page} de ${pages}` : ""}
      </span>
      <div className="flex gap-2">
        <Link href={pageHref(base, params, page - 1)} className={cn(btn, page <= 1 && off)} aria-disabled={page <= 1} scroll={false}>
          <ChevronLeft /> Anterior
        </Link>
        <Link href={pageHref(base, params, page + 1)} className={cn(btn, !next && off)} aria-disabled={!next} scroll={false}>
          Siguiente <ChevronRight />
        </Link>
      </div>
    </div>
  )
}
