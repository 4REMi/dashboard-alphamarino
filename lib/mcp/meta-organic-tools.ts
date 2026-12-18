import { z } from "zod"
import type { McpServer } from "@modelcontextprotocol/server"
import { client, get, post, own, log, text, token, requireMetaUser, requireMetaAccess, confirmHint, ctaForAdset, deliveryCheck, type ToolCtx } from "@/lib/mcp/meta-tools"

// Publicaciones orgánicas (el "grid") de la página de Facebook y del
// Instagram del cliente: leerlas con sus métricas para decidir cuál
// promocionar, y promocionar una tal cual (conserva likes y comentarios).
// Mismas reglas que el resto de Meta: solo admin/subadmin, dos pasos, todo
// PAUSADO, la página/Instagram tiene que estar en la cuenta publicitaria del
// proyecto, bitácora. Ver docs/agent-guides/mcp-server.md.

const META = "https://graph.facebook.com/v21.0"
const CTAS = ["LEARN_MORE", "SIGN_UP", "BOOK_TRAVEL", "BOOK_NOW", "CONTACT_US", "GET_QUOTE", "APPLY_NOW", "SHOP_NOW", "SUBSCRIBE", "GET_OFFER"] as const

type Page = { id: string; name: string; instagram_business_account?: { id: string; username?: string } }

// Páginas (e Instagram) que la cuenta publicitaria del proyecto puede usar.
async function accountPages(account: string): Promise<Page[]> {
  const r = await get<{ data: Page[] }>(`act_${account}/promote_pages`, { fields: "id,name,instagram_business_account{id,username}", limit: "50" }).catch(() => ({ data: [] as Page[] }))
  return r.data
}

// GET con otro token (el de la página: Meta lo pide para leer sus posts).
async function getAs<T>(path: string, params: Record<string, string>, tok: string): Promise<T> {
  const u = new URL(`${META}/${path}`)
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  u.searchParams.set("access_token", tok)
  const json = await (await fetch(u, { cache: "no-store" })).json()
  if (json.error) throw new Error(`Meta: ${json.error.message}`)
  return json as T
}

const permHint = "Si es un problema de permisos, el usuario del sistema de Meta necesita acceso a la página/Instagram con pages_read_engagement (Facebook) o instagram_basic + instagram_manage_insights (Instagram)."
const n = (x: number | null | undefined) => (x == null ? "—" : new Intl.NumberFormat("es-MX").format(x))
const clip = (s: string | null | undefined, k = 220) => (s ? (s.length > k ? s.slice(0, k) + "…" : s).replace(/\s+/g, " ") : "(sin texto)")
const day = (s: string) => s.slice(0, 10)

export function registerMetaOrganicTools(server: McpServer) {
  server.registerTool(
    "meta_publicaciones",
    {
      title: "Meta: publicaciones orgánicas (grid)",
      description: "Lista las publicaciones recientes del Instagram o de la página de Facebook del cliente (el grid), con sus métricas: Instagram → likes, comentarios, alcance, guardados, compartidos y reproducciones; Facebook → reacciones, comentarios y compartidos. Sirve para decidir cuál tiene potencial para promocionar (luego meta_promocionar_publicacion con su publicacion_id). Con imagenes: true adjunta las miniaturas de las primeras 6 para verlas. page_id / instagram_id salen de meta_activos_cuenta. Requiere permiso de Meta por MCP (persona y proyecto).",
      inputSchema: z.object({
        proyecto: z.string(),
        red: z.enum(["instagram", "facebook"]),
        page_id: z.string().optional().describe("Página de Facebook (si la cuenta tiene varias). Para Instagram, la página a la que está vinculado"),
        limite: z.number().int().min(1).max(50).default(20),
        imagenes: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(a.proyecto)
      await requireMetaAccess(profileId, c, "read")
      const pages = await accountPages(c.account)
      const candidates = a.red === "instagram" ? pages.filter((p) => p.instagram_business_account) : pages
      const page = a.page_id ? candidates.find((p) => p.id === a.page_id) : candidates.length === 1 ? candidates[0] : null
      if (!page) {
        if (!candidates.length) throw new Error(`La cuenta de ${c.name} no tiene ${a.red === "instagram" ? "un Instagram vinculado" : "páginas"}. Revisa meta_activos_cuenta.`)
        throw new Error(`Indica page_id: ${candidates.map((p) => `${p.name} [${p.id}]${p.instagram_business_account ? ` @${p.instagram_business_account.username ?? ""}` : ""}`).join(", ")}`)
      }
      const thumbs: string[] = []
      const lines: string[] = []
      try {
        if (a.red === "instagram") {
          const ig = page.instagram_business_account!
          const r = await get<{ data: { id: string; caption?: string; media_type: string; media_product_type?: string; permalink?: string; timestamp: string; like_count?: number; comments_count?: number; thumbnail_url?: string; media_url?: string }[] }>(
            `${ig.id}/media`, { fields: "id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,thumbnail_url,media_url", limit: String(a.limite) })
          lines.push(`${c.name} · Instagram @${ig.username ?? ""} [instagram_id ${ig.id}] · ${r.data.length} publicaciones recientes`)
          for (const m of r.data) {
            const kind = m.media_product_type === "REELS" ? "reel" : m.media_type === "VIDEO" ? "video" : m.media_type === "CAROUSEL_ALBUM" ? "carrusel" : "imagen"
            const ins = await get<{ data: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] }>(`${m.id}/insights`, { metric: "reach,saved,shares,views" }).catch(() => null)
            const v = (k: string) => { const x = ins?.data.find((d) => d.name === k); return x?.total_value?.value ?? x?.values?.[0]?.value ?? null }
            lines.push(`\n■ [publicacion_id ${m.id}] ${day(m.timestamp)} · ${kind}${m.permalink ? ` · ${m.permalink}` : ""}`,
              `  ❤ ${n(m.like_count)} · 💬 ${n(m.comments_count)} · alcance ${n(v("reach"))} · guardados ${n(v("saved"))} · compartidos ${n(v("shares"))} · reproducciones ${n(v("views"))}`,
              `  ${clip(m.caption)}`)
            const t = m.thumbnail_url ?? (m.media_type === "IMAGE" || m.media_type === "CAROUSEL_ALBUM" ? m.media_url : undefined)
            if (t) thumbs.push(t)
          }
        } else {
          // Leer los posts de una página pide el token de la página.
          const pt = await get<{ access_token?: string }>(page.id, { fields: "access_token" }).catch(() => ({ access_token: undefined }))
          const r = await getAs<{ data: { id: string; message?: string; created_time: string; permalink_url?: string; full_picture?: string; status_type?: string; shares?: { count: number }; reactions?: { summary?: { total_count: number } }; comments?: { summary?: { total_count: number } } }[] }>(
            `${page.id}/published_posts`, { fields: "id,message,created_time,permalink_url,full_picture,status_type,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)", limit: String(a.limite) }, pt.access_token ?? token())
          lines.push(`${c.name} · Facebook ${page.name} [page_id ${page.id}] · ${r.data.length} publicaciones recientes`)
          for (const p of r.data) {
            lines.push(`\n■ [publicacion_id ${p.id}] ${day(p.created_time)}${p.status_type ? ` · ${p.status_type}` : ""}${p.permalink_url ? ` · ${p.permalink_url}` : ""}`,
              `  reacciones ${n(p.reactions?.summary?.total_count)} · 💬 ${n(p.comments?.summary?.total_count)} · compartidos ${n(p.shares?.count ?? 0)}`,
              `  ${clip(p.message)}`)
            if (p.full_picture) thumbs.push(p.full_picture)
          }
        }
      } catch (e) {
        throw new Error(`${e instanceof Error ? e.message : e}\n${permHint}`)
      }
      const out: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [{ type: "text", text: lines.join("\n") + (a.imagenes && thumbs.length ? `\n\nMiniaturas abajo, en el mismo orden (primeras ${Math.min(6, thumbs.length)}).` : "") }]
      if (a.imagenes) {
        for (const t of thumbs.slice(0, 6)) {
          try {
            const res = await fetch(t)
            const buf = Buffer.from(await res.arrayBuffer())
            if (buf.length < 3_000_000) out.push({ type: "image", data: buf.toString("base64"), mimeType: res.headers.get("content-type")?.split(";")[0] || "image/jpeg" })
          } catch { /* sin miniatura */ }
        }
      }
      return { content: out }
    },
  )

  server.registerTool(
    "meta_promocionar_publicacion",
    {
      title: "Meta: promocionar una publicación",
      description: "Crea un anuncio PAUSADO en un conjunto usando una publicación orgánica TAL CUAL (conserva sus likes y comentarios): de Instagram (publicacion_id numérico de meta_publicaciones) o de Facebook (id con formato pagina_post). El texto y la imagen/video son los del post; no se editan. En Instagram se puede agregar CTA + url (en conjuntos de mensajes el CTA se pone solo). En Facebook el botón es el del post; no se usa en conjuntos de mensajes. Nombre con firma [aM]. Sin confirmar: true solo muestra el plan.",
      inputSchema: z.object({
        proyecto: z.string(),
        red: z.enum(["instagram", "facebook"]),
        publicacion_id: z.string(),
        conjunto_id: z.string(),
        nombre: z.string().min(3),
        page_id: z.string().optional().describe("Página (si la cuenta tiene varias). En Instagram, la página vinculada a ese Instagram"),
        cta: z.enum(CTAS).optional().describe("Solo Instagram, fuera de mensajes. Default LEARN_MORE si hay url"),
        url: z.string().url().optional().describe("Solo Instagram: destino del botón"),
        url_tags: z.string().optional().describe("Parámetros sin '?'"),
        confirmar: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(a.proyecto)
      await requireMetaAccess(profileId, c, "write")
      const set = await own(c, a.conjunto_id)
      if (set.kind !== "conjunto") throw new Error("conjunto_id no es un conjunto.")
      const pages = await accountPages(c.account)
      const forcedCta = await ctaForAdset(set.id, a.cta ?? null)
      const nombre = /^\[aM\]/i.test(a.nombre.trim()) ? a.nombre.trim() : `[aM] ${a.nombre.trim()}`
      let creative: Record<string, string>
      let desc: string

      if (a.red === "instagram") {
        const withIg = pages.filter((p) => p.instagram_business_account)
        const page = a.page_id ? withIg.find((p) => p.id === a.page_id) : withIg.length === 1 ? withIg[0] : null
        if (!page) throw new Error(withIg.length ? `Indica page_id: ${withIg.map((p) => `${p.name} [${p.id}]`).join(", ")}` : `La cuenta de ${c.name} no tiene Instagram vinculado.`)
        const ig = page.instagram_business_account!
        const m = await get<{ id: string; caption?: string; permalink?: string; owner?: { id: string } }>(a.publicacion_id, { fields: "id,caption,permalink,owner" }).catch((e) => { throw new Error(`No pude leer la publicación: ${e instanceof Error ? e.message : e}\n${permHint}`) })
        if (m.owner?.id && m.owner.id !== ig.id) throw new Error("Esa publicación no es del Instagram del cliente.")
        if (forcedCta && (a.url || a.cta)) throw new Error("En conjuntos de mensajes no se indica cta ni url: se pone solo según el destino.")
        const cta = forcedCta ? { type: forcedCta.type, value: { ...forcedCta.value } } : a.url ? { type: a.cta ?? "LEARN_MORE", value: { link: a.url } } : null
        if (!cta && a.cta) throw new Error("Para poner CTA indica url.")
        creative = { name: nombre, object_id: page.id, instagram_user_id: ig.id, source_instagram_media_id: m.id, ...(cta ? { call_to_action: JSON.stringify(cta) } : {}) }
        desc = `Anuncio "${nombre}" en "${set.name}" con la publicación de Instagram @${ig.username ?? ""}${m.permalink ? ` (${m.permalink})` : ""} · ${cta ? `CTA ${cta.type}${forcedCta ? " (según el destino del conjunto)" : ` → ${a.url}`}` : "sin botón"} · PAUSADO\n  Texto (del post): ${clip(m.caption, 160)}`
      } else {
        if (forcedCta) throw new Error("Este conjunto es de mensajes: un post de Facebook no puede llevar el botón de mensajes. Usa una publicación de Instagram o meta_crear_anuncio_desde.")
        if (a.url || a.cta) throw new Error("En publicaciones de Facebook el botón y el enlace son los del post; no se indican cta ni url.")
        const [pageId] = a.publicacion_id.split("_")
        if (!a.publicacion_id.includes("_") || !pages.some((p) => p.id === pageId)) throw new Error("publicacion_id tiene que ser pagina_post de una página de la cuenta del cliente (cópialo de meta_publicaciones).")
        const page = pages.find((p) => p.id === pageId)!
        const pt = await get<{ access_token?: string }>(page.id, { fields: "access_token" }).catch(() => ({ access_token: undefined }))
        const p = await getAs<{ message?: string; permalink_url?: string }>(a.publicacion_id, { fields: "message,permalink_url" }, pt.access_token ?? token()).catch((e) => { throw new Error(`No pude leer la publicación: ${e instanceof Error ? e.message : e}\n${permHint}`) })
        creative = { name: nombre, object_story_id: a.publicacion_id }
        desc = `Anuncio "${nombre}" en "${set.name}" con la publicación de Facebook de ${page.name}${p.permalink_url ? ` (${p.permalink_url})` : ""} · PAUSADO\n  Texto (del post): ${clip(p.message, 160)}`
      }
      if (a.url_tags) { creative.url_tags = a.url_tags; desc += `\n  UTMs: ${a.url_tags}` }
      if (!a.confirmar) return text(`Crearía en ${c.name}:\n- ${desc}${confirmHint}`)

      const act = `act_${c.account}`
      const cr = await post(`${act}/adcreatives`, creative) as { id: string }
      const ad = await post(`${act}/ads`, { name: nombre, adset_id: set.id, creative: JSON.stringify({ creative_id: cr.id }), status: "PAUSED" }) as { id: string }
      await log(c, profileId, `Publicación promocionada (pausado): ${desc} · id ${ad.id}`)
      return text(`✅ Anuncio creado pausado [ad_id ${ad.id}]. Revísalo en Ads Manager y actívalo con meta_cambiar_estado.\n${desc}${await deliveryCheck(ad.id)}`)
    },
  )
}
