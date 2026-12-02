import { ArrowRight, Lightbulb, Mic, ShoppingBag, Sparkles, User, Zap } from "lucide-react"
import { ClampText } from "@/components/share/clamp-text"
import type { BriefBrandLine } from "@/lib/actions/creatives"

export interface BriefConcept {
  target_persona?: string | null
  pain_point?: string | null
  transformation?: string | null
  why_it_works?: string | null
  product_service?: string | null
}

export interface BriefBrain {
  name?: string | null
  industry?: string | null
  description?: string | null
  tone_of_voice?: string | null
  usps?: string[] | null
}

/**
 * Contexto del brief, pensado para leerse en este orden: A QUIÉN le hablamos →
 * del DOLOR a la TRANSFORMACIÓN → POR QUÉ va a funcionar → de qué línea y de
 * qué marca es. Rejilla de 12 columnas que se reparte sola según lo que haya
 * (sin huecos); en celular todo se apila en ese mismo orden.
 */
export function BriefContext({ concept, line, brain, brandLogoUrl }: {
  concept: BriefConcept | null
  line: BriefBrandLine | null
  brain: BriefBrain | null
  brandLogoUrl: string | null
}) {
  const persona = concept?.target_persona
  const pain = concept?.pain_point
  const transformation = concept?.transformation
  const why = concept?.why_it_works
  const product = concept?.product_service
  const hasStory = !!(pain || transformation)
  if (!persona && !hasStory && !why && !product && !line && !brain) return null

  return (
    <details open className="group">
      <summary className="mb-4 flex cursor-pointer list-none items-baseline gap-3 [&::-webkit-details-marker]:hidden">
        <h2 className="text-[15px] font-semibold tracking-tight text-p-ink">Contexto</h2>
        <span className="text-[12.5px] text-p-faint">la idea, la línea y la marca detrás del brief</span>
        <span className="ml-auto text-[12px] font-medium text-p-mute group-open:hidden">Mostrar</span>
        <span className="ml-auto hidden text-[12px] font-medium text-p-mute group-open:inline">Ocultar</span>
      </summary>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* 1 · A quién y qué historia contamos */}
        {persona && (
          <Panel className={hasStory ? "lg:col-span-5" : "lg:col-span-12"}>
            <Label icon={<User className="h-3.5 w-3.5" />} tone="text-p-accent" bg="bg-p-accent-soft">A quién le hablamos</Label>
            <ClampText text={persona} lines={7} className="mt-3 text-[15px] leading-relaxed text-p-ink sm:text-[16px]" />
          </Panel>
        )}

        {hasStory && (
          <div className={`grid grid-cols-1 items-stretch gap-3 md:grid-cols-[minmax(0,1fr)_40px_minmax(0,1fr)] ${persona ? "lg:col-span-7" : "lg:col-span-12"}`}>
            <Panel accent="bg-p-rose-dot" className={transformation ? "" : "md:col-span-3"}>
              <Label icon={<Zap className="h-3.5 w-3.5" />} tone="text-p-rose" bg="bg-p-rose-soft">El dolor</Label>
              {pain ? <ClampText text={pain} lines={7} className="mt-3 text-[15px] leading-relaxed text-p-ink-2" /> : <Empty />}
            </Panel>
            {pain && transformation && (
              <div className="flex items-center justify-center" aria-hidden>
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-p-navy text-white shadow-md max-md:rotate-90"><ArrowRight className="h-4 w-4" /></span>
              </div>
            )}
            {transformation && (
              <Panel accent="bg-p-green-dot" className={pain ? "" : "md:col-span-3"}>
                <Label icon={<Sparkles className="h-3.5 w-3.5" />} tone="text-p-green" bg="bg-p-green-soft">La transformación</Label>
                <ClampText text={transformation} lines={7} className="mt-3 text-[15px] leading-relaxed text-p-ink-2" />
              </Panel>
            )}
          </div>
        )}

        {/* 2 · Por qué va a funcionar (el ancla visual) y de qué producto hablamos */}
        {why && (
          <section className={`relative overflow-hidden rounded-3xl bg-p-navy p-6 text-white sm:p-7 ${product ? "lg:col-span-8" : "lg:col-span-12"}`}>
            <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-p-accent/40 blur-3xl" aria-hidden />
            <p className="relative flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-white/60"><Lightbulb className="h-3.5 w-3.5" /> Por qué va a funcionar</p>
            <ClampText text={why} lines={6} className="relative mt-3 text-[17px] leading-relaxed text-white" buttonClassName="text-white/70 hover:text-white" />
          </section>
        )}
        {product && (
          <Panel className={why ? "lg:col-span-4" : "lg:col-span-12"}>
            <Label icon={<ShoppingBag className="h-3.5 w-3.5" />} tone="text-p-mute" bg="bg-p-sunken">Producto / servicio</Label>
            <p className="mt-3 text-[16px] font-medium leading-relaxed text-p-ink">{product}</p>
          </Panel>
        )}

        {/* 3 · De qué línea y de qué marca es */}
        {line && (
          <Panel className={brain ? "lg:col-span-7" : "lg:col-span-12"} accentColor={line.color ?? "#9aa1ad"}>
            <div className="flex items-center gap-3">
              <i className="h-3 w-3 shrink-0 rounded-full" style={{ background: line.color ?? "#9aa1ad" }} />
              <div className="min-w-0">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-mute">Línea de marca</p>
                <p className="truncate text-[18px] font-semibold tracking-tight text-p-ink">{line.name}</p>
              </div>
            </div>
            {line.description && <ClampText text={line.description} lines={4} className="mt-3 max-w-3xl text-[14px] leading-relaxed text-p-ink-2" />}
            {(line.usps?.length > 0 || line.pain_points?.length > 0) && (
              <div className="mt-5 grid gap-5 md:grid-cols-2">
                {line.usps?.length > 0 && <ChipGroup title="Puntos de venta" tone="green" items={line.usps} />}
                {line.pain_points?.length > 0 && <ChipGroup title="Dolores que resuelve" tone="rose" items={line.pain_points} />}
              </div>
            )}
            {line.keywords?.length > 0 && (
              <p className="mt-4 border-t border-p-line pt-3 text-[12px] leading-relaxed text-p-faint">
                <span className="font-semibold text-p-mute">Palabras clave · </span>{line.keywords.join(" · ")}
              </p>
            )}
          </Panel>
        )}

        {brain && (
          <Panel className={line ? "lg:col-span-5" : "lg:col-span-12"}>
            <div className="flex items-center gap-3">
              {brandLogoUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={brandLogoUrl} alt="" className="h-11 w-11 shrink-0 rounded-xl border border-p-line bg-white object-contain p-1" />
              )}
              <div className="min-w-0">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-mute">Sobre la marca</p>
                <p className="truncate text-[18px] font-semibold tracking-tight text-p-ink">{brain.name}</p>
                {brain.industry && <p className="truncate text-[12px] text-p-faint">{brain.industry}</p>}
              </div>
            </div>
            {brain.description && <ClampText text={brain.description} lines={4} className="mt-3 text-[14px] leading-relaxed text-p-ink-2" />}
            {brain.tone_of_voice && (
              <div className="mt-4 flex gap-3 rounded-2xl bg-p-accent-soft px-4 py-3.5">
                <Mic className="mt-0.5 h-4 w-4 shrink-0 text-p-accent" />
                <div>
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-accent">Tono de voz</p>
                  <p className="mt-0.5 text-[13.5px] leading-relaxed text-p-ink-2">{brain.tone_of_voice}</p>
                </div>
              </div>
            )}
            {Array.isArray(brain.usps) && brain.usps.length > 0 && <div className="mt-4"><ChipGroup title="Puntos únicos de venta" tone="green" items={brain.usps} /></div>}
          </Panel>
        )}
      </div>
    </details>
  )
}

function Panel({ children, className = "", accent = "", accentColor }: { children: React.ReactNode; className?: string; accent?: string; accentColor?: string }) {
  return (
    <section className={`relative overflow-hidden rounded-3xl border border-p-line bg-p-surface p-6 ${className}`}>
      {(accent || accentColor) && <span aria-hidden className={`absolute inset-x-0 top-0 h-[3px] ${accent}`} style={accentColor ? { background: accentColor } : undefined} />}
      {children}
    </section>
  )
}

function Label({ icon, tone, bg, children }: { icon: React.ReactNode; tone: string; bg: string; children: React.ReactNode }) {
  return (
    <p className={`flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] ${tone}`}>
      <span className={`flex h-6 w-6 items-center justify-center rounded-lg ${bg}`}>{icon}</span>
      {children}
    </p>
  )
}

function Empty() {
  return <p className="mt-3 text-[13px] text-p-faint">Sin definir.</p>
}

const CHIP: Record<"green" | "rose", { title: string; chip: string }> = {
  green: { title: "text-p-green", chip: "border-p-green-line bg-p-green-soft text-p-green" },
  rose: { title: "text-p-rose", chip: "border-p-rose-line bg-p-rose-soft text-p-rose" },
}

function ChipGroup({ title, tone, items }: { title: string; tone: "green" | "rose"; items: string[] }) {
  const t = CHIP[tone]
  return (
    <div>
      <p className={`mb-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] ${t.title}`}>{title}</p>
      <div className="flex flex-wrap gap-1.5">
        {items.map((u, i) => <span key={i} className={`rounded-lg border px-2.5 py-1.5 text-[12px] font-medium leading-snug ${t.chip}`}>{u}</span>)}
      </div>
    </div>
  )
}
