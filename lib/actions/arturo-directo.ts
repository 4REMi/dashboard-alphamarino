"use server"

import { revalidatePath } from "next/cache"
import { requireRole } from "@/lib/auth/guards"
import { createAdminClient } from "@/lib/supabase/admin"

// «Arturo por WhatsApp»: la propia persona (por ahora solo admin) acepta que
// el número de los agentes le escriba directo al teléfono de su ficha (p. ej.
// el resumen de la mañana, lib/inbox/watcher-digest.ts). Solo sobre uno
// mismo: nadie activa los mensajes de otro.
export async function setArturoWhatsapp(enabled: boolean): Promise<void> {
  const me = await requireRole(["admin"])
  const db = createAdminClient()
  if (enabled) {
    const { data } = await db.from("profiles").select("phone").eq("id", me).single()
    if (!String(data?.phone ?? "").trim()) throw new Error("Primero agrega tu teléfono en tu ficha (Editar perfil).")
  }
  const { error } = await db.from("profiles").update({ arturo_whatsapp: !!enabled }).eq("id", me)
  if (error) throw new Error(error.message)
  revalidatePath(`/employees/${me}`)
}
