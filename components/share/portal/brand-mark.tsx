"use client"

import { useState } from "react"

/** Logo sobre una ficha clara: un logo oscuro o azul no se pierde como sobre fondo navy. */
export function LogoTile({ src, fallback, label }: { src: string | null; fallback: string; label: string }) {
  const [failed, setFailed] = useState(false)
  const show = src && !failed
  return (
    <span className={`flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl text-[12px] font-bold ${show ? "bg-white p-1 ring-1 ring-p-line" : "bg-p-navy text-white"}`}>
      {show ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={label} onError={() => setFailed(true)} className="h-full w-full object-contain" />
      ) : fallback}
    </span>
  )
}

/**
 * Sello de la barra superior: `Alpha Marino × Cliente`. Con logo del cliente
 * (Brand Brain) se co-brandea; sin él, solo se nombra al cliente.
 */
export function BrandMark({ logoUrl, clienteLogoUrl, clienteNombre }: { logoUrl: string | null; clienteLogoUrl: string | null; clienteNombre: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <LogoTile src={logoUrl} fallback="A" label="Alpha Marino" />
      <span className="hidden text-[14px] font-semibold tracking-tight sm:inline">Alpha Marino</span>
      {clienteLogoUrl ? (
        <>
          <span className="text-[15px] font-light text-p-faint" aria-hidden>×</span>
          <LogoTile src={clienteLogoUrl} fallback={clienteNombre.slice(0, 1).toUpperCase()} label={clienteNombre} />
          <span className="hidden max-w-[220px] truncate text-[14px] font-semibold tracking-tight md:inline">{clienteNombre}</span>
        </>
      ) : (
        <>
          <span className="hidden text-p-faint sm:inline">/</span>
          <span className="truncate text-[13px] text-p-mute">{clienteNombre}</span>
        </>
      )}
    </span>
  )
}
