import { z } from "zod"
import type { McpServer, AuthInfo } from "@modelcontextprotocol/server"
import { revalidatePath } from "next/cache"
import { createAdminClient } from "@/lib/supabase/admin"
import { resolveProject } from "@/lib/mcp/resolve-project"
import { findConcept, findBrief } from "@/lib/mcp/script-tools"
import { resolveSavedAdMedia } from "@/lib/ad-lab/saved-ad-media"
import { adaptWithClaude, aaiPost, aaiGet } from "@/lib/actions/ad-clone"
import { lineParts, type AdCloneLine } from "@/lib/types"
import { normalizeScriptMap } from "@/lib/briefs/scripts-core"

// Tropicalizar desde el MCP: tomar un video de la biblioteca de Ad Lab
// (saved_ads), transcribirlo (AssemblyAI) y adaptarlo (adaptWithClaude) al
// Brand Brain, la brand line y la estrategia del concepto. Es lo mismo que
// adjuntar un video de referencia a un brief en el Creative Tracker
// (generateBriefContent / generateReferenceScript en lib/actions/creatives.ts):
// el video queda en attached_ad_ids y su guion bajo la clave = id del video,
// así la página compartida muestra la referencia junto al guion.
//
// El MCP muere a los 270 s (tool-deadline.ts): la transcripción espera como
// máximo TRANSCRIBE_BUDGET_MS; si no termina, devuelve el transcript_id para
// retomarla en otra llamada sin volver a pagar la transcripción.

interface ToolCtx { http?: { authInfo?: AuthInfo } }
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const db = () => createAdminClient()
const TRANSCRIBE_BUDGET_MS = 150_000
const POLL_MS = 3_000

async function requireEditor(ctx: ToolCtx) {
  const id = ctx.http?.authInfo?.extra?.profileId
  if (typeof id !== "string") throw new Error("No se pudo identificar quién está llamando esta herramienta")
  const { data } = await db().from("profiles").select("id, role").eq("id", id).single()
  if (data?.role !== "admin" && data?.role !== "subadmin") throw new Error("Solo admin o subadmin pueden tropicalizar videos en briefs.")
  return data.id as string
}

type SavedAd = {
  id: string; page_name: string | null; hook: string | null; body: string | null; caption: string | null
  format: string | null; post_type: string | null; notes: string | null; post_url: string | null
  video_url: string | null; cached_video_url: string | null; image_url: string | null; cached_image_url: string | null
  ad_snapshot: unknown; created_at: string
}
const AD_COLS = "id, page_name, hook, body, caption, format, post_type, notes, post_url, video_url, cached_video_url, image_url, cached_image_url, ad_snapshot, created_at"

const short = (s: string | null | undefined, n = 110) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}
const adLabel = (a: SavedAd) =>
  `${a.page_name || "Sin página"}${a.post_type === "organic_post" ? " (orgánico)" : ""}${a.format ? ` · ${a.format}` : ""}${a.hook ? ` · hook: "${short(a.hook, 80)}"` : ""}`

function renderLines(lines: AdCloneLine[]) {
  return lines.map((l, i) => {
    const { section } = lineParts(l)
    return `  ${i + 1}. ${section ? `[${section}] ` : ""}${(l.adapted || "").trim()}${l.original?.trim() ? `\n      ↳ original: ${short(l.original, 140)}` : ""}`
  }).join("\n")
}

// Transcripción ya hecha de este video (Ad Lab "Clonar" guarda el id de
// AssemblyAI en ad_clones): se reutiliza en vez de pagar otra.
async function previousTranscriptId(adId: string): Promise<string | null> {
  const { data } = await db().from("ad_clones").select("assemblyai_transcript_id").eq("saved_ad_id", adId)
    .not("assemblyai_transcript_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle()
  return (data?.assemblyai_transcript_id as string | null) ?? null
}

async function waitTranscript(id: string, deadline: number): Promise<{ status: string; text?: string }> {
  let r: { status: string; text?: string } = await aaiGet(`/transcript/${id}`)
  while (r.status !== "completed" && r.status !== "error" && Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, POLL_MS))
    r = await aaiGet(`/transcript/${id}`)
  }
  return r
}

export function registerTropicalizeTools(server: McpServer) {
  server.registerTool(
    "buscar_videos_biblioteca",
    {
      title: "Buscar videos en la biblioteca de Ad Lab",
      description:
        "Solo lectura. Busca anuncios/posts de VIDEO guardados en la biblioteca de Ad Lab (saved_ads) para usarlos como referencia: por texto (página, hook, copy, caption, notas) y/o por board. Devuelve el video_id que usa tropicalizar_video. Solo lista los que tienen video transcribible.",
      inputSchema: z.object({
        buscar: z.string().optional().describe("Texto a buscar: marca/página, hook, copy, caption o notas"),
        board: z.string().optional().describe("Nombre (o parte) de un board de Ad Lab"),
        limite: z.number().int().min(1).max(40).default(15),
      }),
    },
    async ({ buscar, board, limite }) => {
      let ids: string[] | null = null
      let boardName: string | null = null
      if (board?.trim()) {
        const { data: boards } = await db().from("ad_boards").select("id, name").ilike("name", `%${board.trim()}%`)
        if (!boards?.length) return text(`No hay un board que coincida con "${board}".`)
        if (boards.length > 1 && !boards.some((b) => b.name.toLowerCase() === board.trim().toLowerCase())) {
          return text(`"${board}" coincide con varios boards: ${boards.map((b) => b.name).join(", ")}. Sé más específico.`)
        }
        const b = boards.find((x) => x.name.toLowerCase() === board.trim().toLowerCase()) ?? boards[0]
        boardName = b.name
        const { data: rows } = await db().from("board_ads").select("saved_ad_id").eq("board_id", b.id)
        ids = (rows ?? []).map((r) => r.saved_ad_id as string)
        if (!ids.length) return text(`El board "${b.name}" está vacío.`)
      }
      let q = db().from("saved_ads").select(AD_COLS).order("created_at", { ascending: false }).limit(200)
      if (ids) q = q.in("id", ids)
      if (buscar?.trim()) {
        const s = buscar.trim().replace(/[%,()]/g, " ")
        q = q.or(["page_name", "hook", "body", "caption", "notes"].map((c) => `${c}.ilike.%${s}%`).join(","))
      }
      const { data, error } = await q
      if (error) throw new Error(error.message)
      const videos = ((data ?? []) as SavedAd[]).filter((a) => resolveSavedAdMedia(a).videoUrl).slice(0, limite)
      if (!videos.length) return text(`No encontré videos${buscar ? ` con "${buscar}"` : ""}${boardName ? ` en el board "${boardName}"` : ""}.`)
      return text(
        `${videos.length} video(s)${boardName ? ` del board "${boardName}"` : ""}${buscar ? ` · búsqueda "${buscar}"` : ""}:\n` +
        videos.map((a) => `- video_id ${a.id} · ${adLabel(a)}${short(a.body || a.caption) ? `\n  copy: ${short(a.body || a.caption)}` : ""}`).join("\n") +
        "\n\nPara adaptar uno a un concepto: tropicalizar_video con su video_id.",
      )
    },
  )

  server.registerTool(
    "tropicalizar_video",
    {
      title: "Tropicalizar video de referencia en un brief",
      description:
        "Toma un video de la biblioteca de Ad Lab (video_id de buscar_videos_biblioteca), lo transcribe y lo adapta con IA al Brand Brain, la brand line y la estrategia del concepto — igual que adjuntar un video de referencia a un brief en el Creative Tracker. El video queda como referencia del brief y el guion tropicalizado en revisión del cliente. Si el concepto no tiene brief, crea uno. Dos pasos (confirmar). La transcripción puede tardar: si no termina a tiempo devuelve un transcript_id; vuelve a llamar con él (y confirmar: true) para terminar sin repetir la transcripción. Solo admin/subadmin.",
      inputSchema: z.object({
        proyecto: z.string().min(1),
        concepto: z.string().min(1).describe("Nombre (o parte) del concepto; si no existe, créalo antes con crear_concepto"),
        brief: z.string().optional().describe("Título o brief_id; solo si el concepto tiene varios briefs"),
        video_id: z.string().uuid().describe("id del video en la biblioteca (buscar_videos_biblioteca)"),
        titulo: z.string().optional().describe("Nombre del guion, ej. \"Tropicalizado — testimonio Ana\""),
        reemplazar: z.boolean().default(false).describe("true = si ese video ya tiene guion en el brief, sobrescribirlo"),
        transcript_id: z.string().optional().describe("Solo para retomar una transcripción que no terminó a tiempo"),
        confirmar: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const userId = await requireEditor(ctx)
      const p = await resolveProject(a.proyecto)
      const c = await findConcept(p.id, p.name, a.concepto)
      const brief = await findBrief(c, a.brief)

      const { data: adRow } = await db().from("saved_ads").select(AD_COLS).eq("id", a.video_id).maybeSingle()
      if (!adRow) throw new Error(`No existe el video ${a.video_id} en la biblioteca. Búscalo con buscar_videos_biblioteca.`)
      const ad = adRow as SavedAd
      const videoUrl = resolveSavedAdMedia(ad).videoUrl
      if (!videoUrl) throw new Error(`"${adLabel(ad)}" no tiene un video transcribible (¿es imagen?).`)

      const existing = brief ? normalizeScriptMap(brief.adapted_script)[ad.id] : undefined
      if (existing?.length && !a.reemplazar) {
        throw new Error(`Ese video ya tiene un guion tropicalizado en el brief "${brief!.title || brief!.id}". Usa editar_guion para ajustarlo, o reemplazar: true para regenerarlo.`)
      }

      const { data: proj } = await db().from("projects").select("brand_brain_id").eq("id", p.id).single()
      const brainId = (brief?.brand_brain_id as string | null) ?? (proj?.brand_brain_id as string | null)
      if (!brainId) throw new Error(`${p.name} no tiene Brand Brain; asígnale uno para tropicalizar.`)
      const { data: brain } = await db().from("brand_brains")
        .select("name, industry, language, tone_of_voice, usps, key_benefits, pain_points, target_audience, ctas").eq("id", brainId).single()
      if (!brain) throw new Error("Brand Brain no encontrado")
      const lineId = (brief?.brand_line_id as string | null) ?? c.brand_line_id
      const line = lineId ? (await db().from("brand_lines").select("name, description, usps, pain_points, keywords").eq("id", lineId).single()).data : null

      const desc = [
        `${p.name} · concepto "${c.name}" · ${brief ? `brief "${brief.title || "sin título"}" (brief_id ${brief.id})` : "un brief NUEVO para el concepto"}`,
        `Video: ${adLabel(ad)} (video_id ${ad.id})`,
        `Adaptar a: ${brain.name}${line ? ` · línea ${line.name}` : ""} · idioma ${brain.language ?? "español"}`,
        existing?.length ? "⚠️ Reemplaza el guion tropicalizado que ya tiene este video." : null,
      ].filter(Boolean).join("\n")
      if (!a.confirmar) {
        return text(`Tropicalizaría:\n${desc}\n\nTarda ~1-3 min (transcripción + adaptación). No se hizo nada. Si es correcto, vuelve a llamar con confirmar: true.`)
      }

      // 1. Transcripción: la que pasaron para retomar, una previa de Ad Lab, o una nueva.
      const deadline = Date.now() + TRANSCRIBE_BUDGET_MS
      let transcriptId = a.transcript_id?.trim() || null
      let result: { status: string; text?: string } | null = null
      if (!transcriptId) {
        const prev = await previousTranscriptId(ad.id)
        if (prev) {
          const r = await aaiGet(`/transcript/${prev}`).catch(() => null)
          if (r?.status === "completed" && r.text?.trim()) { transcriptId = prev; result = r }
        }
      }
      if (!result) {
        if (!transcriptId) transcriptId = (await aaiPost("/transcript", { audio_url: videoUrl, language_detection: true })).id as string
        result = await waitTranscript(transcriptId, deadline)
      }
      if (result.status === "error") throw new Error("AssemblyAI no pudo transcribir el video. No se guardó nada.")
      if (result.status !== "completed") {
        return text(`⏳ La transcripción sigue en proceso (transcript_id ${transcriptId}). No se guardó nada todavía.\nVuelve a llamar tropicalizar_video con los mismos datos, confirmar: true y transcript_id: "${transcriptId}" en ~1 min.`)
      }
      if (!result.text?.trim()) throw new Error("El video no tiene voz que transcribir (¿solo música?). Para guiones solo visuales usa crear_guion.")

      // 2. Adaptación con la misma IA que el Creative Tracker.
      const lines = await adaptWithClaude(result.text, brain as never, line, c as never)
      if (!lines?.length) throw new Error("La IA no devolvió líneas; intenta de nuevo.")

      // 3. Guardar en el brief (crearlo si no hay). Releer para no pisar cambios en paralelo.
      let briefId = brief?.id as string | undefined
      if (!briefId) {
        const { data, error } = await db().from("creative_briefs").insert({
          project_id: p.id, concept_id: c.id, brand_brain_id: brainId, brand_line_id: c.brand_line_id,
          attached_ad_ids: [], no_transcribe_ad_ids: [], attached_board_ids: [], created_by: userId,
        }).select("id").single()
        if (error) throw new Error(error.message)
        briefId = data.id as string
      }
      const { data: fresh, error: fe } = await db().from("creative_briefs")
        .select("title, share_token, adapted_script, attached_ad_ids, no_transcribe_ad_ids, script_titles, script_reviews").eq("id", briefId).single()
      if (fe || !fresh) throw new Error(fe?.message ?? "Brief no encontrado")
      const scripts = normalizeScriptMap(fresh.adapted_script)
      scripts[ad.id] = lines
      const attached = (fresh.attached_ad_ids as string[] | null) ?? []
      const titles = { ...((fresh.script_titles as Record<string, string> | null) ?? {}) }
      if (a.titulo?.trim()) titles[ad.id] = a.titulo.trim()
      const { error } = await db().from("creative_briefs").update({
        adapted_script: scripts,
        attached_ad_ids: attached.includes(ad.id) ? attached : [...attached, ad.id],
        no_transcribe_ad_ids: ((fresh.no_transcribe_ad_ids as string[] | null) ?? []).filter((id) => id !== ad.id),
        script_titles: titles,
        script_reviews: { ...((fresh.script_reviews as Record<string, unknown> | null) ?? {}), [ad.id]: { client_status: "pending_review", client_feedback: null } },
        updated_at: new Date().toISOString(),
      }).eq("id", briefId)
      if (error) throw new Error(error.message)
      revalidatePath(`/projects/${p.id}`)
      revalidatePath(`/share/brief/${fresh.share_token}`)
      revalidatePath(`/share/concepts/${p.id}`)

      return text(
        `✅ Video tropicalizado (clave ${ad.id}) en el brief "${fresh.title || "sin título"}" (brief_id ${briefId}). Queda en revisión del cliente.\n${desc}\n\nGuion:\n${renderLines(lines)}\n\n` +
        `Para ajustar líneas o agregar 🎬 visual / 📝 texto en pantalla: editar_guion con guion "${ad.id}". Link del editor: /share/brief/${fresh.share_token}`,
      )
    },
  )
}
