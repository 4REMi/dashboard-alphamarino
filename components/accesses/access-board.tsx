"use client"

import { useState, useTransition } from "react"
import { ExternalLink, Plus, Search } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useToast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import { setAccessRevoked } from "@/lib/actions/accesses"
import { kindInfo, type AccessOverview, type AccessPerson, type TeamAccess } from "@/lib/accesses/core"
import { AccessDialog, selectClass } from "./access-dialog"

type GroupBy = "persona" | "plataforma" | "cliente"
const GROUPS: { key: GroupBy; label: string }[] = [
  { key: "persona", label: "Por persona" },
  { key: "plataforma", label: "Por plataforma" },
  { key: "cliente", label: "Por cliente" },
]
const AGENCY = "Agencia"

// Sin acentos ni mayúsculas: "dueño" y "dueno" encuentran lo mismo.
const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim()

interface Group { key: string; title: string; person?: AccessPerson; items: TeamAccess[] }
type Editing = { access: TeamAccess | null; personId?: string }

export function AccessBoard({ data, initialPerson }: { data: AccessOverview; initialPerson?: string }) {
  const [by, setBy] = useState<GroupBy>("persona")
  const [personId, setPersonId] = useState(data.people.some((p) => p.id === initialPerson) ? initialPerson! : "")
  const [query, setQuery] = useState("")
  const [showRevoked, setShowRevoked] = useState(false)
  const [editing, setEditing] = useState<Editing | null>(null)

  const people = new Map(data.people.map((p) => [p.id, p]))
  const customers = new Map(data.customers.map((c) => [c.id, c.name]))
  const holder = (a: TeamAccess) => (a.profile_id && people.get(a.profile_id)?.full_name) || a.holder_name
  const customer = (a: TeamAccess) => (a.customer_id && customers.get(a.customer_id)) || AGENCY

  // Vigentes de alguien suspendido o que ya no existe: hay que quitarlos.
  const mustGo = (a: TeamAccess) => !a.revoked_at && (!a.profile_id || !!people.get(a.profile_id)?.suspended)
  const urgent = (g: Group) => g.items.filter(mustGo).length

  const q = norm(query)
  const visible = data.accesses.filter((a) =>
    (showRevoked || !a.revoked_at) &&
    (!personId || a.profile_id === personId) &&
    (!q || norm([holder(a), a.platform, customer(a), a.account, a.level, a.notes, a.removed_by, kindInfo(a.kind).label].filter(Boolean).join(" ")).includes(q)))

  const groups = new Map<string, Group>()
  if (by === "persona") {
    // Todas las personas aparecen aunque no tengan nada registrado.
    for (const p of data.people) {
      if (personId && p.id !== personId) continue
      groups.set(p.id, { key: p.id, title: p.full_name, person: p, items: [] })
    }
  }
  for (const a of visible) {
    const title = by === "persona" ? holder(a) : by === "plataforma" ? a.platform : customer(a)
    const key = by === "persona" ? a.profile_id ?? `x:${norm(title)}` : norm(title)
    const g = groups.get(key) ?? { key, title, items: [] }
    g.items.push(a)
    groups.set(key, g)
  }
  const list = [...groups.values()]
    .filter((g) => g.items.length || !q || norm(g.title).includes(q))
    .sort((a, b) => urgent(b) - urgent(a) || b.items.length - a.items.length || a.title.localeCompare(b.title, "es"))

  const revokedCount = data.accesses.filter((a) => a.revoked_at).length

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Agrupar">
          {GROUPS.map((g) => (
            <button key={g.key} type="button" aria-pressed={by === g.key} onClick={() => setBy(g.key)}
              className={cn("rounded px-3 py-1.5 text-sm", by === g.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              {g.label}
            </button>
          ))}
        </div>
        <select value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label="Persona" className={cn(selectClass, "w-auto max-w-52")}>
          <option value="">Todo el equipo</option>
          {data.people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
        </select>
        <div className="relative min-w-40 flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar" aria-label="Buscar accesos" className="pl-8" />
        </div>
        <Button onClick={() => setEditing({ access: null, personId })}><Plus /> Agregar acceso</Button>
      </div>

      {revokedCount > 0 && (
        <label className="flex w-fit items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={showRevoked} onChange={(e) => setShowRevoked(e.target.checked)} />
          Mostrar los que ya se quitaron ({revokedCount})
        </label>
      )}

      {list.length === 0 && (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          {q || personId ? "Nada coincide con lo que buscas." : "Todavía no hay accesos registrados. Agrega el primero."}
        </p>
      )}

      {list.map((g) => {
        const pending = urgent(g)
        return (
          <section key={g.key} className="rounded-lg border bg-card">
            <header className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-semibold">{g.title}</h2>
                  {g.person?.suspended && <Badge variant="destructive">Suspendido</Badge>}
                  {by === "persona" && !g.person && <Badge variant="destructive">Ya no está en el equipo</Badge>}
                  {pending > 0 && <span className="text-sm text-destructive">{pending} por quitar</span>}
                </div>
                {g.person && (
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {g.person.suspended ? "Sin acceso al dashboard" : g.person.internal.join(" · ")}
                  </p>
                )}
              </div>
              {g.person && (
                <Button variant="ghost" size="sm" onClick={() => setEditing({ access: null, personId: g.key })}>
                  <Plus /> Agregar
                </Button>
              )}
            </header>
            {g.items.length > 0 ? (
              <ul className="divide-y border-t">
                {g.items.map((a) => (
                  <AccessRow key={a.id} access={a} onEdit={() => setEditing({ access: a })}
                    title={by === "plataforma" ? holder(a) : a.platform}
                    context={[by === "cliente" && holder(a), by !== "cliente" && customer(a), a.level, a.account]} />
                ))}
              </ul>
            ) : (
              <p className="border-t px-4 py-3 text-sm text-muted-foreground">Nada registrado fuera del dashboard.</p>
            )}
          </section>
        )
      })}

      {editing && (
        <AccessDialog access={editing.access} defaultPersonId={editing.personId} people={data.people} customers={data.customers}
          platforms={data.accesses.map((a) => a.platform)} onClose={() => setEditing(null)} />
      )}
    </div>
  )
}

function AccessRow({ access: a, title, context, onEdit }: {
  access: TeamAccess; title: string; context: (string | null | false)[]; onEdit: () => void
}) {
  const toast = useToast()
  const [pending, start] = useTransition()
  const [confirming, setConfirming] = useState(false)
  const kind = kindInfo(a.kind)

  function mark(revoked: boolean) {
    start(async () => {
      const r = await setAccessRevoked(a.id, revoked).catch(() => ({ error: "No se pudo guardar. Intenta de nuevo." }))
      if (r.error) return toast(r.error, "error")
      setConfirming(false)
      toast(revoked ? "Marcado como quitado" : "Vuelve a estar vigente")
    })
  }

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn("font-medium", a.revoked_at && "text-muted-foreground line-through")}>{title}</span>
            <Badge variant={a.kind === "dueno" || a.kind === "compartida" ? "warning" : "secondary"}>{kind.label}</Badge>
            {a.url && (
              <a href={a.url} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${a.platform}`} className="text-muted-foreground hover:text-foreground">
                <ExternalLink className="h-4 w-4" />
              </a>
            )}
          </div>
          <p className="mt-0.5 break-words text-sm text-muted-foreground">{context.filter(Boolean).join(" · ")}</p>
          {a.removed_by && <p className="text-sm text-muted-foreground">Lo puede quitar: {a.removed_by}</p>}
          {a.notes && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{a.notes}</p>}
          {a.revoked_at && (
            <p className="mt-1 text-sm text-muted-foreground">
              Quitado el {new Date(a.revoked_at).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Mexico_City" })}
            </p>
          )}
        </div>
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" onClick={onEdit}>Editar</Button>
          {a.revoked_at
            ? <Button variant="ghost" size="sm" disabled={pending} onClick={() => mark(false)}>Sigue vigente</Button>
            : !confirming && <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>Marcar quitado</Button>}
        </div>
      </div>
      {confirming && !a.revoked_at && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-2 text-sm">
          <p className="basis-60 flex-1">{kind.onRemove} Aquí solo queda el registro.</p>
          <div className="flex gap-1">
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>Cancelar</Button>
            <Button size="sm" disabled={pending} onClick={() => mark(true)}>Ya lo hice</Button>
          </div>
        </div>
      )}
    </li>
  )
}
