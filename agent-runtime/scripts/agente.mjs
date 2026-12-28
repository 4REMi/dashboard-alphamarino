#!/usr/bin/env node
// Alta y asignación de agentes autónomos (Fase 1: por línea de comandos;
// la pantalla en el dashboard llega en la Fase 3).
//
// Uso (desde agent-runtime/, con SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY):
//
//   node scripts/agente.mjs crear --nombre "Marina" --rol pm --email marina.pm@agentes.alphamarino.com
//   node scripts/agente.mjs asignar --agente Marina --grupo 1203630xxxxxxxx@g.us
//   node scripts/agente.mjs encender --agente Marina
//   node scripts/agente.mjs crear --nombre "Arturo" --rol ventas --email arturo.ventas@agentes.alphamarino.com
//   node scripts/agente.mjs apagar --agente Marina
//   node scripts/agente.mjs lista
//
// Qué hace «crear»:
//   1. Crea un usuario (auth) para el agente → el trigger crea su profile
//      con rol 'employee'. Nadie inicia sesión con él: no se comparte contraseña.
//   2. Crea la fila en `agents` APAGADA.
//   3. Genera su API key del MCP (mcp_api_keys, guardada como hash) y la
//      guarda en texto plano en agent_secrets (solo la lee el runtime).
// «asignar» liga el agente a un grupo (agent_chats) y, si el grupo ya está
// ligado a un proyecto, lo agrega como miembro del proyecto (para que sus
// herramientas tengan permiso sobre ese proyecto).

import crypto from "node:crypto"
import { createClient } from "@supabase/supabase-js"

const ROLE_DEFAULT_TOOLS = {
  pm: [
    "enviar_mensaje_grupo", "historial_grupo",
    "estado_proyecto", "bitacora_proyecto", "agregar_nota_proyecto",
    "resumen_tareas", "detalle_tarea", "crear_tarea", "editar_tarea", "completar_tarea", "recordar_tarea",
    "miembros_proyecto", "entregables_proyecto",
  ],
  ventas: ["enviar_mensaje_grupo", "historial_grupo", "ventas_hoy", "buscar_venta", "guardar_venta"],
}
const ROLE_POSITION = { pm: "Agente IA · Project Manager", ventas: "Agente IA · Ventas" }
// Estos roles solo viven en grupos del equipo (sin clientes ni prospectos).
const INTERNAL_ROLES = new Set(["ventas"])

function args(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith("--")) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (!next || next.startsWith("--")) out[key] = true
      else { out[key] = next; i++ }
    } else out._.push(a)
  }
  return out
}

function need(v, name) {
  if (!v || v === true) { console.error(`Falta --${name}`); process.exit(1) }
  return v
}

const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) { console.error("Faltan SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY"); process.exit(1) }
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })

async function ok(p) {
  const { data, error } = await p
  if (error) throw new Error(error.message ?? JSON.stringify(error))
  return data
}

async function findAgent(q) {
  const byId = /^[0-9a-f-]{36}$/i.test(q)
  const rows = await ok(byId ? db.from("agents").select("*").eq("id", q) : db.from("agents").select("*").ilike("name", `%${q}%`))
  if (rows.length !== 1) throw new Error(rows.length ? `"${q}" coincide con varios agentes: ${rows.map((r) => r.name).join(", ")}` : `No encontré el agente "${q}"`)
  return rows[0]
}

async function crear(a) {
  const name = need(a.nombre, "nombre")
  const role = need(a.rol, "rol")
  const email = need(a.email, "email")
  const tools = ROLE_DEFAULT_TOOLS[role] ?? null
  if (!tools) console.warn(`Rol "${role}" sin lista de herramientas por defecto: el agente tendrá TODAS las del MCP.`)

  const { data: created, error } = await db.auth.admin.createUser({
    email,
    email_confirm: true,
    password: crypto.randomBytes(32).toString("base64url"),
    user_metadata: { full_name: name },
  })
  if (error) throw new Error(`No se pudo crear el usuario: ${error.message}`)
  const profileId = created.user.id
  await ok(db.from("profiles").update({ full_name: name, position: ROLE_POSITION[role] ?? `Agente IA · ${role}` }).eq("id", profileId))

  const agent = await ok(
    db.from("agents").insert({ profile_id: profileId, name, role, tools, instructions: a.instrucciones && a.instrucciones !== true ? a.instrucciones : "" }).select("*").single(),
  )

  const raw = `admk_${crypto.randomBytes(24).toString("base64url")}`
  await ok(db.from("mcp_api_keys").insert({ profile_id: profileId, name: `Agente ${name} (runtime)`, key_hash: crypto.createHash("sha256").update(raw).digest("hex") }))
  await ok(db.from("agent_secrets").insert({ agent_id: agent.id, mcp_api_key: raw }))

  console.log(`Agente creado: ${name} (${agent.id}), rol ${role}, APAGADO.`)
  console.log(`Siguiente: node scripts/agente.mjs asignar --agente "${name}" --grupo <jid del grupo>`)
}

async function asignar(a) {
  const agent = await findAgent(need(a.agente, "agente"))
  const jid = need(a.grupo, "grupo")
  const chat = await ok(db.from("whatsapp_chats").select("id, name, project_id, kind").eq("jid", jid).maybeSingle())
  if (!chat) throw new Error(`No existe el grupo ${jid} en whatsapp_chats. Agrega el número de los agentes al grupo y espera un mensaje: el gateway lo registra solo.`)
  if (INTERNAL_ROLES.has(agent.role)) {
    if (chat.project_id) throw new Error(`«${chat.name}» está ligado a un proyecto: el agente de ventas solo va en un grupo interno.`)
    if (chat.kind !== "equipo") {
      if (a.interno !== true) throw new Error(`Confirma que en «${chat.name}» solo hay gente del equipo: repite el comando con --interno`)
      await ok(db.from("whatsapp_chats").update({ kind: "equipo" }).eq("id", chat.id))
    }
  }
  await ok(db.from("agent_chats").upsert({ agent_id: agent.id, chat_id: chat.id }, { onConflict: "agent_id,chat_id", ignoreDuplicates: true }))
  if (chat.project_id) {
    await ok(db.from("project_members").upsert({ project_id: chat.project_id, profile_id: agent.profile_id }, { onConflict: "project_id,profile_id", ignoreDuplicates: true }))
    console.log(`${agent.name} asignado a «${chat.name}» y agregado como miembro del proyecto.`)
  } else if (INTERNAL_ROLES.has(agent.role)) {
    console.log(`${agent.name} asignado al grupo interno «${chat.name}».`)
  } else {
    console.log(`${agent.name} asignado a «${chat.name}». OJO: el grupo no está ligado a un proyecto; ligalo en el dashboard y vuelve a correr «asignar» para hacerlo miembro.`)
  }
}

async function setEnabled(a, enabled) {
  const agent = await findAgent(need(a.agente, "agente"))
  await ok(db.from("agents").update({ enabled, updated_at: new Date().toISOString() }).eq("id", agent.id))
  console.log(`${agent.name}: ${enabled ? "ENCENDIDO" : "APAGADO"}`)
}

async function lista() {
  const agents = await ok(db.from("agents").select("id, name, role, enabled, model, effort, agent_chats(chat:whatsapp_chats(name, jid))").order("created_at"))
  for (const ag of agents) {
    const groups = (ag.agent_chats ?? []).map((c) => c.chat?.name).filter(Boolean)
    console.log(`${ag.enabled ? "●" : "○"} ${ag.name} · ${ag.role} · ${ag.model}/${ag.effort} · grupos: ${groups.join(", ") || "ninguno"}`)
  }
}

const a = args(process.argv.slice(2))
const cmd = a._[0]
try {
  if (cmd === "crear") await crear(a)
  else if (cmd === "asignar") await asignar(a)
  else if (cmd === "encender") await setEnabled(a, true)
  else if (cmd === "apagar") await setEnabled(a, false)
  else if (cmd === "lista") await lista()
  else { console.log("Comandos: crear | asignar | encender | apagar | lista (ver el encabezado del archivo)"); process.exit(1) }
} catch (err) {
  console.error(err.message ?? err)
  process.exit(1)
}
