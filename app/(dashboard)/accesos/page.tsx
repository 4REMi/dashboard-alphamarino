import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { getAccessOverview } from "@/lib/accesses/queries"
import { AccessBoard } from "@/components/accesses/access-board"

// Accesos y activos (solo role = 'admin', ni subadmin). Guía: docs/agent-guides/accesos.md
export default async function AccessesPage({ searchParams }: { searchParams: Promise<{ persona?: string }> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") redirect("/")

  const [{ persona }, data] = await Promise.all([searchParams, getAccessOverview()])

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold">Accesos</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Qué tiene cada persona, dentro y fuera del dashboard. Solo lo ven los administradores.
        </p>
      </div>
      {data.ready
        ? <AccessBoard key={persona ?? ""} data={data} initialPerson={persona} />
        : <p className="rounded-lg border p-4 text-sm">Falta correr la migración <code>157_accesos.sql</code> en Supabase para activar esta sección.</p>}
    </div>
  )
}
