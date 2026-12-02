"use client"

import { useState } from "react"
import { Copy, Check } from "lucide-react"
import type { AdCloneLine } from "@/lib/types"

interface Props {
  lines: AdCloneLine[]
  brandName: string | null
}

export function CopyScriptButton({ lines, brandName }: Props) {
  const [copied, setCopied] = useState(false)

  function handleCopy() {
    const header = brandName ? `${brandName} — Guión adaptado\n${"─".repeat(40)}\n\n` : ""
    const body = lines
      .map((line, i) => `${i + 1}. ${line.adapted}`)
      .join("\n\n")
    navigator.clipboard.writeText(header + body).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    })
  }

  return (
    <button
      onClick={handleCopy}
      className={`inline-flex h-9 items-center gap-2 rounded-xl border px-4 text-[13px] font-semibold shadow-sm transition ${
        copied ? "border-p-green-line bg-p-green-soft text-p-green" : "border-p-line bg-white text-p-ink-2 hover:border-p-faint hover:bg-p-bg"
      }`}
    >
      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      {copied ? "Copiado" : "Copiar guión"}
    </button>
  )
}
