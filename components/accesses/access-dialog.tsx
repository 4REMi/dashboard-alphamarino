"use client"

import { useState, useTransition } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useToast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import { deleteAccess, saveAccess } from "@/lib/actions/accesses"
import { ACCESS_KINDS, PLATFORM_SUGGESTIONS, type AccessInput, type AccessPerson, type TeamAccess } from "@/lib/accesses/core"

export const selectClass = "h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring"

export function AccessDialog({ access, defaultPersonId, people, customers, platforms, onClose }: {
  access: TeamAccess | null
  defaultPersonId?: string
  people: AccessPerson[]
  customers: { id: string; name: string }[]
  platforms: string[]
  onClose: () => void
}) {
  const toast = useToast()
  const [pending, start] = useTransition()
  const [deleting, setDeleting] = useState(false)
  const [form, setForm] = useState<AccessInput>({
    profile_id: access?.profile_id ?? defaultPersonId ?? "",
    kind: access?.kind ?? "usuario",
    platform: access?.platform ?? "",
    account: access?.account ?? "",
    level: access?.level ?? "",
    customer_id: access?.customer_id ?? null,
    url: access?.url ?? "",
    removed_by: access?.removed_by ?? "",
    notes: access?.notes ?? "",
  })
  const set = (patch: Partial<AccessInput>) => setForm((f) => ({ ...f, ...patch }))
  const gone = !!access && !access.profile_id // se eliminó a la persona
  const device = form.kind === "equipo"
  const options = [...new Map([...platforms, ...PLATFORM_SUGGESTIONS].map((p) => [p.toLowerCase(), p])).values()]

  function save(another: boolean) {
    start(async () => {
      const r = await saveAccess(access?.id ?? null, form).catch(() => ({ error: "No se pudo guardar. Intenta de nuevo." }))
      if (r.error) return toast(r.error, "error")
      toast("Acceso guardado")
      if (!another) return onClose()
      // Para capturar varios seguidos: se queda la persona y el cliente.
      set({ platform: "", account: "", level: "", url: "", notes: "" })
      document.getElementById("access-platform")?.focus()
    })
  }

  function remove() {
    start(async () => {
      const r = await deleteAccess(access!.id).catch(() => ({ error: "No se pudo borrar. Intenta de nuevo." }))
      if (r.error) return toast(r.error, "error")
      toast("Registro borrado")
      onClose()
    })
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{access ? "Editar acceso" : "Agregar acceso"}</DialogTitle>
          <DialogDescription>No escribas contraseñas aquí, solo quién tiene acceso a qué.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(false) }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Persona">
              <select required={!gone} value={form.profile_id} onChange={(e) => set({ profile_id: e.target.value })} className={selectClass}>
                <option value="" disabled={!gone}>{gone ? `${access.holder_name} (ya no está)` : "Elige a la persona"}</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
              </select>
            </Field>
            <Field label="Tipo" hint={ACCESS_KINDS.find((k) => k.key === form.kind)?.hint}>
              <select value={form.kind} onChange={(e) => set({ kind: e.target.value as AccessInput["kind"] })} className={selectClass}>
                {ACCESS_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
              </select>
            </Field>
            <Field label={device ? "Equipo" : "Plataforma"}>
              <Input id="access-platform" required maxLength={120} list="access-platforms" value={form.platform} onChange={(e) => set({ platform: e.target.value })} />
              <datalist id="access-platforms">{options.map((p) => <option key={p} value={p} />)}</datalist>
            </Field>
            <Field label="Cliente">
              <select value={form.customer_id ?? ""} onChange={(e) => set({ customer_id: e.target.value || null })} className={selectClass}>
                <option value="">De la agencia</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label={device ? "Número de serie" : "Correo o usuario"}>
              <Input maxLength={200} value={form.account ?? ""} onChange={(e) => set({ account: e.target.value })} />
            </Field>
            {!device && (
              <Field label="Nivel">
                <Input maxLength={120} placeholder="Administrador, editor…" value={form.level ?? ""} onChange={(e) => set({ level: e.target.value })} />
              </Field>
            )}
            <Field label="Quién lo puede quitar">
              <Input maxLength={120} value={form.removed_by ?? ""} onChange={(e) => set({ removed_by: e.target.value })} />
            </Field>
            <Field label="Enlace para administrarlo">
              <Input type="url" maxLength={500} placeholder="https://" value={form.url ?? ""} onChange={(e) => set({ url: e.target.value })} />
            </Field>
          </div>
          <Field label="Notas">
            <textarea rows={2} maxLength={2000} value={form.notes ?? ""} onChange={(e) => set({ notes: e.target.value })}
              className={cn(selectClass, "h-auto py-2")} />
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            {access ? (
              <Button type="button" variant="ghost" className="mr-auto text-destructive" disabled={pending}
                onClick={() => (deleting ? remove() : setDeleting(true))}>
                {deleting ? "Sí, borrar el registro" : "Borrar"}
              </Button>
            ) : (
              <Button type="button" variant="outline" disabled={pending}
                onClick={(e) => { if (e.currentTarget.form?.reportValidity()) save(true) }}>
                Guardar y agregar otro
              </Button>
            )}
            <Button type="submit" disabled={pending}>{pending ? "Guardando…" : "Guardar"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  )
}
