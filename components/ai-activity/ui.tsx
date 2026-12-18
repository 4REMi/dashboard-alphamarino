import Link from "next/link"
import type { ReactNode } from "react"
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react"
import { cn } from "@/lib/utils"

// Piezas visuales compartidas por las pestañas de /actividad-ia.
// Server components (sin estado).

export const fieldCls = "h-9 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"

export function Panel({ title, subtitle, action, children, className, bodyClassName }: {
  title?: ReactNode
  subtitle?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
}) {
  return (
    <section className={cn("rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgba(15,23,42,0.04)]", className)}>
      {(title || action) && (
        <header className="flex items-start justify-between gap-3 px-5 pt-4">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold">{title}</h2>}
            {subtitle && <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      <div className={cn("px-5 pb-5", title || action ? "pt-3" : "pt-5", bodyClassName)}>{children}</div>
    </section>
  )
}

// Tarjeta de cifra: etiqueta, valor, y opcionalmente cambio contra otro periodo.
// `upIsGood` decide el color del cambio (gastar más = malo).
export function StatTile({ label, value, hint, delta, upIsGood = true, icon, emphasis }: {
  label: string
  value: ReactNode
  hint?: ReactNode
  delta?: { pct: number | null; vs: string }
  upIsGood?: boolean
  icon?: ReactNode
  emphasis?: boolean
}) {
  const pct = delta?.pct
  const flat = pct == null || Math.abs(pct) < 0.5
  const good = !flat && (pct! > 0) === upIsGood
  const Arrow = flat ? Minus : pct! > 0 ? ArrowUpRight : ArrowDownRight
  return (
    <div className={cn(
      "relative overflow-hidden rounded-2xl border border-border bg-card px-5 py-4",
      emphasis && "bg-gradient-to-br from-primary/[0.07] via-card to-card",
    )}>
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {icon && <span className="text-muted-foreground/80 [&_svg]:size-3.5">{icon}</span>}
        {label}
      </div>
      <div className={cn("mt-2 font-semibold tabular-nums tracking-tight", emphasis ? "text-3xl" : "text-2xl")}>{value}</div>
      {(delta || hint) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {delta && (
            <span className={cn(
              "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-medium",
              flat ? "bg-muted text-muted-foreground" : good ? "bg-success-subtle text-success-subtle-foreground" : "bg-warning-subtle text-warning-subtle-foreground",
            )}>
              <Arrow className="size-3" aria-hidden />
              {pct == null ? "sin datos" : `${Math.abs(pct) >= 100 ? Math.round(Math.abs(pct)) : Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}%`}
              <span className="sr-only">{flat ? "sin cambio" : pct! > 0 ? "más" : "menos"}</span>
            </span>
          )}
          {delta && <span>vs {delta.vs}</span>}
          {hint && <span>{hint}</span>}
        </div>
      )}
    </div>
  )
}

// Control segmentado hecho de links (el estado vive en la URL).
export function Segmented({ items, active, className }: {
  items: { key: string; label: string; href: string }[]
  active: string
  className?: string
}) {
  return (
    <nav className={cn("inline-flex flex-wrap gap-0.5 rounded-xl bg-muted p-1", className)} aria-label="Periodo">
      {items.map((it) => (
        <Link key={it.key} href={it.href} scroll={false} aria-current={it.key === active ? "page" : undefined}
          className={cn(
            "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
            it.key === active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}>
          {it.label}
        </Link>
      ))}
    </nav>
  )
}

// Lista ordenada con barra de proporción: nombre, detalle, monto y llamadas.
// Cada fila puede ser un link (filtrar por ese elemento).
export type RankItem = { key: string; label: string; sub?: string; value: number; calls: number }

export function RankList({ items, max = 6, format, empty, hrefOf, activeKey, swatchOf, countNoun = ["llamada", "llamadas"] }: {
  items: RankItem[]
  max?: number
  format: (v: number) => string
  countNoun?: [string, string]
  empty: string
  hrefOf?: (key: string) => string | null
  activeKey?: string
  swatchOf?: (key: string) => string | undefined
}) {
  if (!items.length) return <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>
  const shown = items.slice(0, max)
  const top = Math.max(...items.map((i) => i.value), 0)
  const total = items.reduce((n, i) => n + i.value, 0)
  const rest = items.slice(max)
  return (
    <ul className="space-y-1">
      {shown.map((i) => {
        const v = i.value
        const href = hrefOf?.(i.key)
        const swatch = swatchOf?.(i.key)
        const body = (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2">
                {swatch && <span className="size-2 shrink-0 rounded-full" style={{ background: swatch }} aria-hidden />}
                <span className="truncate text-sm font-medium">{i.label}</span>
                {i.sub && <span className="hidden truncate text-xs text-muted-foreground sm:inline">{i.sub}</span>}
              </span>
              <span className="shrink-0 text-sm font-semibold tabular-nums">{format(v)}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-3">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-[var(--series-1)]" style={{ width: `${top > 0 ? Math.max(2, (v / top) * 100) : 0}%` }} />
              </div>
              <span className="w-28 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                {total > 0 ? `${Math.round((v / total) * 100)}% · ` : ""}{i.calls.toLocaleString("es-MX")} {i.calls === 1 ? countNoun[0] : countNoun[1]}
              </span>
            </div>
          </>
        )
        const cls = cn("block rounded-lg px-2 py-2 -mx-2 transition-colors", href && "hover:bg-accent/60", activeKey === i.key && "bg-accent")
        return <li key={i.key}>{href ? <Link href={href} scroll={false} className={cls}>{body}</Link> : <div className={cls}>{body}</div>}</li>
      })}
      {rest.length > 0 && (
        <li className="px-0 pt-1 text-xs text-muted-foreground">
          + {rest.length} más · {format(rest.reduce((n, i) => n + i.value, 0))}
        </li>
      )}
    </ul>
  )
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card/50 px-6 py-14 text-center">
      {icon && <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground [&_svg]:size-5">{icon}</div>}
      <p className="text-sm font-semibold">{title}</p>
      {children && <div className="mt-1 max-w-md text-sm text-muted-foreground">{children}</div>}
    </div>
  )
}

// Iniciales para avatares sin foto.
export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?"
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary", className)} aria-hidden>
      {initials(name)}
    </span>
  )
}
