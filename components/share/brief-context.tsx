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
 * «Para quién es este video»: una sola ficha compacta, para que cualquiera
 * (quien graba, produce o edita) entienda a quién le hablamos y qué
 * resolvemos sin gastar la pantalla. La línea y la marca van abajo, plegadas.
 */
export function BriefContext({ concept, line, brain }: {
  concept: BriefConcept | null
  line: BriefBrandLine | null
  brain: BriefBrain | null
}) {
  const fields = [
    { label: "A quién le hablamos", text: concept?.target_persona },
    { label: "El dolor", text: concept?.pain_point },
    { label: "La transformación", text: concept?.transformation },
    { label: "Por qué funciona", text: concept?.why_it_works },
  ].filter((f): f is { label: string; text: string } => !!f.text)

  const product = concept?.product_service
  const hasDetail = !!(line || brain)
  if (fields.length === 0 && !product && !hasDetail) return null

  return (
    <section className="overflow-hidden rounded-3xl border border-p-line bg-p-surface">
      <div className="flex items-baseline gap-3 px-6 pb-1 pt-5">
        <h2 className="text-[15px] font-semibold tracking-tight text-p-ink">Para quién es este video</h2>
        {product && <span className="truncate text-[12.5px] text-p-mute">· {product}</span>}
      </div>

      {fields.length > 0 && (
        <div
          className="grid grid-cols-1 divide-y divide-p-line lg:divide-x lg:divide-y-0 lg:[grid-template-columns:repeat(var(--cols),minmax(0,1fr))]"
          style={{ "--cols": fields.length } as React.CSSProperties}
        >
          {fields.map((f) => (
            <div key={f.label} className="min-w-0 px-6 py-4">
              <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-faint">{f.label}</p>
              <ClampText text={f.text} lines={5} className="text-[14px] leading-relaxed text-p-ink" />
            </div>
          ))}
        </div>
      )}

      {hasDetail && (
        <details className="group border-t border-p-line">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-6 py-3 text-[12.5px] font-semibold text-p-mute transition hover:text-p-ink [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-2">
              {line && <><i className="h-2 w-2 rounded-full" style={{ background: line.color ?? "#9aa1ad" }} />{line.name}</>}
              {line && brain?.name && <span className="text-p-faint">·</span>}
              {brain?.name && <span>{brain.name}</span>}
            </span>
            <span className="ml-auto font-medium group-open:hidden">Ver línea y marca</span>
            <span className="ml-auto hidden font-medium group-open:inline">Ocultar</span>
          </summary>
          <div className="grid gap-6 border-t border-p-line px-6 py-5 md:grid-cols-2">
            {line && (
              <div className="min-w-0 space-y-3">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-faint">Línea · {line.name}</p>
                {line.description && <ClampText text={line.description} lines={4} className="text-[13.5px] leading-relaxed text-p-ink-2" />}
                {line.usps?.length > 0 && <Chips items={line.usps} tone="green" />}
                {line.pain_points?.length > 0 && <Chips items={line.pain_points} tone="rose" />}
              </div>
            )}
            {brain && (
              <div className="min-w-0 space-y-3">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-faint">Marca · {brain.name}{brain.industry ? ` · ${brain.industry}` : ""}</p>
                {brain.description && <ClampText text={brain.description} lines={4} className="text-[13.5px] leading-relaxed text-p-ink-2" />}
                {brain.tone_of_voice && <p className="text-[13.5px] leading-relaxed text-p-ink-2"><b className="font-semibold text-p-ink">Tono: </b>{brain.tone_of_voice}</p>}
                {Array.isArray(brain.usps) && brain.usps.length > 0 && <Chips items={brain.usps} tone="green" />}
              </div>
            )}
          </div>
        </details>
      )}
    </section>
  )
}

function Chips({ items, tone }: { items: string[]; tone: "green" | "rose" }) {
  const c = tone === "green" ? "border-p-green-line bg-p-green-soft text-p-green" : "border-p-rose-line bg-p-rose-soft text-p-rose"
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((u, i) => <span key={i} className={`rounded-lg border px-2.5 py-1 text-[12px] font-medium leading-snug ${c}`}>{u}</span>)}
    </div>
  )
}
