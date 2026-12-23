import { z } from "zod"
import type { McpServer, AuthInfo } from "@modelcontextprotocol/server"
import { revalidatePath } from "next/cache"
import { createAdminClient } from "@/lib/supabase/admin"
import { isProfileSuspended, reactivateProfile, suspendProfile, suspensionImpact } from "@/lib/suspension"

// Suspender y reactivar personas del equipo desde el MCP. Solo admin y en
// dos pasos (confirmar). Eliminar NO existe aquí a propósito: es
// irreversible y solo se hace en el dashboard. Guía: docs/agent-guides/equipo.md

interface ToolCtx { http?: { authInfo?: AuthInfo } }
const db = () => createAdminClient()
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })

async function requireAdmin(ctx: ToolCtx): Promise<string> {
  const id = ctx.http?.authInfo?.extra?.profileId
  if (typeof id !== "string") throw new Error("No se pudo identificar quién está llamando esta herramienta")
  const { data } = await db().from("profiles").select("role").eq("id", id).single()
  if (data?.role !== "admin") throw new Error("Solo un admin puede suspender o reactivar personas")
  return id
}

// Nunca adivina: exacto primero; si no, parcial con una sola coincidencia.
async function findPerson(name: string) {
  const q = name.trim().toLowerCase()
  const { data, error } = await db().from("profiles").select("id, full_name, email, role").order("full_name")
  if (error) throw new Error(error.message)
  const people = (data ?? []) as { id: string; full_name: string; email: string | null; role: string }[]
  const exact = people.filter((p) => p.full_name?.toLowerCase() === q || p.email?.toLowerCase() === q)
  const found = exact.length ? exact : people.filter((p) => p.full_name?.toLowerCase().includes(q))
  if (!found.length) throw new Error(`No encontré a nadie en el equipo que coincida con "${name}".`)
  if (found.length > 1) throw new Error(`"${name}" coincide con varias personas: ${found.map((p) => `${p.full_name} (${p.email ?? "sin correo"})`).join(", ")}. Usa el nombre completo o el correo.`)
  return found[0]
}

function refresh(id: string) {
  revalidatePath("/employees")
  revalidatePath(`/employees/${id}`)
}

export function registerTeamTools(server: McpServer) {
  server.registerTool(
    "suspender_empleado",
    {
      title: "Suspender empleado",
      description:
        "Suspende a una persona del equipo: paso intermedio y reversible antes de darla de baja. Pierde todo el acceso (dashboard, MCP, extensión, Telegram, WP Bridge) pero no se borra nada. Sin confirmar: true solo muestra a quién y qué queda pendiente (tareas abiertas, salario). Solo admin.",
      inputSchema: z.object({
        nombre: z.string().min(1).describe("Nombre o correo de la persona"),
        motivo: z.string().max(500).optional(),
        confirmar: z.boolean().default(false),
      }),
    },
    async ({ nombre, motivo, confirmar }, ctx) => {
      const actor = await requireAdmin(ctx as ToolCtx)
      const p = await findPerson(nombre)
      if (p.id === actor) throw new Error("No puedes suspenderte a ti mismo")
      if (await isProfileSuspended(p.id)) return text(`${p.full_name} ya está suspendida.`)
      const impact = await suspensionImpact(p.id)

      const pending = [
        impact.openTasks.length
          ? `Tareas abiertas por reasignar (${impact.openTasks.length}):\n${impact.openTasks.slice(0, 20).map((t) => `- ${t.title} · ${t.project?.name ?? "personal"}${t.due_date ? ` · vence ${t.due_date}` : ""}`).join("\n")}${impact.openTasks.length > 20 ? `\n…y ${impact.openTasks.length - 20} más` : ""}`
          : "No tiene tareas abiertas.",
        impact.salaryActive ? "⚠️ Su salario sigue activo en Nómina: la suspensión no lo pausa." : null,
      ].filter(Boolean).join("\n")
      const who = `${p.full_name} (${p.email ?? "sin correo"}, ${p.role})`

      if (!confirmar) return text(`Suspendería a ${who}${motivo ? `. Motivo: ${motivo}` : ""}.\n${pending}\n\nNo se cambió nada. Si es correcto, vuelve a llamar con confirmar: true.`)
      await suspendProfile(actor, p.id, motivo ?? null)
      refresh(p.id)
      return text(`${who} quedó suspendida: ya no tiene acceso.\n${pending}\nPara devolverle el acceso: reactivar_empleado.`)
    },
  )

  server.registerTool(
    "reactivar_empleado",
    {
      title: "Reactivar empleado",
      description: "Devuelve el acceso a una persona suspendida, con el mismo rol, permisos y conexiones que tenía. Sin confirmar: true solo muestra a quién. Solo admin.",
      inputSchema: z.object({
        nombre: z.string().min(1).describe("Nombre o correo de la persona"),
        confirmar: z.boolean().default(false),
      }),
    },
    async ({ nombre, confirmar }, ctx) => {
      await requireAdmin(ctx as ToolCtx)
      const p = await findPerson(nombre)
      if (!(await isProfileSuspended(p.id))) return text(`${p.full_name} no está suspendida.`)
      const who = `${p.full_name} (${p.email ?? "sin correo"}, ${p.role})`
      if (!confirmar) return text(`Reactivaría a ${who}: recupera el acceso que tenía.\n\nNo se cambió nada. Si es correcto, vuelve a llamar con confirmar: true.`)
      await reactivateProfile(p.id)
      refresh(p.id)
      return text(`${who} quedó reactivada y ya puede entrar.`)
    },
  )
}
