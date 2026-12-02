"use client"

import { useEffect } from "react"

export function PrintButton({ auto = true, label = "Imprimir / Guardar PDF" }: { auto?: boolean; label?: string }) {
  // Abre el diálogo de impresión solo al llegar (con un respiro para que
  // carguen fuentes e imágenes). En el portal del cliente no se abre solo.
  useEffect(() => {
    if (!auto) return
    const t = setTimeout(() => window.print(), 1200)
    return () => clearTimeout(t)
  }, [auto])
  return (
    <button onClick={() => window.print()} className="px-4 py-2 rounded-lg bg-[#1565C0] text-white text-sm font-semibold">
      {label}
    </button>
  )
}
