import { z } from "zod"
import type { McpServer, AuthInfo } from "@modelcontextprotocol/server"
import { revalidatePath } from "next/cache"
import { createAdminClient } from "@/lib/supabase/admin"
import { can } from "@/lib/permissions"
import { getCaller, resolveOneTask, resolvePerson, type Caller } from "@/lib/mcp/task-tools"

// Banco de SOPs (/sops) desde el MCP: listar, ver, crear, editar, borrar,
// asignar a una tarea real y solicitudes de SOP.
//
// Las server actions de lib/actions/sops.ts usan el cliente con sesión (RLS)
// y el MCP no tiene sesión, así que aquí se usa el cliente admin y cada tool
// repite EXACTAMENTE las reglas del dashboard (ni más ni menos):
// - Ver: SOP público → todos; restringido → admin/subadmin o su autor (RLS sops_select).
// - Crear: admin/subadmin (el botón "Nuevo SOP" de /sops solo sale a ellos).
// - Editar/borrar: admin/subadmin o el autor (canEdit en sops-client + RLS).
// - Asignar SOP a una tarea real: admin/subadmin (assignSopToTask).
//   En plantillas: ops_tarea_plantilla (solo admin).
// - Solicitudes: ver → admin/subadmin todas; los demás las que pidieron o
//   les asignaron. Atender/descartar → admin/subadmin o el asignado.
//   Pedir → permiso request_sops.
// Todo se resuelve por título; borrar pide confirmar.

interface ToolCtx { http?: { authInfo?: AuthInfo } }
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const db = () => createAdminClient()
const fmt = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Mexico_City" }) : "—"

type SopRow = {
  id: string; title: string; description: string | null; doc_url: string | null; video_url: string | null
  category: string | null; tags: string[]; visibility: "public" | "restricted"; author_id: string | null
  created_at: string; updated_at: string; author: { full_name: string } | null
}
const SOP_SELECT = "id, title, description, doc_url, video_url, category, tags, visibility, author_id, created_at, updated_at, author:profiles(full_name)"

const canSee = (s: SopRow, c: Caller) => s.visibility === "public" || c.isManager || s.author_id === c.id
const canEdit = (s: SopRow, c: Caller) => c.isManager || s.author_id === c.id

async function visibleSops(c: Caller): Promise<SopRow[]> {
  const { data, error } = await db().from("sops").select(SOP_SELECT).order("title")
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as SopRow[]).filter((s) => canSee(s, c))
}

// Exacto (sin mayúsculas) gana; si no, parcial. Nunca adivina.
async function findSop(query: string, c: Caller): Promise<SopRow> {
  const rows = await visibleSops(c)
  const q = query.trim().toLowerCase()
  const exact = rows.filter((s) => s.title.trim().toLowerCase() === q)
  if (exact.length === 1) return exact[0]
  const partial = rows.filter((s) => s.title.toLowerCase().includes(q))
  if (partial.length === 1) return partial[0]
  if (!partial.length) throw new Error(`No encontré un SOP "${query}" (o no lo puedes ver). Usa sops_listar para ver los que hay.`)
  throw new Error(`"${query}" coincide con varios SOPs: ${partial.map((s) => s.title).join(", ")}. Sé más específico.`)
}

const isUrl = (v: string) => /^https?:\/\/\S+$/i.test(v.trim())
// "" o "ninguno" quita el valor; undefined lo deja igual.
const NONE = /^(ninguno|ninguna|none|sin|quitar|-)?$/i
function cleanUrl(v: string | undefined, label: string): string | null | undefined {
  if (v === undefined) return undefined
  if (NONE.test(v.trim())) return null
  if (!isUrl(v)) throw new Error(`${label} debe ser un link que empiece con http:// o https://`)
  return v.trim()
}
const cleanText = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null)
const cleanTags = (v: string[] | undefined) => (v === undefined ? undefined : v.map((t) => t.trim()).filter(Boolean))

async function usage(sopId: string) {
  const [{ data: tpl }, { count }] = await Promise.all([
    db().from("task_set_tasks").select("title, task_set:task_sets(name)").eq("sop_id", sopId),
    db().from("tasks").select("id", { count: "exact", head: true }).eq("sop_id", sopId),
  ])
  return { templates: (tpl ?? []) as unknown as { title: string; task_set: { name: string } | null }[], tasks: count ?? 0 }
}

function sopLine(s: SopRow): string {
  const links = [s.doc_url && "📄 doc", s.video_url && "▶ video"].filter(Boolean).join(" · ") || "sin links"
  return `- ${s.title}${s.category ? ` [${s.category}]` : ""}${s.visibility === "restricted" ? " 🔒" : ""} · ${links}`
}

const REQ_STATUS: Record<string, string> = { pending: "pendiente", fulfilled: "atendida", dismissed: "descartada" }
type ReqRow = {
  id: string; status: string; note: string | null; created_at: string
  task_id: string | null; task_set_task_id: string | null; requested_by: string | null; assigned_to: string | null
  requester: { full_name: string } | null; assignee: { full_name: string } | null
  task: { title: string; project: { name: string } | null } | null
  task_set_task: { title: string; task_set: { name: string } | null } | null
}
const REQ_SELECT = `id, status, note, created_at, task_id, task_set_task_id, requested_by, assigned_to,
  requester:profiles!sop_requests_requested_by_fkey(full_name),
  assignee:profiles!sop_requests_assigned_to_fkey(full_name),
  task:tasks(title, project:projects(name)),
  task_set_task:task_set_tasks(title, task_set:task_sets(name))`

const reqTarget = (r: ReqRow) =>
  r.task ? `tarea "${r.task.title}"${r.task.project ? ` (${r.task.project.name})` : ""}`
    : r.task_set_task ? `tarea plantilla "${r.task_set_task.title}"${r.task_set_task.task_set ? ` (set ${r.task_set_task.task_set.name})` : ""}`
      : "sin tarea"

function revalidate(...paths: string[]) {
  for (const p of paths) {
    try { revalidatePath(p) } catch { /* fuera de un render de Next no hace falta */ }
  }
}

export function registerSopTools(server: McpServer) {
  // ── Lectura ────────────────────────────────────────────────────────
  server.registerTool(
    "sops_listar",
    {
      title: "Listar SOPs",
      description: "Lista el banco de SOPs (/sops) que puedes ver: título, categoría, si tiene doc y/o video, 🔒 = restringido. Filtros opcionales: buscar (en título, descripción y tags) y categoria. Para el detalle de uno: sop_detalle.",
      inputSchema: z.object({
        buscar: z.string().optional(),
        categoria: z.string().optional(),
      }),
    },
    async ({ buscar, categoria }, ctx: ToolCtx) => {
      const c = await getCaller(ctx)
      let rows = await visibleSops(c)
      if (categoria?.trim()) {
        const q = categoria.trim().toLowerCase()
        rows = rows.filter((s) => (s.category ?? "").toLowerCase().includes(q) || (/^sin/.test(q) && !s.category))
      }
      if (buscar?.trim()) {
        const q = buscar.trim().toLowerCase()
        rows = rows.filter((s) => [s.title, s.description ?? "", ...(s.tags ?? [])].some((v) => v.toLowerCase().includes(q)))
      }
      if (!rows.length) return text("No hay SOPs que coincidan.")
      const groups = new Map<string, SopRow[]>()
      for (const s of rows) {
        const k = s.category ?? "Sin categoría"
        groups.set(k, [...(groups.get(k) ?? []), s])
      }
      const out = [`${rows.length} SOP${rows.length === 1 ? "" : "s"}:`]
      for (const [k, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        out.push(`\n${k}`)
        list.forEach((s) => out.push(sopLine(s)))
      }
      return text(out.join("\n"))
    },
  )

  server.registerTool(
    "sop_detalle",
    {
      title: "Detalle de un SOP",
      description: "Todo sobre un SOP por título (o parte): descripción, links al documento y al video, categoría, tags, visibilidad, autor, fechas y dónde se usa (tareas plantilla y tareas reales).",
      inputSchema: z.object({ sop: z.string().min(1) }),
    },
    async ({ sop }, ctx: ToolCtx) => {
      const c = await getCaller(ctx)
      const s = await findSop(sop, c)
      const u = await usage(s.id)
      const out = [
        `📘 ${s.title}`,
        s.description ? `\n${s.description}` : "",
        `\nDocumento: ${s.doc_url ?? "—"}`,
        `Video: ${s.video_url ?? "—"}`,
        `Categoría: ${s.category ?? "sin categoría"} · Tags: ${s.tags?.length ? s.tags.join(", ") : "—"}`,
        `Visibilidad: ${s.visibility === "restricted" ? "restringido (solo admin/subadmin y el autor)" : "público (todo el equipo)"}`,
        `Autor: ${s.author?.full_name ?? "—"} · Creado ${fmt(s.created_at)} · Última edición ${fmt(s.updated_at)}`,
        `\nSe usa en ${u.templates.length} tarea${u.templates.length === 1 ? "" : "s"} plantilla${u.templates.length ? ":" : ""}`,
        ...u.templates.map((t) => `- ${t.title}${t.task_set ? ` (set ${t.task_set.name})` : ""}`),
        `Asignado directo a ${u.tasks} tarea${u.tasks === 1 ? "" : "s"} real${u.tasks === 1 ? "" : "es"} (las tareas creadas desde una plantilla lo heredan sin contar aquí).`,
        canEdit(s, c) ? "" : "\n(Puedes verlo pero no editarlo.)",
      ]
      return text(out.filter((l) => l !== "").join("\n"))
    },
  )

  // ── Escritura ──────────────────────────────────────────────────────
  const fields = {
    descripcion: z.string().optional().describe("Vacío la quita"),
    url_documento: z.string().optional().describe("Link (Google Docs, Notion…). \"ninguno\" lo quita"),
    url_video: z.string().optional().describe("Link (YouTube oculto, Loom…). \"ninguno\" lo quita"),
    categoria: z.string().optional().describe("Normalmente el nombre de un tipo de proyecto. \"ninguna\" la quita"),
    tags: z.array(z.string()).optional().describe("Reemplaza los tags actuales; [] los quita"),
    visibilidad: z.enum(["publico", "restringido"]).optional().describe("publico = todo el equipo; restringido = solo admin/subadmin y el autor"),
  }

  server.registerTool(
    "sop_crear",
    {
      title: "Crear un SOP",
      description: "Crea un SOP en el banco (/sops). Pide al menos un link (documento o video): un SOP es una ficha alrededor de un procedimiento que ya existe, no se redacta aquí. El título debe ser único porque las plantillas lo enlazan por título. Para enlazarlo a una tarea plantilla: ops_tarea_plantilla con sop; a una tarea real: sop_asignar. Solo admin/subadmin, como en el dashboard.",
      inputSchema: z.object({ titulo: z.string().min(1), ...fields }),
    },
    async (a, ctx: ToolCtx) => {
      const c = await getCaller(ctx)
      if (!c.isManager) throw new Error("Solo admin o subadmin pueden crear SOPs (igual que en /sops).")
      const doc = cleanUrl(a.url_documento, "url_documento") ?? null
      const video = cleanUrl(a.url_video, "url_video") ?? null
      if (!doc && !video) throw new Error("Falta al menos un link: url_documento o url_video.")
      const title = a.titulo.trim()
      const { data: dup } = await db().from("sops").select("id").ilike("title", title.replace(/[%_\\]/g, "\\$&"))
      if (dup?.length) throw new Error(`Ya existe un SOP llamado "${title}". Usa otro título o edita el existente con sop_editar.`)
      const category = a.categoria !== undefined && NONE.test(a.categoria.trim()) ? null : cleanText(a.categoria) ?? null
      const { error } = await db().from("sops").insert({
        title,
        description: cleanText(a.descripcion) ?? null,
        doc_url: doc,
        video_url: video,
        category,
        tags: cleanTags(a.tags) ?? [],
        visibility: a.visibilidad === "restringido" ? "restricted" : "public",
        author_id: c.id,
      })
      if (error) throw new Error(error.message)
      revalidate("/sops")
      return text(`SOP "${title}" creado${category ? ` en ${category}` : ""}.`)
    },
  )

  server.registerTool(
    "sop_editar",
    {
      title: "Editar un SOP",
      description: "Cambia un SOP existente (por título o parte). Solo cambia lo que mandes. Admin/subadmin o el autor del SOP, como en el dashboard. Cambiar el título no rompe los enlaces (van por id).",
      inputSchema: z.object({ sop: z.string().min(1), nuevo_titulo: z.string().min(1).optional(), ...fields }),
    },
    async (a, ctx: ToolCtx) => {
      const c = await getCaller(ctx)
      const s = await findSop(a.sop, c)
      if (!canEdit(s, c)) throw new Error("Solo admin/subadmin o el autor pueden editar este SOP.")
      const patch: Record<string, unknown> = {}
      if (a.nuevo_titulo !== undefined) {
        const title = a.nuevo_titulo.trim()
        const { data: dup } = await db().from("sops").select("id").ilike("title", title.replace(/[%_\\]/g, "\\$&")).neq("id", s.id)
        if (dup?.length) throw new Error(`Ya existe otro SOP llamado "${title}".`)
        patch.title = title
      }
      if (a.descripcion !== undefined) patch.description = cleanText(a.descripcion)
      const doc = cleanUrl(a.url_documento, "url_documento")
      const video = cleanUrl(a.url_video, "url_video")
      if (doc !== undefined) patch.doc_url = doc
      if (video !== undefined) patch.video_url = video
      if (a.categoria !== undefined) patch.category = NONE.test(a.categoria.trim()) ? null : a.categoria.trim()
      if (a.tags !== undefined) patch.tags = cleanTags(a.tags)
      if (a.visibilidad !== undefined) patch.visibility = a.visibilidad === "restringido" ? "restricted" : "public"
      if (!Object.keys(patch).length) throw new Error("Nada que cambiar.")
      const finalDoc = doc !== undefined ? doc : s.doc_url
      const finalVideo = video !== undefined ? video : s.video_url
      if (!finalDoc && !finalVideo) throw new Error("El SOP se quedaría sin documento ni video; deja al menos un link.")
      const { error } = await db().from("sops").update(patch).eq("id", s.id)
      if (error) throw new Error(error.message)
      revalidate("/sops")
      return text(`SOP "${(patch.title as string) ?? s.title}" actualizado (${Object.keys(patch).length} campo${Object.keys(patch).length === 1 ? "" : "s"}).`)
    },
  )

  server.registerTool(
    "sop_borrar",
    {
      title: "Borrar un SOP",
      description: "Borra un SOP del banco. Sin confirmar: true solo dice qué tareas plantilla y tareas reales se quedarían sin SOP. Admin/subadmin o el autor.",
      inputSchema: z.object({ sop: z.string().min(1), confirmar: z.boolean().optional() }),
    },
    async ({ sop, confirmar }, ctx: ToolCtx) => {
      const c = await getCaller(ctx)
      const s = await findSop(sop, c)
      if (!canEdit(s, c)) throw new Error("Solo admin/subadmin o el autor pueden borrar este SOP.")
      if (!confirmar) {
        const u = await usage(s.id)
        const impact = [
          u.templates.length && `${u.templates.length} tarea${u.templates.length === 1 ? "" : "s"} plantilla (${u.templates.map((t) => t.title).join(", ")})`,
          u.tasks && `${u.tasks} tarea${u.tasks === 1 ? "" : "s"} real${u.tasks === 1 ? "" : "es"}`,
        ].filter(Boolean).join(" y ")
        return text(`⚠️ Esto va a borrar el SOP "${s.title}"${impact ? `; ${impact} se quedarían sin SOP` : " (no está enlazado a ninguna tarea)"}. No se puede deshacer. Si el usuario lo confirma, vuelve a llamar con confirmar: true.`)
      }
      const { error } = await db().from("sops").delete().eq("id", s.id)
      if (error) throw new Error(error.message)
      revalidate("/sops", "/operations", "/tasks")
      return text(`SOP "${s.title}" borrado.`)
    },
  )

  server.registerTool(
    "sop_asignar",
    {
      title: "Asignar un SOP a una tarea real",
      description: "Pone (o quita con sop: \"ninguno\") el SOP de una tarea real de un proyecto, por encima del que herede de su plantilla. Busca la tarea por titulo (parcial), con proyecto o tarea_id si hay varias. Solo admin/subadmin, como en el dashboard. Para tareas plantilla usa ops_tarea_plantilla.",
      inputSchema: z.object({
        titulo: z.string().min(1),
        proyecto: z.string().optional(),
        tarea_id: z.string().optional(),
        sop: z.string().min(1).describe("Título del SOP, o \"ninguno\" para quitar el propio (vuelve a heredar el de la plantilla)"),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const c = await getCaller(ctx)
      if (!c.isManager) throw new Error("Solo admin o subadmin pueden asignar SOPs a tareas (igual que en el dashboard).")
      const t = await resolveOneTask(a, c)
      const s = NONE.test(a.sop.trim()) ? null : await findSop(a.sop, c)
      const { error } = await db().from("tasks").update({ sop_id: s?.id ?? null }).eq("id", t.id)
      if (error) throw new Error(error.message)
      revalidate("/tasks", ...(t.project_id ? [`/projects/${t.project_id}`] : []))
      return text(s ? `SOP "${s.title}" asignado a "${t.title}".` : `Quité el SOP propio de "${t.title}"; si viene de plantilla, vuelve a mostrar el de la plantilla.`)
    },
  )

  // ── Solicitudes de SOP ─────────────────────────────────────────────
  server.registerTool(
    "sop_solicitudes",
    {
      title: "Solicitudes de SOP",
      description: "accion: ver | pedir | atender | descartar. ver: lista solicitudes (por default pendientes; estado: pendiente | atendida | descartada | todas); admin/subadmin ven todas, los demás las que pidieron o les asignaron. pedir: solicita un SOP para una tarea real (titulo, opcional proyecto/tarea_id, nota, encargado = quién lo debe hacer); requiere el permiso de pedir SOPs. atender: marca la solicitud como atendida con un SOP existente y se lo pone a su tarea (solicitud = número de la lista pendiente o tarea_id de la solicitud; sop = título). descartar: la cierra sin SOP. Atender/descartar: admin/subadmin o el encargado.",
      inputSchema: z.object({
        accion: z.enum(["ver", "pedir", "atender", "descartar"]),
        estado: z.enum(["pendiente", "atendida", "descartada", "todas"]).optional(),
        titulo: z.string().optional().describe("pedir: título de la tarea"),
        proyecto: z.string().optional(),
        tarea_id: z.string().optional(),
        nota: z.string().optional().describe("pedir: qué debe cubrir el SOP"),
        encargado: z.string().optional().describe("pedir: nombre de quién debe hacer el SOP"),
        solicitud: z.string().optional().describe("atender/descartar: número en la lista de pendientes (ver) o id de la solicitud"),
        sop: z.string().optional().describe("atender: título del SOP con que se atiende"),
      }),
    },
    async (a, ctx: ToolCtx) => {
      const c = await getCaller(ctx)
      const mine = (r: ReqRow) => c.isManager || r.requested_by === c.id || r.assigned_to === c.id
      const listPending = async () => {
        const { data, error } = await db().from("sop_requests").select(REQ_SELECT).eq("status", "pending").order("created_at", { ascending: true })
        if (error) throw new Error(error.message)
        return ((data ?? []) as unknown as ReqRow[]).filter(mine)
      }

      if (a.accion === "ver") {
        const estado = a.estado ?? "pendiente"
        const code = { pendiente: "pending", atendida: "fulfilled", descartada: "dismissed", todas: null }[estado]
        let q = db().from("sop_requests").select(REQ_SELECT).order("created_at", { ascending: true })
        if (code) q = q.eq("status", code)
        const { data, error } = await q
        if (error) throw new Error(error.message)
        const rows = ((data ?? []) as unknown as ReqRow[]).filter(mine)
        if (!rows.length) return text(`No hay solicitudes de SOP${code ? ` ${estado}s` : ""} que puedas ver.`)
        return text(rows.map((r, i) =>
          `${i + 1}. ${reqTarget(r)} · ${REQ_STATUS[r.status] ?? r.status} · pidió ${r.requester?.full_name ?? "—"} · encargado ${r.assignee?.full_name ?? "sin asignar"} · ${fmt(r.created_at)}`
          + `${r.note ? `\n   Nota: ${r.note}` : ""}\n   id ${r.id}`).join("\n")
          + (code === "pending" ? "\n\nPara atender o descartar usa el número de esta lista o el id." : ""))
      }

      if (a.accion === "pedir") {
        const { data: p } = await db().from("profiles").select("role, permissions").eq("id", c.id).single()
        if (!can(p as never, "request_sops")) throw new Error("No tienes permiso para pedir SOPs.")
        if (!a.titulo?.trim()) throw new Error("Falta titulo: la tarea para la que se pide el SOP.")
        const t = await resolveOneTask({ titulo: a.titulo, proyecto: a.proyecto, tarea_id: a.tarea_id }, c)
        const who = a.encargado?.trim() ? await resolvePerson(a.encargado, c.id) : null
        const { error } = await db().from("sop_requests").insert({
          task_id: t.id, requested_by: c.id, assigned_to: who?.id ?? null, note: a.nota?.trim() || null,
        })
        if (error) throw new Error(error.message)
        revalidate("/sops", "/my-lab")
        return text(`Solicitud de SOP creada para "${t.title}"${who ? `; encargado: ${who.full_name}` : " (sin encargado)"}.`)
      }

      // atender / descartar
      if (!a.solicitud?.trim()) throw new Error("Indica la solicitud: su número en la lista de pendientes (accion ver) o su id.")
      const pending = await listPending()
      const key = a.solicitud.trim()
      const r = /^\d+$/.test(key) ? pending[Number(key) - 1] : pending.find((x) => x.id === key)
      if (!r) throw new Error(`No encontré la solicitud pendiente "${key}". Usa accion ver para la lista.`)
      if (!c.isManager && r.assigned_to !== c.id) throw new Error("Solo admin/subadmin o el encargado pueden cerrar esta solicitud.")

      if (a.accion === "descartar") {
        const { error } = await db().from("sop_requests").update({ status: "dismissed" }).eq("id", r.id)
        if (error) throw new Error(error.message)
        revalidate("/sops", "/my-lab")
        return text(`Solicitud de ${reqTarget(r)} descartada.`)
      }

      if (!a.sop?.trim()) throw new Error("Falta sop: el título del SOP con que se atiende (créalo antes con sop_crear si no existe).")
      const s = await findSop(a.sop, c)
      // Poner el SOP en la tarea exige el mismo rol que hacerlo a mano.
      if (r.task_set_task_id && c.role !== "admin") throw new Error("Es una tarea plantilla: solo un admin puede ponerle el SOP (como en /operations). Pídele a un admin que la atienda.")
      if (r.task_id && !c.isManager) throw new Error("Solo admin o subadmin pueden ponerle el SOP a la tarea. Crea el SOP y pide a uno de ellos que atienda la solicitud.")
      if (r.task_set_task_id) {
        const { error } = await db().from("task_set_tasks").update({ sop_id: s.id }).eq("id", r.task_set_task_id)
        if (error) throw new Error(error.message)
      }
      if (r.task_id) {
        const { error } = await db().from("tasks").update({ sop_id: s.id }).eq("id", r.task_id)
        if (error) throw new Error(error.message)
      }
      const { error } = await db().from("sop_requests").update({ status: "fulfilled" }).eq("id", r.id)
      if (error) throw new Error(error.message)
      revalidate("/sops", "/my-lab", "/operations", "/tasks")
      return text(`Solicitud atendida: "${s.title}" quedó como SOP de ${reqTarget(r)}.`)
    },
  )
}
