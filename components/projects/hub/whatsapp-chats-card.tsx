import { MessageCircle, Users } from "lucide-react"
import type { ProjectWhatsappChat } from "@/lib/actions/whatsapp-chats"

const MODE_LABEL: Record<ProjectWhatsappChat["mode"], string> = {
  auto: "Decide solo",
  bitacora: "Todo a la bitácora",
  tareas: "Solo tareas",
}

// Chats de WhatsApp ligados a este proyecto por el piloto de la extensión.
// Solo lectura: se configuran desde WhatsApp Web → 🤖 Piloto.
// Ver docs/agent-guides/piloto-whatsapp.md.
export function WhatsappChatsCard({ chats }: { chats: ProjectWhatsappChat[] }) {
  return (
    <div className="rounded-xl border border-border bg-card p-5 space-y-3">
      <div>
        <h3 className="text-sm font-semibold flex items-center gap-2"><MessageCircle className="w-4 h-4" /> Chats de WhatsApp</h3>
        <p className="text-xs text-muted-foreground">Ligados por el piloto de la extensión. Se configuran desde WhatsApp Web → 🤖 Piloto.</p>
      </div>
      <ul className="divide-y divide-border">
        {chats.map((c) => (
          <li key={c.id} className="py-2 flex items-center justify-between gap-3 text-sm">
            <div className="min-w-0">
              <div className="font-medium truncate flex items-center gap-1.5">
                {c.isGroup && <Users className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />}
                {c.name}
              </div>
              <div className="text-xs text-muted-foreground">
                {[MODE_LABEL[c.mode], c.assigneeName && `tareas a ${c.assigneeName}`, c.autoProcess ? "procesa al abrir" : null, c.autoCreate ? "crea lo seguro solo" : "todo se aprueba"].filter(Boolean).join(" · ")}
              </div>
            </div>
            {c.pending > 0 && (
              <span className="text-xs rounded-full bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300 px-2 py-0.5 whitespace-nowrap">
                {c.pending} por aprobar
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
