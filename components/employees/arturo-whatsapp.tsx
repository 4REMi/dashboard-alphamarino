"use client"

import { useState, useTransition } from "react"
import { setArturoWhatsapp } from "@/lib/actions/arturo-directo"

interface Props {
  enabled: boolean
  phone: string | null
}

// Interruptor de «Arturo por WhatsApp» en la ficha propia (solo admin).
export function ArturoWhatsapp({ enabled: initial, phone }: Props) {
  const [enabled, setEnabled] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function toggle(next: boolean) {
    setError(null)
    startTransition(async () => {
      try {
        await setArturoWhatsapp(next)
        setEnabled(next)
      } catch (e) {
        setError(e instanceof Error ? e.message : "No se pudo guardar")
      }
    })
  }

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm font-medium">Resumen de la mañana</p>
          <p className="text-xs text-muted-foreground">
            Cada día a las 8:30 a.m. Arturo revisa los grupos de WhatsApp y te escribe directo
            {phone ? <> al <span className="font-medium text-foreground">{phone}</span></> : null}
            {" "}con lo nuevo de cada proyecto y lo que espera tu aprobación. Cuesta alrededor de 1 peso por grupo con mensajes nuevos (queda en Costos).
          </p>
          {!phone && <p className="text-xs text-amber-600">Agrega tu teléfono en tu perfil para poder activarlo.</p>}
        </div>
        <button
          type="button"
          onClick={() => toggle(!enabled)}
          disabled={isPending || (!phone && !enabled)}
          className={`relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none disabled:opacity-60 ${
            enabled ? "bg-primary" : "bg-muted-foreground/30"
          }`}
          role="switch"
          aria-checked={enabled}
          aria-label="Arturo por WhatsApp"
        >
          <span
            className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition duration-200 ${
              enabled ? "translate-x-4" : "translate-x-0"
            }`}
          />
        </button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}
