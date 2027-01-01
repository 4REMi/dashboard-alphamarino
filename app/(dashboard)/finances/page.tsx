import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { createClient } from "@/lib/supabase/server"
import { getIncome, getPendingMonthlyFees, getProjectExpenses, getRecurringExpenses } from "@/lib/actions/finances"
import { getProjects } from "@/lib/actions/projects"
import { getTeamCost } from "@/lib/actions/payroll"
import { todayMx } from "@/lib/finance/month"
import { can } from "@/lib/permissions"
import { FinanceHub } from "@/components/finances/finance-hub"
import type { Income, Project, ProjectExpense, RecurringExpense } from "@/lib/types"

export default async function FinancesPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const { data: profile } = await supabase.from("profiles").select("role, permissions").eq("id", user!.id).single()
  if (!can(profile, "view_global_finances")) redirect("/")

  const today = todayMx()
  const [t, income, recurring, projectExpenses, projects, pendingFees, teamCost] = await Promise.all([
    getTranslations("finances"),
    getIncome(),
    getRecurringExpenses(),
    getProjectExpenses(),
    getProjects(),
    getPendingMonthlyFees(),
    // Solo el admin ve nómina (si no, getTeamCost lanza y se oculta).
    profile?.role === "admin" ? getTeamCost(today.slice(0, 7)).catch(() => null) : null,
  ])

  return (
    <FinanceHub
      title={t("title")}
      data={{
        today, pendingFees, teamCost,
        income: income as Income[], recurring: recurring as RecurringExpense[],
        projectExpenses: projectExpenses as ProjectExpense[], projects: projects as Project[],
      }}
    />
  )
}
