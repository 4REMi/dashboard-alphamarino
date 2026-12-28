import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { loadSales } from "@/lib/sales/deals"
import { SalesHub } from "@/components/sales/sales-hub"
import type { CatalogOffer } from "@/components/sales/shared"

// Ventas (solo admin): una ficha por venta, espejo de GHL. ?venta=<id> abre
// esa venta (lo usan la extensión y los avisos).
export default async function SalesPage({ searchParams }: { searchParams: Promise<{ venta?: string }> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") redirect("/")
  const db = createAdminClient()
  const [{ venta }, data, offers] = await Promise.all([
    searchParams, loadSales(db),
    db.from("service_offers").select("id, category, name, price, currency").eq("status", "active").order("category").order("name"),
  ])
  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-bold">Ventas</h1>
      <SalesHub data={data} offers={(offers.data ?? []) as CatalogOffer[]} initialSale={typeof venta === "string" ? venta : null} />
    </div>
  )
}
