"use client"

import { useMemo, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { AlertTriangle, Ban, KeyRound, Lock, LockOpen, Plug, ShieldCheck, Trash2, Upload } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  closeBridgeGate, deleteBridgeSite, grantBridgeFullControl, linkBridgeSiteProject, openBridgeGate, publishBridgeRelease, removeBridgeFullControl, revokeBridgeGrant,
  setBridgeAllowProduction, setBridgeAutoApprove, setBridgeSiteBlocked, withdrawBridgeRelease,
} from "@/lib/actions/bridge"

type Level = "read" | "write" | "files"
export type BridgeData = {
  sites: {
    id: string; home_url: string; site_name: string | null; status: "pending" | "active" | "blocked"; allow_production: boolean
    is_staging: boolean; installed_by_email: string | null; installed_by_name: string | null; installed_by_profile_id: string | null
    project_id: string | null; wp_version: string | null; bridge_version: string | null; last_seen_at: string | null
    deactivated_at: string | null; notes: string | null; created_at: string
  }[]
  grants: { id: string; site_id: string; profile_id: string; level: Level; full_until: string | null; full_active: boolean; expires_at: string; auto: boolean; created_at: string; wp_email: string | null }[]
  team: { id: string; full_name: string; email: string | null; role: string }[]
  members: { project_id: string; profile_id: string }[]
  projects: { id: string; name: string }[]
  settings: { profile_id: string; auto_approve: boolean; auto_level: Level; auto_days: number }[]
  releases: { version: string; sha256: string; notes: string | null; withdrawn: boolean; published_at: string }[]
  events: {
    id: number; site_id: string; created_at: string; kind: string; user_login: string; user_email: string; profile_id: string | null
    method: string; route: string; target: string; status: number; is_write: boolean; summary: string; ip: string
  }[]
  signingReady: boolean
}

const LEVEL: Record<Level, { label: string; hint: string }> = {
  read: { label: "Solo lectura", hint: "Ver páginas, ajustes y archivos. No cambia nada." },
  write: { label: "Editar contenido", hint: "Elementor, ajustes, campos y caché. No toca archivos del tema." },
  files: { label: "Contenido + archivos", hint: "Todo lo anterior y editar archivos del tema en staging. En producción hace falta Control total." },
}
const DAY_OPTIONS = [1, 3, 7, 14, 30, 90]
const input = "h-9 rounded-lg border border-input bg-background px-2.5 text-sm"
const btn = "inline-flex items-center gap-1.5 h-8 rounded-lg px-3 text-xs font-medium border border-input hover:bg-muted disabled:opacity-50"
const btnPrimary = "inline-flex items-center gap-1.5 h-8 rounded-lg px-3 text-xs font-medium bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50"

const when = (d: string | null) => d ? new Date(d).toLocaleString("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—"
const shortDate = (d: string) => new Date(d).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" })

export function BridgeConsole({ data }: { data: BridgeData }) {
  const [tab, setTab] = useState<"sites" | "log" | "team" | "releases">("sites")
  const pending = data.sites.filter((s) => s.status === "pending").length
  const tabs = [
    { id: "sites", label: `Sitios${pending ? ` · ${pending} pendiente${pending === 1 ? "" : "s"}` : ""}` },
    { id: "log", label: "Bitácora" },
    { id: "team", label: "Autoaprobar" },
    { id: "releases", label: "Versiones" },
  ] as const
  return (
    <div className="space-y-4">
      {!data.signingReady && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          Falta la variable BRIDGE_SIGNING_SEED en Vercel. Sin ella ningún plugin recibe accesos (todo queda cerrado).
        </div>
      )}
      <div className="flex gap-1 border-b">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={cn("px-3 py-2 text-sm -mb-px border-b-2", tab === t.id ? "border-primary font-medium" : "border-transparent text-muted-foreground")}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "sites" && <Sites data={data} />}
      {tab === "log" && <Log data={data} />}
      {tab === "team" && <Team data={data} />}
      {tab === "releases" && <Releases data={data} />}
    </div>
  )
}

function useAction() {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [error, setError] = useState("")
  const run = (fn: () => Promise<unknown>) => start(async () => {
    setError("")
    try { await fn(); router.refresh() } catch (e) { setError(e instanceof Error ? e.message : "Error") }
  })
  return { busy, error, run }
}

// ---------------------------------------------------------------------------
function Sites({ data }: { data: BridgeData }) {
  if (!data.sites.length) return (
    <p className="text-sm text-muted-foreground">Todavía no hay sitios. Cuando alguien instale el plugin 2.0 en un WordPress, aparece aquí solo.</p>
  )
  return <div className="space-y-3">{data.sites.map((s) => <SiteCard key={s.id} site={s} data={data} />)}</div>
}

function SiteCard({ site, data }: { site: BridgeData["sites"][number]; data: BridgeData }) {
  const { busy, error, run } = useAction()
  const people = new Map(data.team.map((p) => [p.id, p]))
  const grants = data.grants.filter((g) => g.site_id === site.id)
  const open = site.status === "active" && grants.length > 0
  const state = site.status === "blocked" ? { label: "Bloqueado", cls: "bg-red-500/15 text-red-600", Icon: Ban }
    : site.status === "pending" ? { label: "Pendiente", cls: "bg-amber-500/15 text-amber-700", Icon: Lock }
    : open ? { label: "Compuerta abierta", cls: "bg-emerald-500/15 text-emerald-700", Icon: LockOpen }
    : { label: "Cerrada", cls: "bg-muted text-muted-foreground", Icon: Lock }
  const [fullFor, setFullFor] = useState<string | null>(null)
  const prodBlocked = !site.is_staging && !site.allow_production

  return (
    <div className={cn("rounded-xl border p-4 space-y-3", site.status === "pending" && "border-amber-500/50")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Plug className="w-4 h-4 text-muted-foreground" />
            <span className="font-semibold truncate">{site.site_name || site.home_url}</span>
            <span className={cn("text-xs rounded-full px-2 py-0.5 inline-flex items-center gap-1", state.cls)}><state.Icon className="w-3 h-3" />{state.label}</span>
            <span className={cn("text-xs rounded-full px-2 py-0.5", site.is_staging ? "bg-sky-500/15 text-sky-700" : "bg-orange-500/15 text-orange-700")}>
              {site.is_staging ? "Staging" : site.allow_production ? "Producción (permitida)" : "Producción"}
            </span>
          </div>
          <a href={site.home_url} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground hover:underline">{site.home_url}</a>
          <p className="text-xs text-muted-foreground mt-1">
            Instaló: {site.installed_by_name || site.installed_by_email || "—"}{site.installed_by_email && !site.installed_by_profile_id ? " (correo fuera del equipo)" : ""} · {shortDate(site.created_at)}
            {" · "}Bridge {site.bridge_version ?? "?"} · WP {site.wp_version ?? "?"} · Último contacto {when(site.last_seen_at)}
          </p>
          {site.deactivated_at && <p className="text-xs text-red-600 mt-1">Plugin desactivado el {when(site.deactivated_at)}.</p>}
          {prodBlocked && <p className="text-xs text-orange-700 mt-1">No es staging: el plugin no deja entrar a nadie aquí aunque abras la compuerta, salvo que permitas producción.</p>}
        </div>
        <select className={input} value={site.project_id ?? ""} disabled={busy}
          onChange={(e) => run(() => linkBridgeSiteProject(site.id, e.target.value || null))}>
          <option value="">Sin proyecto</option>
          {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>

      {grants.length > 0 && (
        <div className="space-y-1">
          {grants.map((g) => (
            <div key={g.id} className="flex flex-wrap items-center justify-between gap-2 text-sm rounded-lg bg-muted/40 px-3 py-1.5">
              <span>
                <b>{people.get(g.profile_id)?.full_name ?? "?"}</b> · {LEVEL[g.level].label} · vence {shortDate(g.expires_at)}
                {g.wp_email && <span className="ml-1 text-xs text-muted-foreground">· entra con {g.wp_email}</span>}
                {g.full_active && g.full_until && <span className="ml-1 text-xs rounded-full px-2 py-0.5 bg-red-500/15 text-red-600">Control total hasta {when(g.full_until)}</span>}
                {g.auto && <span className="ml-1 text-xs text-muted-foreground">(autoaprobado)</span>}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {g.full_active
                  ? <button className={btn} disabled={busy} onClick={() => run(() => removeBridgeFullControl(g.id))}>Quitar Control total</button>
                  : site.status === "active" && !prodBlocked && <button className={btn} disabled={busy} onClick={() => setFullFor(fullFor === g.id ? null : g.id)}><KeyRound className="w-3.5 h-3.5" />Control total</button>}
                <button className={btn} disabled={busy} onClick={() => run(() => revokeBridgeGrant(g.id))}>Quitar</button>
              </div>
              {fullFor === g.id && !g.full_active && (
                <FullControl grantId={g.id} person={people.get(g.profile_id)?.full_name ?? "esta persona"} host={new URL(site.home_url).host} busy={busy} run={run} close={() => setFullFor(null)} />
              )}
            </div>
          ))}
        </div>
      )}

      {site.status !== "blocked" && <OpenGate site={site} data={data} busy={busy} run={run} />}

      <div className="flex flex-wrap gap-2 pt-1 border-t">
        {grants.length > 0 && (
          <button className={btn} disabled={busy} onClick={() => run(() => closeBridgeGate(site.id))}><Lock className="w-3.5 h-3.5" />Cerrar compuerta</button>
        )}
        <button className={btn} disabled={busy} onClick={() => run(() => setBridgeSiteBlocked(site.id, site.status !== "blocked"))}>
          <Ban className="w-3.5 h-3.5" />{site.status === "blocked" ? "Desbloquear" : "Bloquear sitio"}
        </button>
        {!site.is_staging && (
          <button className={btn} disabled={busy} onClick={() => {
            if (site.allow_production || confirm("¿Permitir el Bridge en este sitio de producción? Los cambios se ven al instante en el sitio público. Para editar archivos ahí hace falta, además, darle Control total a la persona.")) run(() => setBridgeAllowProduction(site.id, !site.allow_production))
          }}>
            <ShieldCheck className="w-3.5 h-3.5" />{site.allow_production ? "Quitar permiso de producción" : "Permitir producción"}
          </button>
        )}
        <button className={cn(btn, "text-red-600 ml-auto")} disabled={busy} onClick={() => {
          if (confirm("¿Borrar este sitio del Dashboard? Se pierden sus accesos y su bitácora central. Si el plugin sigue instalado, queda cerrado.")) run(() => deleteBridgeSite(site.id))
        }}><Trash2 className="w-3.5 h-3.5" />Borrar</button>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  )
}

function FullControl({ grantId, person, host, busy, run, close }: { grantId: string; person: string; host: string; busy: boolean; run: (fn: () => Promise<unknown>) => void; close: () => void }) {
  const [days, setDays] = useState(1)
  const [typed, setTyped] = useState("")
  return (
    <div className="w-full rounded-lg border border-red-500/40 bg-background p-3 space-y-2">
      <p className="text-sm font-medium">Control total para {person}</p>
      <p className="text-xs text-muted-foreground">
        Podrá cambiar archivos del tema, de plugins y de mu-plugins, también en producción. Es el permiso más fuerte: con él se puede ejecutar cualquier código en el sitio. Al vencer vuelve solo a su nivel normal. Te llega aviso por cada archivo que cambie en producción.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <select className={input} aria-label="Duración" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {[1, 3, 7].map((d) => <option key={d} value={d}>{d === 1 ? "1 día" : `${d} días`}</option>)}
        </select>
        <input className={cn(input, "flex-1 min-w-56")} aria-label="Dominio del sitio" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={`Escribe ${host} para confirmar`} />
        <button className={btnPrimary} disabled={busy || typed.trim().toLowerCase() !== host}
          onClick={() => run(async () => { await grantBridgeFullControl({ grantId, days, confirmHost: typed }); close() })}>
          <KeyRound className="w-3.5 h-3.5" />Dar Control total
        </button>
        <button className={btn} onClick={close}>Cancelar</button>
      </div>
    </div>
  )
}

function OpenGate({ site, data, busy, run }: { site: BridgeData["sites"][number]; data: BridgeData; busy: boolean; run: (fn: () => Promise<unknown>) => void }) {
  const [show, setShow] = useState(site.status === "pending")
  const [picked, setPicked] = useState<Set<string>>(new Set(site.installed_by_profile_id ? [site.installed_by_profile_id] : []))
  const [all, setAll] = useState(false)
  const [level, setLevel] = useState<Level>("write")
  const [days, setDays] = useState(7)
  const [wpEmail, setWpEmail] = useState("")
  const single = !all && picked.size === 1

  // Primero quienes están en el proyecto del sitio, luego el resto del equipo.
  const { inProject, rest } = useMemo(() => {
    const ids = new Set(data.members.filter((m) => m.project_id === site.project_id).map((m) => m.profile_id))
    return { inProject: data.team.filter((p) => ids.has(p.id)), rest: data.team.filter((p) => !ids.has(p.id)) }
  }, [data.members, data.team, site.project_id])

  if (!show) return <button className={btnPrimary} onClick={() => setShow(true)}><LockOpen className="w-3.5 h-3.5" />Abrir compuerta a alguien</button>

  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const Person = ({ p }: { p: BridgeData["team"][number] }) => (
    <label className={cn("flex items-center gap-2 text-sm rounded-md px-2 py-1 hover:bg-muted/50", all && "opacity-50")}>
      <input type="checkbox" disabled={all} checked={all || picked.has(p.id)} onChange={() => toggle(p.id)} />
      {p.full_name}<span className="text-xs text-muted-foreground truncate">{p.email}</span>
    </label>
  )

  return (
    <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
      <p className="text-sm font-medium">¿A quién le abres la compuerta?</p>
      <div className="grid sm:grid-cols-2 gap-x-4 max-h-64 overflow-y-auto">
        <label className="flex items-center gap-2 text-sm font-medium px-2 py-1 sm:col-span-2">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Todo el equipo
        </label>
        {inProject.length > 0 && <p className="text-xs text-muted-foreground px-2 pt-1 sm:col-span-2">En el proyecto</p>}
        {inProject.map((p) => <Person key={p.id} p={p} />)}
        {inProject.length > 0 && <p className="text-xs text-muted-foreground px-2 pt-2 sm:col-span-2">Resto del equipo</p>}
        {rest.map((p) => <Person key={p.id} p={p} />)}
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" htmlFor={`wp-email-${site.id}`}>Correo del usuario de WordPress (opcional)</label>
        <input id={`wp-email-${site.id}`} type="email" className={cn(input, "w-full")} disabled={!single} value={single ? wpEmail : ""}
          placeholder={single ? "Vacío = su correo del Dashboard" : "Elige a una sola persona para usarlo"}
          onChange={(e) => setWpEmail(e.target.value)} />
        <p className="text-xs text-muted-foreground">Si va a entrar con un usuario de WordPress que ya existe en el sitio (p. ej. el que te dio el cliente), pon aquí el correo de ESE usuario. No hace falta crear otro usuario.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select className={input} value={level} onChange={(e) => setLevel(e.target.value as Level)}>
          {(Object.keys(LEVEL) as Level[]).map((l) => <option key={l} value={l}>{LEVEL[l].label}</option>)}
        </select>
        <select className={input} value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {DAY_OPTIONS.map((d) => <option key={d} value={d}>{d === 1 ? "1 día" : `${d} días`}</option>)}
        </select>
        <button className={btnPrimary} disabled={busy || (!all && picked.size === 0)}
          onClick={() => run(async () => { await openBridgeGate({ siteId: site.id, profileIds: all ? "all" : [...picked], level, days, wpEmail: single ? wpEmail : null }); setWpEmail(""); setShow(false) })}>
          <LockOpen className="w-3.5 h-3.5" />Abrir
        </button>
        <button className={btn} onClick={() => setShow(false)}>Cancelar</button>
      </div>
      <p className="text-xs text-muted-foreground">{LEVEL[level].hint} El acceso entra en máximo 5 minutos. Cada persona usa la contraseña de aplicación de SU usuario de WordPress, con el mismo correo que tiene en el Dashboard, o con el correo de WordPress que pongas arriba.</p>
    </div>
  )
}

// ---------------------------------------------------------------------------
function Log({ data }: { data: BridgeData }) {
  const [site, setSite] = useState("")
  const [person, setPerson] = useState("")
  const [onlyRejected, setOnlyRejected] = useState(false)
  const sites = new Map(data.sites.map((s) => [s.id, s.site_name || s.home_url]))
  const people = new Map(data.team.map((p) => [p.id, p.full_name]))
  const rows = data.events.filter((e) => (!site || e.site_id === site) && (!person || e.profile_id === person) && (!onlyRejected || e.status >= 400))

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        <select className={input} value={site} onChange={(e) => setSite(e.target.value)}>
          <option value="">Todos los sitios</option>
          {data.sites.map((s) => <option key={s.id} value={s.id}>{s.site_name || s.home_url}</option>)}
        </select>
        <select className={input} value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">Todas las personas</option>
          {data.team.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
        </select>
        <label className="text-sm flex items-center gap-1.5"><input type="checkbox" checked={onlyRejected} onChange={(e) => setOnlyRejected(e.target.checked)} />Solo rechazos</label>
      </div>
      <p className="text-xs text-muted-foreground">Aquí llegan los cambios, los rechazos y si alguien activó o desactivó el plugin. Las lecturas se quedan en la bitácora de cada sitio. Se guardan 12 meses con detalle; después, solo el resumen por día.</p>
      {!rows.length ? <p className="text-sm text-muted-foreground">Sin eventos.</p> : (
        <div className="rounded-lg border divide-y text-sm">
          {rows.map((e) => {
            const rejected = e.status >= 400
            const who = (e.profile_id && people.get(e.profile_id)) || e.user_email || e.user_login || "desconocido"
            return (
              <div key={e.id} className={cn("px-3 py-2 flex gap-3", rejected && "bg-red-500/5")}>
                <span className="text-xs text-muted-foreground w-28 shrink-0">{when(e.created_at)}</span>
                <div className="min-w-0">
                  <p className="truncate">
                    <b>{who}</b>{" · "}
                    {e.kind === "lifecycle" ? <span>{e.summary}</span>
                      : e.kind === "auth_failed" ? <span className="text-red-600">llave inválida</span>
                      : <span className={rejected ? "text-red-600" : ""}>{e.method} {e.route}{e.target ? ` → ${e.target}` : ""}{rejected ? ` (rechazado ${e.status})` : ""}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground truncate">{sites.get(e.site_id) ?? "?"}{e.kind !== "lifecycle" && e.summary ? ` · ${e.summary}` : ""}{e.ip ? ` · ${e.ip}` : ""}</p>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
function Team({ data }: { data: BridgeData }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Si lo enciendes para alguien, cuando ESA persona instale el plugin en un sitio (con su correo del equipo), la compuerta se le abre sola con este nivel y duración. Te llega aviso igual. Solo se abre para quien lo instaló, nunca para otros.
      </p>
      <div className="rounded-lg border divide-y">
        {data.team.map((p) => <TeamRow key={p.id} person={p} setting={data.settings.find((s) => s.profile_id === p.id)} />)}
      </div>
    </div>
  )
}

function TeamRow({ person, setting }: { person: BridgeData["team"][number]; setting?: BridgeData["settings"][number] }) {
  const { busy, error, run } = useAction()
  const [on, setOn] = useState(setting?.auto_approve ?? false)
  const [level, setLevel] = useState<Level>(setting?.auto_level ?? "write")
  const [days, setDays] = useState(setting?.auto_days ?? 30)
  const dirty = on !== (setting?.auto_approve ?? false) || level !== (setting?.auto_level ?? "write") || days !== (setting?.auto_days ?? 30)
  return (
    <div className="px-3 py-2 flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2 text-sm min-w-48 flex-1">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span><b>{person.full_name}</b> <span className="text-xs text-muted-foreground">{person.email}</span></span>
      </label>
      <select className={input} value={level} disabled={!on} onChange={(e) => setLevel(e.target.value as Level)}>
        {(Object.keys(LEVEL) as Level[]).map((l) => <option key={l} value={l}>{LEVEL[l].label}</option>)}
      </select>
      <select className={input} value={days} disabled={!on} onChange={(e) => setDays(Number(e.target.value))}>
        {[...new Set([...DAY_OPTIONS, days])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d === 1 ? "1 día" : `${d} días`}</option>)}
      </select>
      <button className={btnPrimary} disabled={busy || !dirty}
        onClick={() => run(() => setBridgeAutoApprove({ profileId: person.id, autoApprove: on, level, days }))}>Guardar</button>
      {error && <p className="text-xs text-red-600 w-full">{error}</p>}
    </div>
  )
}

// ---------------------------------------------------------------------------
function Releases({ data }: { data: BridgeData }) {
  const { busy, error, run } = useAction()
  const [msg, setMsg] = useState("")
  return (
    <div className="space-y-4">
      <form className="rounded-lg border p-3 space-y-2" action={(fd) => run(async () => { const r = await publishBridgeRelease(fd); setMsg(`Publicada ${r.version}. Los sitios la instalan solos en las próximas horas.`) })}>
        <p className="text-sm font-medium">Publicar versión nueva</p>
        <p className="text-xs text-muted-foreground">Sube el zip que genera build.sh. El Dashboard lo firma; cada plugin verifica la firma antes de instalarlo. Sin firma válida, no se instala nada.</p>
        <div className="flex flex-wrap gap-2 items-center">
          <input name="version" placeholder="2.0.1" className={cn(input, "w-28")} required />
          <input name="zip" type="file" accept=".zip" className="text-sm" required />
        </div>
        <input name="notes" placeholder="Qué cambia (opcional)" className={cn(input, "w-full")} />
        <button className={btnPrimary} disabled={busy || !data.signingReady}><Upload className="w-3.5 h-3.5" />Publicar</button>
        {msg && <p className="text-xs text-emerald-700">{msg}</p>}
        {error && <p className="text-xs text-red-600">{error}</p>}
      </form>
      {!data.releases.length ? <p className="text-sm text-muted-foreground">Sin versiones publicadas.</p> : (
        <div className="rounded-lg border divide-y text-sm">
          {data.releases.map((r) => (
            <div key={r.version} className={cn("px-3 py-2 flex items-center gap-3", r.withdrawn && "opacity-50")}>
              <b className="w-16">{r.version}</b>
              <span className="text-xs text-muted-foreground flex-1 truncate">{shortDate(r.published_at)} · {r.notes || "—"} · sha256 {r.sha256.slice(0, 12)}…</span>
              {r.withdrawn ? <span className="text-xs">Retirada</span>
                : <button className={btn} disabled={busy} onClick={() => run(() => withdrawBridgeRelease(r.version))}>Retirar</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
