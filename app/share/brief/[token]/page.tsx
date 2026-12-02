import { notFound } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getBriefByToken } from "@/lib/actions/creatives"
import { can } from "@/lib/permissions"
import type { AdCloneLine } from "@/lib/types"
import { ANGLE_GUIDE } from "@/lib/constants/creatives"
import { BriefReferences } from "@/components/share/brief-references"
import { BriefNotes } from "@/components/share/brief-notes"
import { BriefContext, type BriefBrain } from "@/components/share/brief-context"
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

        <BriefContext concept={concept} line={line} brain={brain as BriefBrain | null} brandLogoUrl={clienteLogoUrl} />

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
