import { z } from "zod"
import type { McpServer, AuthInfo } from "@modelcontextprotocol/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { requireAdmin, findLead } from "@/lib/mcp/quote-tools"
import { DEAL_STAGES, dealValue, isClosed, type DealStage, type GhlOpp } from "@/lib/sales/core"
import { listOpportunities } from "@/lib/sales/ghl"
import { createDeal, dealFromQuote, dealTitle, isLive, pushDeal, saveDeal, stageLabel, syncSales, type Deal } from "@/lib/sales/sync"
import type { QuoteLead } from "@/lib/quotes/core"

// Ventas unificadas desde Claude (solo admin). Ver roadmap/ventas-unificadas.md.

interface ToolCtx { http?: { authInfo?: AuthInfo } }
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const money = (n: number | null) => (n == null ? "sin monto" : `$${Number(n).toLocaleString("es-MX")}`)
const STAGE_ENUM = DEAL_STAGES.map((s) => s.key) as [DealStage, ...DealStage[]]
const LOAD = { actor: "persona" as const, via: "mcp" }

export function registerSalesTools(server: McpServer) {
  server.registerTool("ventas", {
    title: "Ventas por etapa",
    description: "Lista las ventas (una ficha por venta) por etapa, con monto y si ya están reflejadas en GHL. Solo admin.",
    inputSchema: z.object({ cerradas: z.boolean().default(false).describe("Incluir ganadas y perdidas") }),
  }, async ({ cerradas }, ctx: ToolCtx) => {
    await requireAdmin(ctx)
    const db = createAdminClient()
    const { data, error } = await db.from("sales_deals").select("*").order("stage_changed_at", { ascending: false }).limit(1000)
    if (error) throw new Error(error.message)
    const deals = (data ?? []) as Deal[]
    const out = [(await isLive(db)) ? "Espejo con GHL: activo" : "Espejo con GHL: apagado (falta la carga inicial)"]
    for (const s of DEAL_STAGES) {
      const items = deals.filter((d) => d.stage === s.key && (cerradas || !isClosed(d.stage)))
      if (items.length) out.push(`\n${s.label} (${items.length}):`, ...items.map((d) => `- ${dealTitle(d)}${d.company ? ` · ${d.name}` : ""} · ${money(d.value)}${d.ghl_opportunity_id ? "" : " · no está en GHL"}`))
    }
    return text(out.join("\n"))
  })

  server.registerTool("cargar_ventas", {
    title: "Carga inicial de ventas",
    description: "Crea las fichas de venta con la etapa ya decidida por el dueño, liga sus cotizaciones y las refleja en GHL. Se puede llamar por partes y repetir (no duplica). terminar: true importa el resto de GHL y enciende el espejo automático: solo al final. Sin confirmar: true muestra lo que haría.",
    inputSchema: z.object({
      ventas: z.array(z.object({
        cotizaciones: z.array(z.string().min(1)).default([]).describe("Negocio o contacto de cada cotización de esta venta"),
        oportunidad: z.string().optional().describe("Id de la oportunidad en GHL"),
        contacto: z.string().optional().describe("Id del contacto en GHL, si no hay oportunidad"),
        negocio: z.string().optional(),
        etapa: z.enum(STAGE_ENUM),
      })).max(15).default([]),
      terminar: z.boolean().default(false),
      confirmar: z.boolean().default(false),
    }),
  }, async ({ ventas, terminar, confirmar }, ctx: ToolCtx) => {
    await requireAdmin(ctx)
    const db = createAdminClient()
    const opps = await listOpportunities()
    // Primero se resuelve todo: si un nombre no se encuentra, no se escribe nada.
    const plan: { quotes: QuoteLead[]; opp?: GhlOpp; row: (typeof ventas)[number]; value: number | null }[] = []
    for (const row of ventas) {
      const quotes: QuoteLead[] = []
      for (const q of row.cotizaciones) quotes.push(await findLead(q))
      const opp = opps.find((o) => o.id === row.oportunidad)
      if (row.oportunidad && !opp) throw new Error(`No existe la oportunidad ${row.oportunidad} en el pipeline.`)
      if (!quotes.length && !opp) throw new Error("Cada venta necesita una cotización o una oportunidad.")
      plan.push({ quotes, opp, row, value: dealValue(quotes) ?? (Number(opp?.monetaryValue ?? 0) || null) })
    }
    const describe = (p: (typeof plan)[number]) => `${p.row.negocio || p.quotes[0]?.company || p.quotes[0]?.name || p.opp?.contact?.name} · ${stageLabel(p.row.etapa)} · ${money(p.value)} · ${p.quotes.length} cotización(es) · ${p.opp ? "actualiza GHL" : "se crea en GHL"}`
    if (!confirmar) return text([...plan.map((p) => `- ${describe(p)}`), terminar ? "- Importaría el resto de GHL y encendería el espejo." : "", "\nNo se cambió nada. Con confirmar: true se aplica."].filter(Boolean).join("\n"))

    const out: string[] = []
    for (const p of plan) {
      try {
        const linked = p.quotes.find((q) => q.deal_id)?.deal_id
        const existing = linked
          ? await db.from("sales_deals").select("*").eq("id", linked).maybeSingle()
          : p.opp ? await db.from("sales_deals").select("*").eq("ghl_opportunity_id", p.opp.id).maybeSingle() : { data: null, error: null }
        if (existing.error) throw new Error(existing.error.message)
        const ids = { ghl_opportunity_id: p.opp?.id, ghl_contact_id: p.opp?.contactId ?? p.row.contacto }
        const q = p.quotes[0]
        let deal = existing.data as Deal | null
        deal = deal
          ? await saveDeal(db, deal, { stage: p.row.etapa, value: p.value, ...ids }, LOAD)
          : await createDeal(db, {
              ...(q ? dealFromQuote(q) : { name: p.opp?.contact?.name || p.opp?.name || "Sin nombre", company: p.opp?.contact?.companyName || null, phone: p.opp?.contact?.phone ?? null, email: p.opp?.contact?.email ?? null }),
              ...(p.row.negocio ? { company: p.row.negocio } : {}), stage: p.row.etapa, value: p.value, ...ids,
            }, LOAD)
        if (p.quotes.length) {
          const { error } = await db.from("quote_leads").update({ deal_id: deal.id }).in("id", p.quotes.map((x) => x.id))
          if (error) throw new Error(error.message)
        }
        out.push(`${(await pushDeal(db, deal)) ? "✅" : "⚠ guardada, pero no se pudo reflejar en GHL (falta teléfono o correo, o ya está cerrada)"} ${describe(p)}`)
      } catch (e) { out.push(`✖ ${describe(p)}: ${e instanceof Error ? e.message : String(e)}`) }
    }
    if (terminar) {
      if (out.some((l) => l.startsWith("✖"))) out.push("No encendí el espejo: corrige primero los errores.")
      else {
        const { data } = await db.from("sales_deals").select("id").limit(1)
        if (!data?.length) throw new Error("Todavía no hay ventas cargadas.")
        if (!(await isLive(db))) {
          const { error } = await db.from("sales_events").insert({ deal_id: data[0].id, actor: "persona", via: "carga", field: "carga" })
          if (error) throw new Error(error.message)
        }
        const r = await syncSales(db)
        out.push(`Espejo encendido: ${r.nuevas} importadas de GHL, ${r.haciaGhl} enviadas a GHL, ${r.desdeGhl} actualizadas desde GHL, ${r.sinContacto} sin teléfono ni correo.`, ...r.errores.map((e) => `✖ ${e}`))
      }
    }
    return text(out.join("\n"))
  })
}
