import { redirect } from "next/navigation"

// Las cotizaciones ahora viven dentro de cada venta.
export default function QuotesPage() {
  redirect("/ventas")
}
