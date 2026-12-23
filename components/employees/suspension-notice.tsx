import Link from "next/link"
import { createAdminClient } from "@/lib/supabase/admin"
import { suspensionImpact } from "@/lib/suspension"
import type { Profile } from "@/lib/types"

// Aviso en la ficha de una persona suspendida (la página solo lo muestra a
// admin): desde cuándo, por qué, y lo que la suspensión no resuelve sola.
export async function SuspensionNotice({ profile }: { profile: Profile }) {
  const [impact, by] = await Promise.all([
    suspensionImpact(profile.id).catch(() => null),
    profile.suspended_by
      ? createAdminClient().from("profiles").select("full_name").eq("id", profile.suspended_by).maybeSingle().then((r) => r.data?.full_name as string | undefined)
      : Promise.resolve(undefined),
  ])
  const since = new Date(profile.suspended_at!).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Mexico_City" })

  return (
    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm space-y-3">
      <div>
        <p className="font-semibold">Suspendido desde el {since}{by ? ` por ${by}` : ""}</p>
        <p className="text-muted-foreground">
          {profile.suspended_reason ? `Motivo: ${profile.suspended_reason}` : "Sin motivo registrado."}
        </p>
        <p className="text-muted-foreground">No tiene acceso a nada; sus datos siguen aquí.</p>
      </div>
      {!impact && <p className="text-destructive">No se pudieron cargar sus tareas y salario.</p>}
      {impact?.salaryActive && (
        <p>Su salario sigue activo en <Link href="/employees/nomina" className="underline">Nómina</Link>. Si ya no aplica, desactívalo abajo en Compensación.</p>
      )}
      {impact && (impact.openTasks.length ? (
        <div>
          <p className="font-medium">Tareas abiertas por reasignar ({impact.openTasks.length})</p>
          <ul className="mt-1 space-y-1 max-h-64 overflow-y-auto">
            {impact.openTasks.map((t) => (
              <li key={t.id}>
                {t.title}
                <span className="text-muted-foreground">
                  {" · "}
                  {t.project ? <Link href={`/projects/${t.project.id}`} className="underline">{t.project.name}</Link> : "personal"}
                  {t.due_date ? ` · vence ${t.due_date}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : <p className="text-muted-foreground">No tiene tareas abiertas.</p>)}
    </div>
  )
}
