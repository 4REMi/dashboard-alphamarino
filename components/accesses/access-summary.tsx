import Link from "next/link"
import { activeAccessesOf } from "@/lib/accesses/queries"
import { kindInfo } from "@/lib/accesses/core"

// Resumen en la ficha de la persona (la página solo lo muestra a admin).
export async function AccessSummary({ profileId, suspended }: { profileId: string; suspended: boolean }) {
  const items = await activeAccessesOf(profileId).catch(() => undefined)
  if (items === undefined) return <p className="text-sm text-destructive">No se pudieron cargar sus accesos.</p>
  return (
    <div className="space-y-3 text-sm">
      {!items?.length ? (
        <p className="text-muted-foreground">Nada registrado fuera del dashboard.</p>
      ) : (
        <>
          {suspended && <p className="text-destructive">Está suspendido y le quedan {items.length} por quitar.</p>}
          <ul className="space-y-1">
            {items.map((a) => (
              <li key={a.id}>{a.platform}<span className="text-muted-foreground"> · {[kindInfo(a.kind).label, a.level].filter(Boolean).join(" · ")}</span></li>
            ))}
          </ul>
        </>
      )}
      <Link href={`/accesos?persona=${profileId}`} className="inline-block underline">Ver y editar en Accesos</Link>
    </div>
  )
}
