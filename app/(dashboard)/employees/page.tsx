import { createClient } from "@/lib/supabase/server"
import { getEmployees } from "@/lib/actions/employees"
import { getPositions } from "@/lib/actions/config"
import { EmployeeForm } from "@/components/employees/employee-form"
import Link from "next/link"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { Mail, Phone, Briefcase } from "lucide-react"
import type { Profile, Position } from "@/lib/types"
import { getTranslations } from "next-intl/server"

export default async function EmployeesPage() {
  const t = await getTranslations("team")
  const tRoles = await getTranslations("roles")
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const { data: currentProfile } = await supabase.from("profiles").select("role").eq("id", user!.id).single()
  const isAdmin = currentProfile?.role === "admin"

  const [employees, positions] = await Promise.all([
    getEmployees() as Promise<Profile[]>,
    getPositions() as Promise<Position[]>,
  ])

  // Suspendidos al final (el orden por nombre se conserva).
  employees.sort((a, b) => Number(!!a.suspended_at) - Number(!!b.suspended_at))

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">{t("title")}</h1>
          <p className="text-muted-foreground text-sm mt-1">{employees.length} {t("title").toLowerCase()}</p>
        </div>
        {isAdmin && (
          <div className="flex items-center gap-2">
            <Link href="/employees/nomina" className="h-9 px-3 rounded-md border border-border text-sm inline-flex items-center hover:bg-muted">Nómina</Link>
            <EmployeeForm positions={positions} />
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {employees.map((employee) => {
          const initials = employee.full_name
            .split(" ")
            .map((n) => n[0])
            .join("")
            .toUpperCase()
            .slice(0, 2)

          return (
            <Link key={employee.id} href={`/employees/${employee.id}`}>
              <Card className={`hover:shadow-md transition-shadow cursor-pointer ${employee.suspended_at ? "opacity-60" : ""}`}>
                <CardContent className="p-5">
                  <div className="flex items-start gap-4">
                    <Avatar className="h-12 w-12">
                      {employee.avatar_url ? (
                        <img src={employee.avatar_url} alt={employee.full_name} className="aspect-square h-full w-full object-cover" />
                      ) : (
                        <AvatarFallback className="text-base font-semibold">{initials}</AvatarFallback>
                      )}
                    </Avatar>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold truncate">{employee.full_name}</p>
                        <Badge
                          variant={employee.role === "admin" ? "default" : employee.role === "subadmin" ? "info" : "secondary"}
                          className="flex-shrink-0 text-xs"
                        >
                          {tRoles(employee.role as "admin" | "subadmin" | "employee")}
                        </Badge>
                        {employee.suspended_at && <Badge variant="destructive" className="flex-shrink-0 text-xs">{t("suspended")}</Badge>}
                      </div>
                      {(employee.position_obj?.name ?? employee.position) && (
                        <p className="flex items-center gap-1 text-xs text-muted-foreground mt-1">
                          <Briefcase className="w-3 h-3" />
                          {employee.position_obj?.name ?? employee.position}
                        </p>
                      )}
                      {employee.email && (
                        <p className="flex items-center gap-1 text-xs text-muted-foreground mt-0.5 truncate">
                          <Mail className="w-3 h-3 flex-shrink-0" />
                          {employee.email}
                        </p>
                      )}
                      {employee.phone && (
                        <p className="flex items-center gap-1 text-xs text-muted-foreground mt-0.5">
                          <Phone className="w-3 h-3" />
                          {employee.phone}
                        </p>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </Link>
          )
        })}
      </div>

      {employees.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <p>{t("noMembers")}</p>
          {isAdmin && (
            <p className="text-sm mt-2">{t("invite")}</p>
          )}
        </div>
      )}
    </div>
  )
}
