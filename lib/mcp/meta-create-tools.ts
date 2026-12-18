import { z } from "zod"
import type { McpServer } from "@modelcontextprotocol/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { client, get, post, own, log, text, requireMetaUser, requireMetaAccess, confirmHint, applyPlacements, describePlacements, PLACEMENT_KEYS, cleanStoryForCopy, ctaForAdset, deliveryCheck, type ToolCtx } from "@/lib/mcp/meta-tools"

// Crear desde cero en Meta: campaña → conjunto → anuncio (con un creativo
// del Creative Tracker). Mismas reglas que meta-tools.ts: solo admin/
// subadmin, dos pasos (sin `confirmar: true` solo describe), todo se crea
// PAUSADO, cada objeto se verifica contra la cuenta del proyecto y queda
// en la bitácora. El anuncio creado se vincula a su asset (y concepto).

const ASSET_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/creative-assets/`
const db = () => createAdminClient()

const OBJECTIVES = {
  leads: "OUTCOME_LEADS", mensajes: "OUTCOME_ENGAGEMENT", trafico: "OUTCOME_TRAFFIC",
  ventas: "OUTCOME_SALES", interaccion: "OUTCOME_ENGAGEMENT", reconocimiento: "OUTCOME_AWARENESS",
} as const
type Objetivo = keyof typeof OBJECTIVES

const CTAS = ["LEARN_MORE", "SIGN_UP", "BOOK_TRAVEL", "BOOK_NOW", "CONTACT_US", "GET_QUOTE", "APPLY_NOW", "SHOP_NOW", "SUBSCRIBE", "WHATSAPP_MESSAGE", "MESSAGE_PAGE", "INSTAGRAM_MESSAGE", "CALL_NOW", "GET_OFFER"] as const

const toMinor = (n: number) => String(Math.round(n * 100))

// Personalización por ubicación (un solo anuncio, dos imágenes): la vertical
// 9:16 va en Stories y Reels, la otra (4:5 / 1:1) en el resto. Meta lo arma
// con asset_feed_spec + asset_customization_rules y optimization_type PLACEMENT;
// object_story_spec queda solo con la página / cuenta de Instagram.
const VERTICAL_RULE = { publisher_platforms: ["facebook", "instagram"], facebook_positions: ["story", "facebook_reels"], instagram_positions: ["story", "reels"] }
const FEED_RULE = { publisher_platforms: ["facebook", "instagram"], facebook_positions: ["feed", "marketplace", "video_feeds", "search"], instagram_positions: ["stream", "explore", "profile_feed"] }

// POST con un reintento si Meta pide is_adset_budget_sharing_enabled (campañas sin CBO en versiones nuevas).
async function postRetry(path: string, body: Record<string, string>) {
  try { return await post(path, body) }
  catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/is_adset_budget_sharing_enabled/i.test(msg) && !body.is_adset_budget_sharing_enabled) return post(path, { ...body, is_adset_budget_sharing_enabled: "false" })
    throw e
  }
}

// Resumen legible de un targeting de Meta.
export function describeTargeting(t: Record<string, any>): string {
  const g = t.geo_locations ?? {}
  const parts: string[] = []
  for (const x of g.custom_locations ?? []) parts.push(`${x.radius ?? "?"} ${x.distance_unit === "mile" ? "mi" : "km"} alrededor de ${x.name ?? x.address_string ?? `${x.latitude},${x.longitude}`}`)
  for (const x of g.cities ?? []) parts.push(`${x.name ?? x.key}${x.region ? `, ${x.region}` : ""}${x.radius ? ` +${x.radius} ${x.distance_unit === "mile" ? "mi" : "km"}` : ""}`)
  for (const x of g.regions ?? []) parts.push(x.name ?? x.key)
  for (const x of g.zips ?? []) parts.push(`CP ${x.name ?? x.key}`)
  if (g.countries?.length) parts.push(g.countries.join(", "))
  const ex = t.excluded_geo_locations ? " (con exclusiones)" : ""
  const age = `${t.age_min ?? 18}-${t.age_max ?? 65} años`
  const gender = t.genders?.length === 1 ? (t.genders[0] === 1 ? " · hombres" : " · mujeres") : ""
  const interests = (t.flexible_spec ?? []).flatMap((f: any) => [...(f.interests ?? []), ...(f.behaviors ?? [])].map((i: any) => i.name)).filter(Boolean)
  const adv = t.targeting_automation?.advantage_audience === 1 ? " · Advantage+" : ""
  const custom = (t.custom_audiences ?? []).map((x: any) => x.name ?? x.id).filter(Boolean)
  const excluded = (t.excluded_custom_audiences ?? []).map((x: any) => x.name ?? x.id).filter(Boolean)
  return [parts.join(" · ") + ex || "sin ubicación", age + gender + adv, interests.length ? `intereses: ${interests.slice(0, 8).join(", ")}${interests.length > 8 ? "…" : ""}` : "", custom.length ? `públicos: ${custom.join(", ")}` : "", excluded.length ? `excluye: ${excluded.join(", ")}` : "", describePlacements(t)].filter(Boolean).join(" · ")
}

// ── Mensaje de bienvenida de anuncios de mensajes ───────────────────────
// Vive en el creativo como page_welcome_message (JSON en texto, mismo
// formato que arma Ads Manager). Meta no deja editar un creativo: para
// cambiarlo se crea uno nuevo igual y se asigna al anuncio (vuelve a revisión).
type Pregunta = { pregunta: string; respuesta?: string }

function parseWelcome(raw: unknown): { saludo: string | null; preguntas: Pregunta[]; raw: Record<string, any> | null } {
  if (!raw) return { saludo: null, preguntas: [], raw: null }
  let j: Record<string, any>
  try { j = typeof raw === "string" ? JSON.parse(raw) : (raw as Record<string, any>) } catch { return { saludo: String(raw), preguntas: [], raw: null } }
  const msg = j.text_format?.message ?? j.message ?? {}
  const ib = (msg.ice_breakers ?? j.ice_breakers ?? []) as { title?: string; question?: string; response?: string }[]
  return { saludo: msg.text ?? j.text ?? null, preguntas: ib.map((x) => ({ pregunta: x.title ?? x.question ?? "", respuesta: x.response })).filter((x) => x.pregunta), raw: j }
}

function welcomeJson(prev: Record<string, any> | null, saludo?: string, preguntas?: Pregunta[]): string {
  const base = prev ?? { type: "VISUAL_EDITOR", version: 2, landing_screen_type: "welcome_message", media_type: "text", text_format: { customer_action_type: "ice_breakers", message: {} }, user_edit: true, surface: "visual_editor_new" }
  const j = JSON.parse(JSON.stringify(base))
  j.text_format = j.text_format ?? { customer_action_type: "ice_breakers", message: {} }
  j.text_format.message = j.text_format.message ?? {}
  if (saludo != null) j.text_format.message.text = saludo
  if (preguntas) {
    j.text_format.customer_action_type = preguntas.length ? "ice_breakers" : "none"
    j.text_format.message.ice_breakers = preguntas.map((p) => ({ title: p.pregunta, ...(p.respuesta ? { response: p.respuesta } : {}) }))
  }
  return JSON.stringify(j)
}

const describeWelcome = (w: { saludo: string | null; preguntas: Pregunta[] }) =>
  `  Saludo: ${w.saludo ?? "(genérico de Meta)"}\n${w.preguntas.length ? w.preguntas.map((p, i) => `  ${i + 1}. ${p.pregunta}${p.respuesta ? ` → responde: ${p.respuesta}` : ""}`).join("\n") : "  (sin preguntas propias)"}`

async function adWelcome(adId: string) {
  const ad = await get<{ creative?: { id: string } }>(adId, { fields: "creative{id}" })
  if (!ad.creative?.id) throw new Error("El anuncio no tiene creativo.")
  const cr = await get<{ id: string; name?: string; object_story_spec?: Record<string, any>; asset_feed_spec?: unknown }>(ad.creative.id, { fields: "id,name,object_story_spec,asset_feed_spec" })
  const spec = cr.object_story_spec ?? {}
  const key = spec.video_data ? "video_data" : spec.link_data ? "link_data" : null
  return { creative: cr, spec, key, welcome: parseWelcome(key ? spec[key].page_welcome_message : null) }
}

export function registerMetaCreateTools(server: McpServer) {
  server.registerTool(
    "meta_bienvenida_leer",
    {
      title: "Meta: mensaje de bienvenida",
      description: "Lee el mensaje de bienvenida de anuncios de mensajes (WhatsApp/Messenger/Instagram): el saludo y las opciones que la persona puede tocar, con su respuesta automática.",
      inputSchema: z.object({ proyecto: z.string(), ad_ids: z.array(z.string()).min(1).max(10) }),
    },
    async ({ proyecto, ad_ids }, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(proyecto)
      await requireMetaAccess(profileId, c, "read")
      const out: string[] = []
      for (const id of ad_ids) {
        const o = await own(c, id)
        if (o.kind !== "anuncio") { out.push(`- ${id}: no es un anuncio`); continue }
        const w = await adWelcome(id)
        out.push(`- "${o.name}" [${id}]${w.key ? "" : " · sin datos de mensaje"}\n${describeWelcome(w.welcome)}`)
      }
      return text(out.join("\n"))
    },
  )

  server.registerTool(
    "meta_bienvenida_cambiar",
    {
      title: "Meta: cambiar mensaje de bienvenida",
      description: "Cambia el saludo y/o las opciones (máx. 4, con respuesta automática opcional) del mensaje de bienvenida de un anuncio de mensajes. Escríbelos a partir de lo que el usuario quiere lograr (calificar, agendar, resolver una objeción), nunca genéricos. Crea un creativo nuevo igual con el mensaje cambiado y lo asigna al anuncio: Meta lo vuelve a revisar. Sin confirmar: true solo muestra antes → después.",
      inputSchema: z.object({
        proyecto: z.string(),
        ad_id: z.string(),
        saludo: z.string().max(300).optional(),
        preguntas: z.array(z.object({ pregunta: z.string().max(80), respuesta: z.string().max(300).optional() })).max(4).optional(),
        confirmar: z.boolean().default(false),
      }),
    },
    async ({ proyecto, ad_id, saludo, preguntas, confirmar }, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(proyecto)
      await requireMetaAccess(profileId, c, "write")
      const o = await own(c, ad_id)
      if (o.kind !== "anuncio") throw new Error("ad_id no es un anuncio.")
      if (saludo == null && !preguntas) throw new Error("Indica saludo y/o preguntas.")
      const w = await adWelcome(ad_id)
      if (!w.key) throw new Error("Este anuncio no usa un creativo de imagen/video editable (p. ej. dinámico o publicación existente).")
      const next = parseWelcome(welcomeJson(w.welcome.raw, saludo, preguntas))
      const desc = `"${o.name}"\nAntes:\n${describeWelcome(w.welcome)}\nDespués:\n${describeWelcome(next)}`
      if (!confirmar) return text(`Cambiaría en ${c.name}:\n${desc}\n\nEl anuncio volverá a revisión de Meta.${confirmHint}`)
      const spec = JSON.parse(JSON.stringify(w.spec))
      spec[w.key].page_welcome_message = welcomeJson(w.welcome.raw, saludo, preguntas)
      cleanStoryForCopy(spec)
      const creative = await post(`act_${c.account}/adcreatives`, { name: `${w.creative.name ?? o.name} · bienvenida ${new Date().toISOString().slice(0, 10)}`, object_story_spec: JSON.stringify(spec) }) as { id: string }
      await post(ad_id, { creative: JSON.stringify({ creative_id: creative.id }) })
      await log(c, profileId, `Mensaje de bienvenida cambiado: ${desc}`)
      return text(`✅ Mensaje de bienvenida actualizado en "${o.name}" (creativo nuevo ${creative.id}). Meta lo revisa de nuevo antes de volver a entregar.`)
    },
  )

  server.registerTool(
    "meta_segmentacion",
    {
      title: "Meta: segmentación de conjuntos",
      description: "Lee la segmentación de uno o varios conjuntos (activos o pasados): ubicación (ciudades, radio, pin), edad, género, intereses, públicos, Advantage+, optimización y destino. Ids de meta_estado_cliente (incluir_inactivos para los pasados).",
      inputSchema: z.object({ proyecto: z.string(), adset_ids: z.array(z.string()).min(1).max(20) }),
    },
    async ({ proyecto, adset_ids }, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(proyecto)
      await requireMetaAccess(profileId, c, "read")
      const out: string[] = []
      for (const id of adset_ids) {
        const o = await own(c, id)
        if (o.kind !== "conjunto") { out.push(`- ${id}: no es un conjunto`); continue }
        const d = await get<{ targeting?: Record<string, unknown>; optimization_goal?: string; destination_type?: string; promoted_object?: Record<string, unknown> }>(id, { fields: "targeting,optimization_goal,destination_type,promoted_object" })
        out.push(`- "${o.name}" [${id}] · ${o.effective_status}\n  ${d.targeting ? describeTargeting(d.targeting) : "sin segmentación"}\n  optimiza ${d.optimization_goal ?? "?"}${d.destination_type ? ` · destino ${d.destination_type}` : ""}${d.promoted_object ? ` · ${JSON.stringify(d.promoted_object)}` : ""}`)
      }
      return text(`${c.name}\n${out.join("\n")}`)
    },
  )

  server.registerTool(
    "meta_editar_segmentacion",
    {
      title: "Meta: editar segmentación",
      description: "Edita la segmentación de un conjunto existente cambiando SOLO lo indicado (lo demás se conserva): agregar/quitar intereses, incluir/excluir públicos, edad, género, ubicación geográfica (pin, ciudades, países), ubicaciones de anuncio (feed, reels, stories…) y Advantage+. Meta reemplaza el objeto completo: la herramienta lee el actual y manda la versión modificada. Cambiar la audiencia de un conjunto activo reinicia su aprendizaje. Sin confirmar: true solo muestra antes → después.",
      inputSchema: z.object({
        proyecto: z.string(),
        adset_id: z.string(),
        quitar_intereses: z.array(z.string()).optional().describe("Nombres (coincidencia parcial, sin mayúsculas) de intereses/comportamientos a quitar"),
        quitar_todos_los_intereses: z.boolean().optional(),
        edad_min: z.number().min(18).max(65).optional(),
        edad_max: z.number().min(18).max(65).optional(),
        genero: z.enum(["todos", "hombres", "mujeres"]).optional(),
        ubicacion_pin: z.object({ lat: z.number(), lng: z.number(), radio_km: z.number().min(1).max(80), nombre: z.string().optional() }).optional(),
        ciudades: z.array(z.object({ key: z.string(), radio_km: z.number().optional() })).optional(),
        paises: z.array(z.string().length(2)).optional(),
        advantage: z.boolean().optional().describe("Activar/desactivar audiencia Advantage+"),
        agregar_intereses: z.array(z.object({ id: z.string(), name: z.string() })).optional().describe("De meta_buscar_intereses"),
        incluir_publicos: z.array(z.string()).optional().describe("Ids de públicos personalizados/similares (meta_publicos)"),
        excluir_publicos: z.array(z.string()).optional(),
        quitar_publicos: z.array(z.string()).optional().describe("Ids a quitar de incluidos o excluidos"),
        ubicaciones: z.array(z.enum(["automaticas", ...PLACEMENT_KEYS])).optional().describe("Reemplaza las ubicaciones; ['automaticas'] vuelve a automáticas"),
        confirmar: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(a.proyecto)
      await requireMetaAccess(profileId, c, "write")
      const o = await own(c, a.adset_id)
      if (o.kind !== "conjunto") throw new Error("adset_id no es un conjunto.")
      const { targeting } = await get<{ targeting: Record<string, any> }>(o.id, { fields: "targeting" })
      const t = JSON.parse(JSON.stringify(targeting ?? {})) as Record<string, any>
      const removed: string[] = []
      if (a.quitar_todos_los_intereses) {
        for (const f of t.flexible_spec ?? []) for (const k of Object.keys(f)) for (const i of f[k] ?? []) if (i?.name) removed.push(i.name)
        delete t.flexible_spec
      } else if (a.quitar_intereses?.length) {
        const qs = a.quitar_intereses.map((x) => x.toLowerCase())
        t.flexible_spec = (t.flexible_spec ?? []).map((f: Record<string, any[]>) => {
          const nf: Record<string, any[]> = {}
          for (const [k, list] of Object.entries(f)) {
            if (!Array.isArray(list)) { nf[k] = list; continue }
            const keep = list.filter((i) => { const hit = qs.some((q) => String(i?.name ?? "").toLowerCase().includes(q)); if (hit) removed.push(i.name); return !hit })
            if (keep.length) nf[k] = keep
          }
          return nf
        }).filter((f: Record<string, unknown>) => Object.keys(f).length)
        if (!t.flexible_spec.length) delete t.flexible_spec
        if (!removed.length) throw new Error(`No encontré intereses que coincidan con: ${a.quitar_intereses.join(", ")}.`)
      }
      if (a.edad_min != null) t.age_min = a.edad_min
      if (a.edad_max != null) t.age_max = a.edad_max
      if (a.genero) { if (a.genero === "todos") delete t.genders; else t.genders = [a.genero === "hombres" ? 1 : 2] }
      if (a.ubicacion_pin || a.ciudades?.length || a.paises?.length) {
        t.geo_locations = a.ubicacion_pin
          ? { custom_locations: [{ latitude: a.ubicacion_pin.lat, longitude: a.ubicacion_pin.lng, radius: a.ubicacion_pin.radio_km, distance_unit: "kilometer", ...(a.ubicacion_pin.nombre ? { name: a.ubicacion_pin.nombre } : {}) }] }
          : a.ciudades?.length ? { cities: a.ciudades.map((x) => ({ key: x.key, radius: x.radio_km ?? 25, distance_unit: "kilometer" })) }
          : { countries: a.paises }
      }
      if (a.advantage != null) t.targeting_automation = { ...(t.targeting_automation ?? {}), advantage_audience: a.advantage ? 1 : 0 }
      if (a.agregar_intereses?.length) {
        const spec = (t.flexible_spec ?? []) as Record<string, any[]>[]
        const first = spec[0] ?? {}
        const have = new Set((first.interests ?? []).map((i) => i.id))
        first.interests = [...(first.interests ?? []), ...a.agregar_intereses.filter((i) => !have.has(i.id))]
        t.flexible_spec = [first, ...spec.slice(1)]
      }
      const ids = (l?: any[]) => (l ?? []).map((x) => String(x.id))
      if (a.quitar_publicos?.length) {
        const q = new Set(a.quitar_publicos)
        t.custom_audiences = (t.custom_audiences ?? []).filter((x: any) => !q.has(String(x.id)))
        t.excluded_custom_audiences = (t.excluded_custom_audiences ?? []).filter((x: any) => !q.has(String(x.id)))
      }
      if (a.incluir_publicos?.length) t.custom_audiences = [...(t.custom_audiences ?? []), ...a.incluir_publicos.filter((id) => !ids(t.custom_audiences).includes(id)).map((id) => ({ id }))]
      if (a.excluir_publicos?.length) t.excluded_custom_audiences = [...(t.excluded_custom_audiences ?? []), ...a.excluir_publicos.filter((id) => !ids(t.excluded_custom_audiences).includes(id)).map((id) => ({ id }))]
      for (const k of ["custom_audiences", "excluded_custom_audiences"]) if (Array.isArray(t[k]) && !t[k].length) delete t[k]
      if (a.ubicaciones) applyPlacements(t, a.ubicaciones)
      const desc = `Conjunto "${o.name}" [${o.id}]\nAntes: ${describeTargeting(targeting ?? {})}\nDespués: ${describeTargeting(t)}${removed.length ? `\nIntereses quitados: ${[...new Set(removed)].join(", ")}` : ""}`
      if (!a.confirmar) return text(`Cambiaría en ${c.name}:\n${desc}\n\nSi el conjunto está activo, reinicia su fase de aprendizaje.${confirmHint}`)
      await post(o.id, { targeting: JSON.stringify(t) })
      await log(c, profileId, `Segmentación editada: ${desc}`)
      return text(`✅ Segmentación actualizada en Meta.\n${desc}`)
    },
  )

  server.registerTool(
    "meta_buscar_ubicacion",
    {
      title: "Meta: buscar ubicación",
      description: "Busca ciudades, estados o códigos postales por nombre y regresa la clave (key) que Meta usa, para meta_crear_conjunto.ciudades.",
      inputSchema: z.object({ q: z.string().min(2), tipo: z.enum(["ciudad", "estado", "codigo_postal", "pais"]).default("ciudad"), pais: z.string().length(2).optional().describe("Filtrar por país, ej. US, MX") }),
    },
    async ({ q, tipo, pais }, ctx: ToolCtx) => {
      await requireMetaUser(ctx)
      const lt = { ciudad: "city", estado: "region", codigo_postal: "zip", pais: "country" }[tipo]
      const r = await get<{ data: { key: string; name: string; type: string; region?: string; country_code?: string; country_name?: string }[] }>("search", { type: "adgeolocation", location_types: JSON.stringify([lt]), q, limit: "10" })
      const rows = r.data.filter((x) => !pais || x.country_code === pais.toUpperCase())
      if (!rows.length) return text(`Sin resultados para "${q}".`)
      return text(rows.map((x) => `- ${x.name}${x.region ? `, ${x.region}` : ""}${x.country_code ? ` (${x.country_code})` : ""} · ${x.type} · key ${x.key}`).join("\n"))
    },
  )

  server.registerTool(
    "meta_activos_cuenta",
    {
      title: "Meta: páginas, Instagram, pixeles y formularios",
      description: "Lista lo que se necesita para crear anuncios en la cuenta del proyecto: páginas de Facebook (con su cuenta de Instagram), pixeles y formularios instantáneos. Úsalo antes de meta_crear_conjunto / meta_crear_anuncio. Requiere permiso de Meta por MCP (persona y proyecto).",
      inputSchema: z.object({ proyecto: z.string() }),
    },
    async ({ proyecto }, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(proyecto)
      await requireMetaAccess(profileId, c, "read")
      const [pages, pixels] = await Promise.all([
        get<{ data: { id: string; name: string; instagram_business_account?: { id: string; username?: string } }[] }>(`act_${c.account}/promote_pages`, { fields: "id,name,instagram_business_account{id,username}", limit: "50" }).catch(() => ({ data: [] })),
        get<{ data: { id: string; name: string }[] }>(`act_${c.account}/adspixels`, { fields: "id,name", limit: "50" }).catch(() => ({ data: [] })),
      ])
      const lines = [`${c.name} · act_${c.account}`, "\nPáginas:"]
      for (const p of pages.data) {
        lines.push(`- ${p.name} [page_id ${p.id}]${p.instagram_business_account ? ` · Instagram @${p.instagram_business_account.username ?? ""} [instagram_id ${p.instagram_business_account.id}]` : " · sin Instagram vinculado"}`)
        const forms = await get<{ data: { id: string; name: string; status: string }[] }>(`${p.id}/leadgen_forms`, { fields: "id,name,status", limit: "25" }).catch(() => null)
        for (const f of forms?.data ?? []) if (f.status === "ACTIVE") lines.push(`   · formulario "${f.name}" [form_id ${f.id}]`)
      }
      if (!pages.data.length) lines.push("- (ninguna — revisa que el usuario del sistema tenga acceso a la página)")
      lines.push("\nPixeles:", ...(pixels.data.length ? pixels.data.map((p) => `- ${p.name} [pixel_id ${p.id}]`) : ["- (ninguno)"]))
      return text(lines.join("\n"))
    },
  )

  server.registerTool(
    "creativos_listos",
    {
      title: "Creativos del Creative Tracker",
      description: "Creativos (versión vigente) de un proyecto con su asset_id, concepto, tipo, estado con el cliente y si ya están vinculados a un anuncio de Meta. Para elegir qué subir con meta_crear_anuncio.",
      inputSchema: z.object({ proyecto: z.string(), concepto: z.string().optional() }),
    },
    async ({ proyecto, concepto }, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(proyecto)
      await requireMetaAccess(profileId, c, "read")
      const { data } = await db().from("creative_assets")
        .select("id, file_type, format, client_status, revises_asset_id, created_at, concept:creative_concepts(name), links:creative_asset_meta_ads(meta_ad_id)")
        .eq("project_id", c.projectId).order("created_at", { ascending: false }).limit(200)
      const rows = (data ?? []) as unknown as { id: string; file_type: string | null; format: string | null; client_status: string | null; revises_asset_id: string | null; import_status: string | null; concept: { name: string | null } | null; links: { meta_ad_id: string }[] }[]
      // Importaciones desde Drive sin terminar (migración 141; si falta, no hay).
      const { data: imp } = await db().from("creative_assets").select("id, import_status").eq("project_id", c.projectId).not("import_status", "is", null)
      const importState = new Map((imp ?? []).map((r) => [r.id as string, r.import_status as string]))
      for (const r of rows) r.import_status = importState.get(r.id) ?? null
      const replaced = new Set(rows.map((r) => r.revises_asset_id).filter(Boolean))
      const current = rows.filter((r) => !replaced.has(r.id) && (!concepto || (r.concept?.name ?? "").toLowerCase().includes(concepto.toLowerCase())))
      if (!current.length) return text("No hay creativos que coincidan.")
      const st: Record<string, string> = { approved: "aprobado", changes_requested: "cambios pedidos", pending_review: "pendiente del cliente" }
      return text(current.map((r) => `- [asset_id ${r.id}] ${r.concept?.name ?? "Sin concepto"} · ${r.file_type ?? "?"}${r.format ? ` ${r.format}` : ""} · ${st[r.client_status ?? ""] ?? "borrador"}${r.links?.length ? ` · ya en Meta (${r.links.length})` : ""}${r.import_status === "error" ? " · ⚠️ falló la importación desde Drive (no se puede usar)" : r.import_status ? " · ⏳ importándose desde Drive (aún no se puede usar)" : ""}`).join("\n"))
    },
  )

  server.registerTool(
    "meta_crear_campana",
    {
      title: "Meta: crear campaña",
      description: "Crea una campaña PAUSADA. Con presupuesto_diario = CBO (presupuesto en la campaña); sin él = ABO (presupuesto en cada conjunto). Inmobiliarias, empleo o crédito deben usar categoria_especial. Sin confirmar: true solo muestra el plan.",
      inputSchema: z.object({
        proyecto: z.string(),
        nombre: z.string().min(3).describe("Con la convención, ej. CLIENTE | LÍNEA | PRUEBA"),
        objetivo: z.enum(["leads", "mensajes", "trafico", "ventas", "interaccion", "reconocimiento"]),
        presupuesto_diario: z.number().positive().optional().describe("En la moneda de la cuenta; solo para CBO"),
        categoria_especial: z.enum(["ninguna", "vivienda", "empleo", "credito"]).default("ninguna"),
        confirmar: z.boolean().default(false),
      }),
    },
    async ({ proyecto, nombre, objetivo, presupuesto_diario, categoria_especial, confirmar }, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(proyecto)
      await requireMetaAccess(profileId, c, "write")
      const cat = { ninguna: [], vivienda: ["HOUSING"], empleo: ["EMPLOYMENT"], credito: ["CREDIT"] }[categoria_especial]
      const desc = `Campaña "${nombre}" · objetivo ${objetivo} · ${presupuesto_diario ? `CBO ${presupuesto_diario} ${c.currency}/día` : "ABO (presupuesto en conjuntos)"}${cat.length ? ` · categoría especial ${categoria_especial}` : ""} · PAUSADA`
      if (!confirmar) return text(`Crearía en ${c.name}:\n- ${desc}${confirmHint}`)
      const body: Record<string, string> = { name: nombre, objective: OBJECTIVES[objetivo as Objetivo], status: "PAUSED", special_ad_categories: JSON.stringify(cat) }
      if (presupuesto_diario) { body.daily_budget = toMinor(presupuesto_diario); body.bid_strategy = "LOWEST_COST_WITHOUT_CAP" }
      const r = await postRetry(`act_${c.account}/campaigns`, body)
      await log(c, profileId, `Campaña creada (pausada): ${desc} · id ${r.id}`)
      return text(`✅ Campaña creada pausada [campaign_id ${r.id}]. Siguiente: meta_crear_conjunto.`)
    },
  )

  server.registerTool(
    "meta_crear_conjunto",
    {
      title: "Meta: crear conjunto",
      description: "Crea un conjunto PAUSADO en una campaña. La optimización sale del objetivo de la campaña: leads (formulario instantáneo con page_id, o sitio con pixel_id), mensajes (whatsapp/messenger/instagram con page_id), trafico (clics), ventas (pixel_id), interaccion, reconocimiento. Audiencia amplia por defecto (país + edad). Presupuesto solo si la campaña es ABO. Sin confirmar: true solo muestra el plan.",
      inputSchema: z.object({
        proyecto: z.string(),
        campana_id: z.string(),
        nombre: z.string().min(3),
        presupuesto_diario: z.number().positive().optional().describe("Solo si la campaña es ABO"),
        paises: z.array(z.string().length(2)).default(["MX"]).describe("Códigos ISO, ej. MX, US"),
        ciudades: z.array(z.object({ key: z.string(), radio_km: z.number().optional() })).optional().describe("Claves de ciudad (de meta_buscar_ubicacion); reemplaza a paises"),
        ubicacion_pin: z.object({ lat: z.number(), lng: z.number(), radio_km: z.number().min(1).max(80), nombre: z.string().optional() }).optional().describe("Radio alrededor de un punto (p. ej. el club); reemplaza a paises/ciudades"),
        ubicaciones: z.array(z.enum(["automaticas", ...PLACEMENT_KEYS])).optional().describe("Ubicaciones manuales (p. ej. instagram_feed, instagram_reels, instagram_stories) o ['automaticas']. Por defecto automáticas"),
        copiar_segmentacion_de: z.string().optional().describe("adset_id de otro conjunto de la cuenta: copia su segmentación completa (ubicación, edad, intereses) e ignora paises/ciudades/pin/edad"),
        edad_min: z.number().min(18).max(65).default(18),
        edad_max: z.number().min(18).max(65).default(65),
        destino: z.enum(["formulario", "sitio", "whatsapp", "messenger", "instagram"]).optional().describe("Para leads: formulario|sitio. Para mensajes: whatsapp|messenger|instagram"),
        page_id: z.string().optional(),
        pixel_id: z.string().optional(),
        evento_pixel: z.enum(["LEAD", "PURCHASE", "COMPLETE_REGISTRATION", "SCHEDULE", "CONTACT"]).optional(),
        confirmar: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(a.proyecto)
      await requireMetaAccess(profileId, c, "write")
      const camp = await own(c, a.campana_id)
      if (camp.kind !== "campaña") throw new Error("campana_id no es una campaña.")
      const { objective } = await get<{ objective: string }>(camp.id, { fields: "objective" })
      const cbo = !!(camp.daily_budget || camp.lifetime_budget)
      if (cbo && a.presupuesto_diario) throw new Error("La campaña es CBO: el presupuesto vive en la campaña; quita presupuesto_diario.")
      if (!cbo && !a.presupuesto_diario) throw new Error("La campaña es ABO: indica presupuesto_diario para el conjunto.")

      const body: Record<string, string> = { name: a.nombre, campaign_id: camp.id, status: "PAUSED", billing_event: "IMPRESSIONS", start_time: new Date().toISOString() }
      let opt = ""
      if (objective === "OUTCOME_LEADS") {
        if (a.destino === "sitio") {
          if (!a.pixel_id) throw new Error("Leads en sitio requiere pixel_id (meta_activos_cuenta).")
          opt = "OFFSITE_CONVERSIONS"; body.promoted_object = JSON.stringify({ pixel_id: a.pixel_id, custom_event_type: a.evento_pixel ?? "LEAD" })
        } else {
          if (!a.page_id) throw new Error("Leads con formulario requiere page_id (meta_activos_cuenta).")
          opt = "LEAD_GENERATION"; body.destination_type = "ON_AD"; body.promoted_object = JSON.stringify({ page_id: a.page_id })
        }
      } else if (objective === "OUTCOME_ENGAGEMENT" && a.destino && ["whatsapp", "messenger", "instagram"].includes(a.destino)) {
        if (!a.page_id) throw new Error("Mensajes requiere page_id.")
        opt = "CONVERSATIONS"; body.destination_type = { whatsapp: "WHATSAPP", messenger: "MESSENGER", instagram: "INSTAGRAM_DIRECT" }[a.destino as "whatsapp"]
        body.promoted_object = JSON.stringify({ page_id: a.page_id })
      } else if (objective === "OUTCOME_SALES") {
        if (!a.pixel_id) throw new Error("Ventas requiere pixel_id.")
        opt = "OFFSITE_CONVERSIONS"; body.promoted_object = JSON.stringify({ pixel_id: a.pixel_id, custom_event_type: a.evento_pixel ?? "PURCHASE" })
      } else if (objective === "OUTCOME_TRAFFIC") { opt = "LINK_CLICKS" }
      else if (objective === "OUTCOME_AWARENESS") { opt = "REACH" }
      else { opt = "POST_ENGAGEMENT" }
      body.optimization_goal = opt
      const geo = a.ubicacion_pin
        ? { custom_locations: [{ latitude: a.ubicacion_pin.lat, longitude: a.ubicacion_pin.lng, radius: a.ubicacion_pin.radio_km, distance_unit: "kilometer", ...(a.ubicacion_pin.nombre ? { name: a.ubicacion_pin.nombre } : {}) }] }
        : a.ciudades?.length
        ? { cities: a.ciudades.map((x) => ({ key: x.key, radius: x.radio_km ?? 25, distance_unit: "kilometer" })) }
        : { countries: a.paises }
      let whereLabel = a.ubicacion_pin ? `${a.ubicacion_pin.radio_km} km alrededor de ${a.ubicacion_pin.nombre ?? `${a.ubicacion_pin.lat},${a.ubicacion_pin.lng}`}` : a.ciudades?.length ? `${a.ciudades.length} ciudad(es)` : a.paises.join(", ")
      let ageLabel = `${a.edad_min}-${a.edad_max} años · audiencia Advantage+`
      if (a.copiar_segmentacion_de) {
        const src = await own(c, a.copiar_segmentacion_de)
        if (src.kind !== "conjunto") throw new Error("copiar_segmentacion_de debe ser un conjunto.")
        const { targeting } = await get<{ targeting: Record<string, unknown> }>(src.id, { fields: "targeting" })
        body.targeting = JSON.stringify(a.ubicaciones ? applyPlacements(targeting, a.ubicaciones) : targeting)
        whereLabel = `segmentación copiada de "${src.name}" (${describeTargeting(targeting)})`; ageLabel = ""
      } else {
        body.targeting = JSON.stringify(applyPlacements({ geo_locations: geo, age_min: a.edad_min, age_max: a.edad_max, targeting_automation: { advantage_audience: 1 } }, a.ubicaciones ?? ["automaticas"]))
        if (a.ubicaciones && !a.ubicaciones.includes("automaticas")) ageLabel += ` · ${describePlacements(JSON.parse(body.targeting))}`
      }
      if (a.presupuesto_diario) { body.daily_budget = toMinor(a.presupuesto_diario); body.bid_strategy = "LOWEST_COST_WITHOUT_CAP" }

      const desc = `Conjunto "${a.nombre}" en "${camp.name}" · optimiza ${opt}${a.destino ? ` (${a.destino})` : ""} · ${whereLabel}${ageLabel ? ` · ${ageLabel}` : ""} · ${a.presupuesto_diario ? `${a.presupuesto_diario} ${c.currency}/día` : "presupuesto de la campaña (CBO)"} · PAUSADO`
      if (!a.confirmar) return text(`Crearía en ${c.name}:\n- ${desc}${confirmHint}`)
      const r = await post(`act_${c.account}/adsets`, body)
      await log(c, profileId, `Conjunto creado (pausado): ${desc} · id ${r.id}`)
      return text(`✅ Conjunto creado pausado [adset_id ${r.id}]. Siguiente: meta_crear_anuncio.`)
    },
  )

  server.registerTool(
    "meta_crear_anuncio",
    {
      title: "Meta: crear anuncio",
      description: "Crea un anuncio PAUSADO en un conjunto usando un creativo del Creative Tracker (asset_id de creativos_listos): sube la imagen o el video a Meta, arma el creativo con texto, título, CTA y destino, y vincula el anuncio a su concepto en el dashboard. Para leads con formulario pasa form_id; para sitio, url. Con asset_id_vertical (imagen 9:16) queda UN solo anuncio que usa asset_id en feed y la vertical en Stories y Reels. Sin confirmar: true solo muestra el plan.",
      inputSchema: z.object({
        proyecto: z.string(),
        conjunto_id: z.string(),
        asset_id: z.string(),
        asset_id_vertical: z.string().optional().describe("Opcional, solo imágenes con destino a sitio (url): versión 9:16 del mismo estático. Queda UN anuncio: asset_id se muestra en feed y esta en Stories y Reels (personalización por ubicación). Ambos deben ser imágenes del Creative Tracker de este proyecto"),
        nombre: z.string().min(3),
        page_id: z.string(),
        instagram_id: z.string().optional(),
        texto: z.string().min(1).describe("Texto principal"),
        titulo: z.string().optional(),
        cta: z.enum(CTAS).optional().describe("En conjuntos de mensajes se pone solo según el destino (Instagram → INSTAGRAM_MESSAGE, Messenger → MESSAGE_PAGE, WhatsApp → WHATSAPP_MESSAGE); omítelo. Fuera de mensajes, default LEARN_MORE."),
        url: z.string().url().optional().describe("Destino (sitio). Requerido salvo formulario o mensajes"),
        form_id: z.string().optional().describe("Formulario instantáneo (leads)"),
        saludo: z.string().max(300).optional().describe("Anuncios de mensajes: primer mensaje que ve la persona"),
        preguntas: z.array(z.object({ pregunta: z.string().max(80), respuesta: z.string().max(300).optional() })).max(4).optional().describe("Anuncios de mensajes: opciones que puede tocar (máx. 4) y respuesta automática opcional"),
        confirmar: z.boolean().default(false),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const profileId = await requireMetaUser(ctx)
      const c = await client(a.proyecto)
      await requireMetaAccess(profileId, c, "write")
      const set = await own(c, a.conjunto_id)
      if (set.kind !== "conjunto") throw new Error("conjunto_id no es un conjunto.")
      const { data: asset } = await db().from("creative_assets").select("id, project_id, file_type, file_path, thumbnail_path, asset_url, concept:creative_concepts(name)").eq("id", a.asset_id).single()
      if (!asset || asset.project_id !== c.projectId) throw new Error("Ese asset no es de este proyecto.")
      const { data: imp } = await db().from("creative_assets").select("import_status").eq("id", a.asset_id).maybeSingle()
      if (imp?.import_status) throw new Error(imp.import_status === "error" ? "Ese asset falló al importarse desde Google Drive; reinténtalo en el Creative Tracker." : "Ese asset todavía se está importando desde Google Drive. Revisa con estado_importacion_drive y vuelve a intentar cuando termine.")
      const fileUrl = asset.file_path ? ASSET_BASE + asset.file_path : asset.asset_url
      if (!fileUrl) throw new Error("El asset no tiene archivo.")
      const isVideo = asset.file_type === "video" || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(fileUrl)
      const thumbUrl = asset.thumbnail_path ? ASSET_BASE + asset.thumbnail_path : null
      // CTA según el destino del conjunto (bloquea si el pedido no corresponde).
      const forcedCta = await ctaForAdset(set.id, a.cta ?? null)
      const ctaType = forcedCta?.type ?? a.cta ?? "LEARN_MORE"
      const messaging = !!forcedCta
      if (!a.form_id && !messaging && !a.url) throw new Error("Falta url (o form_id para formulario instantáneo).")
      const concept = (asset.concept as unknown as { name: string | null } | null)?.name ?? "sin concepto"

      // Versión vertical (personalización por ubicación).
      let verticalUrl: string | null = null
      if (a.asset_id_vertical) {
        if (a.asset_id_vertical === a.asset_id) throw new Error("asset_id_vertical debe ser otro creativo (la versión 9:16).")
        if (isVideo) throw new Error("La versión vertical por ubicación por ahora solo está disponible para imágenes.")
        if (messaging || a.form_id) throw new Error("La versión vertical por ubicación por ahora solo funciona con destino a sitio (url), no con formulario ni mensajes. Crea el anuncio sin asset_id_vertical y cambia la imagen de Stories/Reels en Ads Manager.")
        if (a.saludo || a.preguntas?.length) throw new Error("saludo/preguntas no aplican con asset_id_vertical.")
        const { data: v } = await db().from("creative_assets").select("id, project_id, file_type, file_path, asset_url, import_status").eq("id", a.asset_id_vertical).single()
        if (!v || v.project_id !== c.projectId) throw new Error("El asset vertical no es de este proyecto.")
        if (v.import_status) throw new Error("El asset vertical todavía no termina de importarse desde Google Drive (o falló).")
        verticalUrl = v.file_path ? ASSET_BASE + v.file_path : v.asset_url
        if (!verticalUrl) throw new Error("El asset vertical no tiene archivo.")
        if (v.file_type === "video" || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(verticalUrl)) throw new Error("El asset vertical es un video; debe ser imagen.")
      }

      const desc = `Anuncio "${a.nombre}" en "${set.name}" · ${isVideo ? "video" : "imagen"} del concepto "${concept}" ${verticalUrl ? ` + versión 9:16 [${a.asset_id_vertical}] para Stories y Reels (un solo anuncio)` : ""} · CTA ${ctaType}${forcedCta ? " (según el destino del conjunto)" : ""}${a.form_id ? " · formulario" : a.url ? ` · ${a.url}` : ""} · PAUSADO\n  Texto: ${a.texto.slice(0, 160)}${a.texto.length > 160 ? "…" : ""}${a.titulo ? `\n  Título: ${a.titulo}` : ""}`
      if (!a.confirmar) return text(`Crearía en ${c.name}:\n- ${desc}${confirmHint}`)

      const act = `act_${c.account}`
      // Imagen: se sube por bytes y se usa su hash. Video: Meta lo descarga de la URL.
      async function imageHash(url: string): Promise<string> {
        const buf = Buffer.from(await (await fetch(url)).arrayBuffer())
        const r = await post(`${act}/adimages`, { bytes: buf.toString("base64") }) as { images?: Record<string, { hash: string }> }
        const h = Object.values(r.images ?? {})[0]?.hash
        if (!h) throw new Error("Meta no regresó el hash de la imagen")
        return h
      }
      const cta: Record<string, unknown> = forcedCta
        ? { type: forcedCta.type, value: { ...forcedCta.value } }
        : { type: ctaType, value: a.form_id ? { lead_gen_form_id: a.form_id } : a.url ? { link: a.url } : {} }
      const spec: Record<string, unknown> = { page_id: a.page_id, ...(a.instagram_id ? { instagram_user_id: a.instagram_id } : {}) }
      let assetFeed: Record<string, unknown> | null = null
      if (isVideo) {
        const v = await post(`${act}/advideos`, { file_url: fileUrl, name: a.nombre }) as { id: string }
        // Esperar a que Meta procese el video (máx. ~90 s) para tener miniatura.
        let picture: string | null = null
        for (let i = 0; i < 18; i++) {
          const st = await get<{ status?: { video_status?: string }; picture?: string }>(v.id, { fields: "status,picture" }).catch(() => null)
          if (st?.status?.video_status === "ready") { picture = st.picture ?? null; break }
          if (st?.status?.video_status === "error") throw new Error("Meta no pudo procesar el video")
          await new Promise((r) => setTimeout(r, 5000))
        }
        const video_data: Record<string, unknown> = { video_id: v.id, message: a.texto, call_to_action: cta, ...(a.titulo ? { title: a.titulo } : {}) }
        if (thumbUrl) video_data.image_hash = await imageHash(thumbUrl)
        else if (picture) video_data.image_url = picture
        else throw new Error("El video sigue procesándose en Meta; intenta de nuevo en un minuto.")
        if (a.saludo || a.preguntas?.length) video_data.page_welcome_message = welcomeJson(null, a.saludo, a.preguntas)
        spec.video_data = video_data
      } else if (verticalUrl) {
        const [feedHash, vertHash] = [await imageHash(fileUrl), await imageHash(verticalUrl)]
        assetFeed = {
          images: [{ hash: feedHash, adlabels: [{ name: "am_feed" }] }, { hash: vertHash, adlabels: [{ name: "am_vertical" }] }],
          bodies: [{ text: a.texto }],
          ...(a.titulo ? { titles: [{ text: a.titulo }] } : {}),
          link_urls: [{ website_url: a.url }],
          call_to_action_types: [ctaType],
          ad_formats: ["SINGLE_IMAGE"],
          asset_customization_rules: [
            { customization_spec: VERTICAL_RULE, image_label: { name: "am_vertical" }, priority: 1 },
            { customization_spec: FEED_RULE, image_label: { name: "am_feed" }, priority: 2 },
          ],
          optimization_type: "PLACEMENT",
        }
      } else {
        spec.link_data = { image_hash: await imageHash(fileUrl), message: a.texto, ...(a.titulo ? { name: a.titulo } : {}), link: forcedCta?.value.link ?? a.url ?? `https://facebook.com/${a.page_id}`, call_to_action: cta,
          ...(a.saludo || a.preguntas?.length ? { page_welcome_message: welcomeJson(null, a.saludo, a.preguntas) } : {}) }
      }
      const creative = await post(`${act}/adcreatives`, { name: a.nombre, object_story_spec: JSON.stringify(spec), ...(assetFeed ? { asset_feed_spec: JSON.stringify(assetFeed) } : {}) }) as { id: string }
      const ad = await post(`${act}/ads`, { name: a.nombre, adset_id: set.id, creative: JSON.stringify({ creative_id: creative.id }), status: "PAUSED" }) as { id: string }
      await db().from("creative_asset_meta_ads").insert({ creative_asset_id: asset.id, project_id: c.projectId, meta_ad_id: ad.id, linked_by: profileId })
      if (a.asset_id_vertical) await db().from("creative_asset_meta_ads").insert({ creative_asset_id: a.asset_id_vertical, project_id: c.projectId, meta_ad_id: ad.id, linked_by: profileId }).then(() => {}, () => {})
      await log(c, profileId, `Anuncio creado (pausado): ${desc} · id ${ad.id}`)
      // Releer: Meta puede aceptar el anuncio y aun así reportar problemas.
      const issues = await deliveryCheck(ad.id)
      return text(`✅ Anuncio creado pausado [ad_id ${ad.id}] · CTA ${ctaType} y vinculado al concepto "${concept}". Revísalo en Ads Manager y actívalo (campaña, conjunto y anuncio) con meta_cambiar_estado.${issues}`)
    },
  )
}

