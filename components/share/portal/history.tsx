"use client"

import { useState } from "react"
import { ChevronDown } from "lucide-react"
import { plural } from "./ui"
import type { Concepto, PortalData, Servicio } from "./types"

/** Ciclos anteriores: resumen del periodo y sus conceptos (solo lectura). */
export function History({ data, openConcept }: { data: PortalData; openConcept: (s: Servicio, c: Concepto) => void }) {
  const [openLabel, setOpenLabel] = useState<string | null>(null)

  const byCycle = new Map<string, { s: Servicio; c: Concepto }[]>()
  for (const s of data.servicios) {
    for (const c of s.conceptos.filter((x) => x.vigencia === "archivado")) {
      const key = c.mes ?? "Sin fecha"
      if (!byCycle.has(key)) byCycle.set(key, [])
      byCycle.get(key)!.push({ s, c })
    }
  }
  const ordered = [...byCycle.entries()].sort((a, b) => ((data.ciclosResumen[a[0]]?.inicio ?? "") < (data.ciclosResumen[b[0]]?.inicio ?? "") ? 1 : -1))

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-[24px] font-semibold tracking-tight text-p-ink sm:text-[28px]" style={{ fontFamily: "var(--font-heading)" }}>Historial</h1>
        <p className="mt-1.5 text-[13.5px] text-p-mute">Lo que trabajamos en ciclos anteriores. Es solo de consulta.</p>
      </div>

      {ordered.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-p-line bg-p-surface px-6 py-14 text-center">
          <p className="text-[14px] font-medium text-p-ink-2">Aún no hay ciclos anteriores</p>
          <p className="mt-1 text-[12.5px] text-p-faint">Cuando termine el ciclo actual lo encontrarás aquí.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {ordered.map(([label, list]) => {
            const r = data.ciclosResumen[label]
            const open = openLabel === label
            return (
              <section key={label} className="overflow-hidden rounded-3xl border border-p-line bg-p-surface">
                <button onClick={() => setOpenLabel(open ? null : label)} className="flex w-full items-center gap-4 px-5 py-4 text-left" aria-expanded={open}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-p-ink">{label}</span>
                    <span className="mt-0.5 block text-[12px] text-p-mute">{plural(list.length, "concepto", "conceptos")}</span>
                  </span>
                  {r?.inversion != null && <Mini label="Invertido" value={`$${r.inversion.toLocaleString("en-US", { maximumFractionDigits: 0 })}`} />}
                  {r?.resultados != null && <Mini label="Resultados" value={r.resultados.toLocaleString("en-US")} />}
                  <ChevronDown className={`h-4 w-4 shrink-0 text-p-faint transition-transform ${open ? "rotate-180" : ""}`} />
                </button>
                {open && (
                  <ul className="divide-y divide-p-line border-t border-p-line">
                    {list.map(({ s, c }) => (
                      <li key={c.id}>
                        <button onClick={() => openConcept(s, c)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-p-bg">
                          <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color ?? "#9aa1ad" }} />
                          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-p-ink">{c.nombre}</span>
                          <span className="shrink-0 text-[11.5px] text-p-faint">{plural(c.piezas.length, "pieza", "piezas")}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <span className="hidden text-right sm:block">
      <span className="block text-[15px] font-semibold tabular-nums text-p-ink">{value}</span>
      <span className="block text-[10.5px] text-p-faint">{label}</span>
    </span>
  )
}
