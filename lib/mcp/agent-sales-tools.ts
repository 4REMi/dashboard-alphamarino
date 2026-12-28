import { z } from "zod"
import type { McpServer } from "@modelcontextprotocol/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { requireSalesAgent, type AgentToolCtx } from "@/lib/mcp/agent-tools"
import { matches } from "@/lib/inbox/names"
import { DEAL_STAGES, isClosed, ORIGINS, phoneKey } from "@/lib/sales/core"
import { todayMx } from "@/lib/sales/close"
import { enrichDeal, openDeal } from "@/lib/sales/deals"
import { check, type Deal, type Who } from "@/lib/sales/sync"
import { saleTitle, salesToday } from "@/lib/sales/today"

// Ventas para Arturo en el grupo interno: capturar, consultar y recordar.
// Solo un agente con rol `ventas` y solo si todos sus grupos son del equipo.
// Escribe como IA: llena datos y próximo paso, no pisa lo de una persona, y no
// existe forma de cambiar etapa, precio o cierre desde aquí. Sin montos.
// Ver docs/agent-guides/ventas.md.

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const label = (d: Deal) => DEAL_STAGES.find((s) => s.key === d.stage)?.label ?? d.stage
const link = (d: Deal) => {
  const base = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "") || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "")
  return `${base}/ventas?venta=${d.id}`
}
const FIELD: Record<string, string> = {
  company: "negocio", phone: "teléfono", email: "correo", origin: "cómo llegó", referred_by: "quién lo recomendó", giro: "giro", need: "qué necesita", budget: "presupuesto", next_step: "próximo paso", follow_up_at: "fecha",
}
const names = (keys: string[]) => keys.map((k) => FIELD[k] ?? k).join(", ")

const card = (d: Deal) => [
  `${saleTitle(d)} · ${label(d)}`,
  `  venta_id: ${d.id}`,
  ...([["Necesita", d.need], ["Giro", d.giro], ["Presupuesto que dijo", d.budget], ["Teléfono", d.phone], ["Lo recomendó", d.referred_by], ["Próximo paso", d.next_step], ["Fecha", d.follow_up_at]] as const).filter(([, v]) => v).map(([k, v]) => `  ${k}: ${v}`),
  `  Abrir: ${link(d)}`,
].join("\n")

const allDeals = async () => check(await createAdminClient().from("sales_deals").select("*").order("stage_changed_at", { ascending: false }).limit(1000)) as Deal[]
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")

function search(deals: Deal[], q: string): Deal[] {
  const key = phoneKey(q)
  if (key) return deals.filter((d) => phoneKey(d.phone) === key)
  const words = plain(q).split(/\s+/).filter(Boolean)
  return deals.filter((d) => { const hay = plain([d.company, d.name, d.giro, d.referred_by].filter(Boolean).join(" ")); return words.every((w) => hay.includes(w)) })
}

export function registerAgentSalesTools(server: McpServer) {
  server.registerTool("ventas_hoy", {
    title: "Ventas: qué toca hoy (solo agente de ventas)",
    description: "Lo que hoy necesita atención en ventas: a quién contestar, seguimientos de hoy o vencidos, primer contacto, por cotizar. Sin montos. Solo para el agente con rol ventas.",
    inputSchema: z.object({}),
  }, async (_input, ctx: AgentToolCtx) => {
    await requireSalesAgent(ctx)
    return text((await salesToday(createAdminClient(), todayMx(), 10)) ?? "Hoy no hay pendientes en ventas.")
  })

  server.registerTool("buscar_venta", {
    title: "Buscar una venta (solo agente de ventas)",
    description: "Busca ventas por negocio, persona, giro, quien recomendó o teléfono. Devuelve etapa, próximo paso, datos, venta_id y su link. Sin montos. Solo para el agente con rol ventas.",
    inputSchema: z.object({ buscar: z.string().min(2), cerradas: z.boolean().default(false).describe("Incluir ganadas y perdidas") }),
  }, async ({ buscar, cerradas }, ctx: AgentToolCtx) => {
    await requireSalesAgent(ctx)
    const hits = search(await allDeals(), buscar).filter((d) => cerradas || !isClosed(d.stage))
    if (!hits.length) return text(`No hay ventas ${cerradas ? "" : "abiertas "}que coincidan con «${buscar}».`)
    return text([...hits.slice(0, 8).map(card), ...(hits.length > 8 ? [`… y ${hits.length - 8} más: sé más específico.`] : [])].join("\n\n"))
  })

  server.registerTool("guardar_venta", {
    title: "Guardar una venta (solo agente de ventas)",
    description: "Abre una venta nueva o completa una que ya existe (venta_id) con lo que dijo el equipo. Solo datos y próximo paso: no cambia etapa, precio ni cierre. No borra nada ni pisa lo que escribió una persona; te dice qué no cambió. Manda solo lo que se dijo, sin inventar. Para una nueva basta el nombre. Solo para el agente con rol ventas.",
    inputSchema: z.object({
      venta_id: z.string().uuid().optional().describe("La venta a completar (de buscar_venta). Sin esto se abre una nueva."),
      nombre: z.string().trim().min(2).max(120).optional().describe("Persona de contacto. Obligatorio en una venta nueva."),
      negocio: z.string().max(160).optional(),
      telefono: z.string().max(30).optional(),
      correo: z.string().email().optional(),
      como_llego: z.enum(ORIGINS.map((o) => o.key) as [string, ...string[]]).optional(),
      quien_recomendo: z.string().max(160).optional(),
      giro: z.string().max(160).optional(),
      necesidad: z.string().max(1500).optional(),
      presupuesto: z.string().max(160).optional().describe("Lo que dijo que puede gastar, no nuestro precio"),
      proximo_paso: z.string().max(500).optional(),
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Cuándo toca el próximo paso"),
      es_otra: z.boolean().default(false).describe("true solo si el equipo confirmó que no es ninguna de las parecidas"),
    }),
  }, async (i, ctx: AgentToolCtx) => {
    const agent = await requireSalesAgent(ctx)
    const db = createAdminClient()
    const who: Who = { actor: "ia", via: "arturo", profile_id: agent.profileId }
    if (i.telefono && !phoneKey(i.telefono)) throw new Error("El teléfono necesita 10 dígitos.")
    const facts = {
      company: i.negocio, phone: i.telefono, email: i.correo, origin: i.como_llego ?? (i.quien_recomendo ? "recomendacion" : undefined), referred_by: i.quien_recomendo,
      giro: i.giro, need: i.necesidad, budget: i.presupuesto, next_step: i.proximo_paso, follow_up_at: i.fecha,
    }
    let id = i.venta_id, fresh = false
    if (!id) {
      if (!i.nombre) throw new Error("Para una venta nueva falta el nombre de la persona.")
      const key = phoneKey(i.telefono)
      const alike = (await allDeals()).filter((d) => !isClosed(d.stage) && !(key && phoneKey(d.phone) === key) && (matches(i.nombre!, d.name) || (!!i.negocio && matches(i.negocio, d.company))))
      if (alike.length && !i.es_otra) return text(["No guardé nada: ya hay ventas parecidas. Si es una de estas, usa su venta_id; si no, pregunta al equipo y repite con es_otra: true.", ...alike.slice(0, 5).map(card)].join("\n\n"))
      const r = await openDeal(db, { name: i.nombre, phone: i.telefono, email: i.correo, company: i.negocio }, who)
      id = r.deal.id
      fresh = !r.existed
    }
    const { deal, saved, conflicts } = await enrichDeal(db, id, facts, "ia", who)
    return text([
      fresh ? `Venta nueva: ${saleTitle(deal)}.` : `Venta: ${saleTitle(deal)}.${saved.length ? "" : " No había nada nuevo que guardar."}`,
      saved.length ? `Guardado: ${names(saved)}.` : "",
      conflicts.length ? `No cambié (ya tenía otro dato): ${conflicts.map((c) => `${FIELD[c.field] ?? c.field} dice «${c.current}»`).join("; ")}. Se corrige en Ventas.` : "",
      `Abrir: ${link(deal)}`,
    ].filter(Boolean).join("\n"))
  })
}
