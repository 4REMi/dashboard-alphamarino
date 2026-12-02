import { notFound } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getBriefByToken } from "@/lib/actions/creatives"
import { can } from "@/lib/permissions"
import type { AdCloneLine } from "@/lib/types"
import { ANGLE_GUIDE } from "@/lib/constants/creatives"
import { BriefReferences } from "@/components/share/brief-references"
import { BriefNotes } from "@/components/share/brief-notes"
import { ClampText } from "@/components/share/clamp-text"
import { BrandMark } from "@/components/share/portal/brand-mark"

interface Props {
  params: Promise<{ token: string }>
}

const AWARENESS_LABELS: Record<string, string> = {
  "1": "Inconsciente",
  "2": "Consciente del problema",
  "3": "Consciente de la solución",
  "4": "Consciente del producto",
  "5": "Totalmente consciente",
}

const FUNNEL_LABELS: Record<string, string> = {
  TOF: "Audiencia fría",
  MOF: "Audiencia tibia",
  BOF: "Audiencia caliente",
}

export default async function ShareBriefPage({ params }: Props) {
  const { token } = await params
  const brief = await getBriefByToken(token)
  if (!brief) notFound()

  let canEdit = false
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
      canEdit = profile?.role === "admin" || profile?.role === "subadmin"
    }
  } catch {}

  const concept = brief.concept as Record<string, string | number | null> | null
  const brain = brief.brand_brain as Record<string, string | string[] | null> | null
  const rawScript = brief.adapted_script as Record<string, AdCloneLine[]> | AdCloneLine[] | null
  const scriptMap = rawScript && !Array.isArray(rawScript) ? rawScript : null
  const legacyScript = rawScript && Array.isArray(rawScript) ? rawScript : null
  const scriptReviews = (brief.script_reviews ?? {}) as Record<string, { client_status?: string | null; client_feedback?: string | null }>
  const scriptTitles = brief.script_titles ?? {}
  const attachedAds = (brief as any).attached_ads as any[] | undefined

  // Co-branding: tu logo (workspace) × el de la marca (Brand Brain).
  const { data: ws } = await createAdminClient().from("workspace_settings").select("logo_url").eq("id", "default").maybeSingle()
  const clienteNombre = (brain?.name as string | undefined) ?? "Cliente"
  const clienteLogoUrl = ((brain?.logo_square_url ?? brain?.logo_url ?? brain?.logo_horizontal_url) as string | null | undefined) ?? null

  const angleEntry = concept?.angle_type ? ANGLE_GUIDE.find((a) => a.name === concept.angle_type) : null

  const references: { id: string; type: "video" | "image" | "text"; name: string; videoSrc?: string; thumbSrc?: string; script?: AdCloneLine[]; clientStatus?: string | null; clientFeedback?: string | null }[] = []

  const videoAds = attachedAds?.filter((a) => a.format === "video" || a.cached_video_url || a.video_url) ?? []
  const imageAds = attachedAds?.filter((a) => a.format !== "video" && !a.cached_video_url && !a.video_url) ?? []

  videoAds.forEach((ad) => {
    const reviewKey = legacyScript ? "_single" : ad.id
    const review = scriptReviews[reviewKey]
    references.push({
      id: ad.id,
      type: "video",
      name: scriptTitles[ad.id] || ad.page_name || "Video",
      videoSrc: ad.cached_video_url || ad.video_url || undefined,
      thumbSrc: ad.cached_image_url || ad.image_url || undefined,
      script: scriptMap?.[ad.id] ?? legacyScript ?? undefined,
      clientStatus: review?.client_status ?? null,
      clientFeedback: review?.client_feedback ?? null,
    })
  })

  imageAds.forEach((ad) => {
    references.push({
      id: ad.id,
      type: "image",
      name: ad.page_name ?? "Imagen",
      thumbSrc: ad.cached_image_url || ad.image_url || undefined,
    })
  })

  // Scripts written from scratch (Quick Create AI drafts, or a manual paste)
  // have no attached reference ad — surface them as their own entry so
  // editors can still see them here.
  if (scriptMap) {
    const coveredIds = new Set(references.map((r) => r.id))
    let genIndex = 0
    Object.entries(scriptMap).forEach(([key, lines]) => {
      if (coveredIds.has(key) || !lines?.length) return
      const review = scriptReviews[key]
      // Always advance genIndex for non-manual keys (even when a custom
      // title overrides the display name) so later untitled entries keep
      // consistent numbering instead of skipping ahead.
      const fallbackName = key === "manual" ? "Guión manual" : `Guión generado — opción ${++genIndex}`
      references.push({
        id: key,
        type: "text",
        name: scriptTitles[key] || fallbackName,
        script: lines,
        clientStatus: review?.client_status ?? null,
        clientFeedback: review?.client_feedback ?? null,
      })
    })
  }

  const line = brief.line ?? null
  const title = brief.title || concept?.name || concept?.angle_type || "Brief creativo"

  return (
    <div className="min-h-dvh bg-p-bg font-sans text-p-ink antialiased [color-scheme:light]">
      <header className="sticky top-0 z-30 border-b border-p-line bg-p-bg/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1680px] items-center gap-3 px-4 sm:px-6">
          <BrandMark logoUrl={ws?.logo_url ?? null} clienteLogoUrl={clienteLogoUrl} clienteNombre={clienteNombre} />
          <span className="ml-auto rounded-full bg-p-navy px-3 py-1 text-[11px] font-semibold tracking-wide text-white">Creative brief</span>
        </div>
      </header>

      <main className="mx-auto max-w-[1680px] space-y-7 px-4 py-8 sm:px-6">
        {/* Título + etiquetas de la idea */}
        <section>
          {line && (
            <p className="mb-2.5 flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.14em] text-p-mute">
              <i className="h-2.5 w-2.5 rounded-full" style={{ background: line.color ?? "#9aa1ad" }} />Línea · {line.name}
            </p>
          )}
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[34px]" style={{ fontFamily: "var(--font-heading)" }}>{title}</h1>
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {line && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-p-line bg-p-surface px-3 py-1.5 text-[12px] font-semibold text-p-ink">
                <i className="h-2 w-2 rounded-full" style={{ background: line.color ?? "#9aa1ad" }} />{line.name}
              </span>
            )}
            {angleEntry && (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-p-navy px-3 py-1.5 text-[12px] font-semibold text-white"><span>{angleEntry.emoji}</span>{concept?.angle_type}</span>
            )}
            {concept?.funnel_stage && (
              <span className="rounded-lg bg-violet-50 px-3 py-1.5 text-[12px] font-medium text-violet-800">{FUNNEL_LABELS[concept.funnel_stage as string] ?? concept.funnel_stage}</span>
            )}
            {concept?.organizing_principle && <span className="rounded-lg bg-p-accent-soft px-3 py-1.5 text-[12px] font-medium text-p-accent">{concept.organizing_principle}</span>}
            {concept?.awareness_stage && (
              <span className="rounded-lg bg-p-sunken px-3 py-1.5 text-[12px] font-medium text-p-ink-2">Stage {concept.awareness_stage} · {AWARENESS_LABELS[concept.awareness_stage as string] ?? ""}</span>
            )}
          </div>
        </section>

        <BriefNotes
          briefId={brief.id}
          projectId={brief.project_id}
          initialNotes={brief.important_notes}
          editable={canEdit}
        />

        {/* Contexto: la idea y la marca. Plegable para dejar el ancho a los guiones. */}
        {(concept || brain || line) && (
          <details open className="group rounded-3xl border border-p-line bg-p-surface">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-6 py-4 [&::-webkit-details-marker]:hidden">
              <span className="text-[14px] font-semibold tracking-tight">Contexto</span>
              <span className="text-[12px] text-p-faint">la idea y la marca detrás del brief</span>
              <span className="ml-auto text-[12px] font-medium text-p-mute group-open:hidden">Mostrar</span>
              <span className="ml-auto hidden text-[12px] font-medium text-p-mute group-open:inline">Ocultar</span>
            </summary>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 border-t border-p-line p-5 lg:grid-cols-[minmax(0,1fr)_340px]">
              <div className="grid content-start items-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr))]">
                {concept?.target_persona && <AngleField label="Persona objetivo" value={concept.target_persona as string} accent="sky" icon="👤" />}
                {concept?.pain_point && <AngleField label="Pain point" value={concept.pain_point as string} accent="rose" icon="⚡" />}
                {concept?.transformation && <AngleField label="Transformación" value={concept.transformation as string} accent="emerald" icon="✦" />}
                {concept?.why_it_works && <AngleField label="Por qué funciona" value={concept.why_it_works as string} accent="amber" icon="💡" />}
                {concept?.product_service && <AngleField label="Producto / servicio" value={concept.product_service as string} accent="slate" icon="🛍" />}
              </div>
              <div className="space-y-4">
              {line && (
                <div className="space-y-3.5 rounded-2xl border border-p-line p-5" style={{ borderTopColor: line.color ?? undefined, borderTopWidth: 3 }}>
                  <div className="min-w-0">
                    <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-mute">Línea de marca</p>
                    <p className="flex items-center gap-2 text-[15px] font-semibold"><i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: line.color ?? "#9aa1ad" }} /><span className="truncate">{line.name}</span></p>
                  </div>
                  {line.description && <ClampText text={line.description} lines={4} className="text-[13px] leading-relaxed text-p-ink-2" />}
                  {line.usps?.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-green">Puntos de venta de la línea</p>
                      <div className="flex flex-wrap gap-1.5">
                        {line.usps.map((u, i) => <span key={i} className="rounded-lg border border-p-green-line bg-p-green-soft px-2.5 py-1 text-[11.5px] font-medium text-p-green">{u}</span>)}
                      </div>
                    </div>
                  )}
                  {line.pain_points?.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-rose">Dolores de la línea</p>
                      <div className="flex flex-wrap gap-1.5">
                        {line.pain_points.map((u, i) => <span key={i} className="rounded-lg border border-p-rose-line bg-p-rose-soft px-2.5 py-1 text-[11.5px] font-medium text-p-rose">{u}</span>)}
                      </div>
                    </div>
                  )}
                  {line.keywords?.length > 0 && <p className="text-[11.5px] leading-relaxed text-p-faint">Palabras clave: {line.keywords.join(" · ")}</p>}
                </div>
              )}
              {brain && (
                <div className="space-y-3.5 rounded-2xl border border-p-line p-5">
                  <div className="flex items-center gap-3">
                    {clienteLogoUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={clienteLogoUrl} alt="" className="h-10 w-10 rounded-xl border border-p-line bg-white object-contain p-1" />
                    )}
                    <div className="min-w-0">
                      <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-mute">Sobre la marca</p>
                      <p className="truncate text-[15px] font-semibold">{brain.name}</p>
                      {brain.industry ? <p className="truncate text-[11.5px] text-p-faint">{brain.industry}</p> : null}
                    </div>
                  </div>
                  {brain.description && <ClampText text={brain.description as string} lines={4} className="text-[13px] leading-relaxed text-p-ink-2" />}
                  {brain.tone_of_voice && (
                    <div className="rounded-xl bg-p-accent-soft px-3.5 py-3">
                      <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-p-accent">🎙 Tono de voz</p>
                      <p className="text-[13px] leading-relaxed text-p-ink-2">{brain.tone_of_voice as string}</p>
                    </div>
                  )}
                  {Array.isArray(brain.usps) && brain.usps.length > 0 && (
                    <details>
                      <summary className="cursor-pointer text-[12px] font-semibold text-p-mute">Puntos únicos de venta ({(brain.usps as string[]).length})</summary>
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {(brain.usps as string[]).map((u, i) => (
                          <span key={i} className="rounded-lg border border-p-green-line bg-p-green-soft px-2.5 py-1 text-[11.5px] font-medium text-p-green">{u}</span>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              )}
              </div>
            </div>
          </details>
        )}

        {references.length > 0 ? (
          <BriefReferences references={references} briefId={canEdit ? brief.id : undefined} projectId={canEdit ? brief.project_id : undefined} editable={canEdit} />
        ) : (
          <div className="rounded-3xl border border-dashed border-p-line bg-p-surface py-16 text-center"><p className="text-[14px] text-p-mute">Este brief aún no tiene referencias.</p></div>
        )}
      </main>

      <footer className="mt-6 border-t border-p-line">
        <div className="mx-auto max-w-[1680px] px-4 py-5 text-center text-[12px] text-p-faint sm:px-6">Brief generado por Alpha Marino</div>
      </footer>
    </div>
  )
}

type Accent = "sky" | "rose" | "emerald" | "amber" | "slate"

const ACCENT_STYLE: Record<Accent, { box: string; label: string }> = {
  sky:     { box: "bg-p-accent-soft border-p-accent/15", label: "text-p-accent" },
  rose:    { box: "bg-p-rose-soft border-p-rose-line", label: "text-p-rose" },
  emerald: { box: "bg-p-green-soft border-p-green-line", label: "text-p-green" },
  amber:   { box: "bg-p-amber-soft border-p-amber-line", label: "text-p-amber" },
  slate:   { box: "bg-p-sunken border-p-line", label: "text-p-mute" },
}

// Tarjetas independientes (no una grilla de alto compartido): un campo corto
// no se estira para igualar a uno largo y deja un hueco en blanco.
function AngleField({ label, value, accent, icon }: { label: string; value: string; accent: Accent; icon: string }) {
  const s = ACCENT_STYLE[accent]
  return (
    <div className={`rounded-2xl border px-4 py-4 ${s.box}`}>
      <p className={`mb-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] ${s.label}`}>
        <span className="text-xs leading-none">{icon}</span>
        {label}
      </p>
      <ClampText text={value} lines={4} className="text-[13.5px] leading-relaxed text-p-ink-2" />
    </div>
  )
}
