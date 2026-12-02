"use client"

import { ArrowDown } from "lucide-react"
import { StoryCarousel, type StorySlide } from "@/components/share/story-carousel"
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


// Letra grande para frases cortas; baja un poco con textos largos para que quepan sin recorrer.
const big = (t: string) =>
  `max-w-3xl font-semibold tracking-tight ${t.length > 260 ? "text-[clamp(17px,1.9vw,25px)] leading-[1.38]" : t.length > 150 ? "text-[clamp(19px,2.3vw,30px)] leading-[1.32]" : "text-[clamp(22px,2.8vw,36px)] leading-[1.28]"}`

/**
 * «Para quién es este video» como una mini historia que se desliza:
 * a quién le hablamos → qué le duele → a dónde lo llevamos → por qué va a
 * funcionar → quién lo dice. Deslizar con el dedo o el trackpad, flechas,
 * barra de progreso o teclado (← →).
 */
export function BriefStory({ concept, line, brain, brandLogoUrl }: {
  concept: BriefConcept | null
  line: BriefBrandLine | null
  brain: BriefBrain | null
  brandLogoUrl: string | null
}) {
  const slides: StorySlide[] = []
  if (concept?.target_persona) slides.push({ key: "persona", label: "A quién le hablamos", bg: "linear-gradient(135deg,#0e1b3d,#1b2f6b)", body: <p className={big(concept.target_persona)}>{concept.target_persona}</p> })
  if (concept?.pain_point) slides.push({ key: "dolor", label: "Lo que le duele", bg: "linear-gradient(135deg,#3a0f18,#8a2433)", body: <p className={big(concept.pain_point)}>{concept.pain_point}</p> })
  if (concept?.transformation) slides.push({ key: "transformacion", label: "A dónde queremos llevarlo", bg: "linear-gradient(135deg,#052e24,#0b7a55)", body: <p className={big(concept.transformation)}>{concept.transformation}</p> })
  if (concept?.why_it_works) slides.push({ key: "porque", label: "Por qué va a funcionar", bg: "linear-gradient(135deg,#1a1d5c,#2748c9)", body: <p className={big(concept.why_it_works)}>{concept.why_it_works}</p> })
  if (line || brain || concept?.product_service) {
    const claims = (line?.usps?.length ? line.usps : brain?.usps) ?? []
    slides.push({
      key: "marca",
      label: "Quién lo dice",
      bg: "linear-gradient(135deg,#0e1b3d,#222b45)",
      body: (
        <div className="flex max-w-3xl flex-col gap-4">
          <div className="flex items-center gap-4">
            {brandLogoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={brandLogoUrl} alt="" className="h-14 w-14 shrink-0 rounded-2xl bg-white object-contain p-1.5" />
            )}
            <div className="min-w-0">
              {brain?.name && <p className="truncate text-[clamp(22px,2.6vw,32px)] font-semibold leading-tight tracking-tight">{brain.name}</p>}
              <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[14px] text-white/70">
                {line && <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: line.color ?? "#9aa1ad" }} />{line.name}</span>}
                {concept?.product_service && concept.product_service.trim().toLowerCase() !== line?.name.trim().toLowerCase() && <span>{line ? "· " : ""}{concept.product_service}</span>}
              </p>
            </div>
          </div>
          {(line?.description || brain?.description) && <p className="text-[15px] leading-relaxed text-white/80 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden">{line?.description || brain?.description}</p>}
          {brain?.tone_of_voice && <p className="text-[15px] leading-relaxed text-white/90"><b className="font-semibold text-white">Suena a: </b>{brain.tone_of_voice}</p>}
          {claims.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {claims.slice(0, 3).map((c, i) => <span key={i} className="rounded-lg bg-white/12 px-3 py-1.5 text-[12.5px] font-medium leading-snug text-white ring-1 ring-white/15">{c}</span>)}
            </div>
          )}
          <button type="button" onClick={() => document.getElementById("referencias")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}
            className="mt-1 inline-flex w-fit items-center gap-2 rounded-full bg-white px-5 py-2.5 text-[13.5px] font-semibold text-p-navy transition hover:bg-white/90">
            Ver las referencias <ArrowDown className="h-4 w-4" />
          </button>
        </div>
      ),
    })
  }

  return <StoryCarousel title="Para quién es este video" slides={slides} size="lg" />
}
