"use client"

import { useState } from "react"
import { ArrowLeft, ChevronDown, Lightbulb, Play } from "lucide-react"
import { StoryCarousel, type StorySlide } from "@/components/share/story-carousel"
import { MediaLightbox } from "@/components/share/media-lightbox"
import { PieceViewer } from "./piece-viewer"
import { FeedbackForm } from "./feedback-form"
import { ReferenceStrip } from "./references"
import { changedLines, changesToText, type LineEdits } from "./script-edits"
import { Clamp, FUNNEL_STYLE, StatusBar, Thumb, TONE, plural } from "./ui"
import type { Portal } from "./use-portal"
import type { Concepto, Entry, Pieza, Servicio, Status } from "./types"

/** Vista de un concepto: estrategia en lenguaje claro + sus piezas por estado. */
export function ConceptView({ servicio, concepto, portal, onBack, onReview }: {
  servicio: Servicio
  concepto: Concepto
  portal: Portal
  onBack: () => void
  onReview: (entries: Entry[], startId?: string) => void
}) {
  const { getStatus, getFeedback, decide, countsOf } = portal
  const readonly = concepto.vigencia === "archivado"
  const piezas = concepto.piezas
  const by = (st: Status) => piezas.filter((p) => getStatus(p) === st)
  const pend = by("pendiente"), cam = by("cambios"), apr = by("aprobada")
  const k = countsOf(piezas)
  const guiones = piezas.filter((p) => p.tipo === "guion")
  const media = piezas.filter((p) => p.tipo !== "guion")
  const okG = guiones.filter((p) => getStatus(p) === "aprobada").length
  const okM = media.filter((p) => getStatus(p) === "aprobada").length
  const entryOf = (p: Pieza): Entry => ({ pieza: p, servicio, concepto })

  return (
    <div className="flex flex-col gap-6">
      <div>
        <button onClick={onBack} className="mb-3 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-p-mute transition hover:text-p-ink">
          <ArrowLeft className="h-3.5 w-3.5" /> Inicio
        </button>
        <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-p-mute">
          <i className="h-2 w-2 rounded-full" style={{ background: servicio.color ?? "#9aa1ad" }} />{servicio.nombre}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-[24px] font-semibold leading-tight tracking-tight text-p-ink sm:text-[28px]" style={{ fontFamily: "var(--font-heading)" }}>{concepto.nombre || "Concepto"}</h1>
          {concepto.angulo && <span className="rounded-md bg-p-navy px-2.5 py-1 text-[11px] font-semibold text-white">{concepto.angleEmoji ? `${concepto.angleEmoji} ` : ""}{concepto.angulo}</span>}
          {concepto.funnel && <span className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${FUNNEL_STYLE[concepto.funnelCode ?? ""] ?? "bg-p-sunken text-p-ink-2"}`}>{concepto.funnel}</span>}
        </div>
        {piezas.length > 0 && (
          <div className="mt-4 max-w-md"><StatusBar apr={k.apr} cam={k.cam} pend={k.pend} className="h-2" />
            <p className="mt-1.5 text-[12px] text-p-mute">{k.apr} de {k.total} aprobadas{k.cam ? ` · ${k.cam} en ajustes` : ""}{k.pend ? ` · ${k.pend} por revisar` : ""}</p>
          </div>
        )}
      </div>

      {concepto.vigencia === "archivado" && (
        <Banner icon="🗂️" tone="bg-p-sunken border-p-line text-p-ink-2"><b>Campaña de {concepto.mes}</b> — archivo de solo lectura. Estas piezas ya circularon.</Banner>
      )}
      {concepto.vigencia === "evergreen" && (
        <Banner icon="♾️" tone="bg-p-amber-soft border-p-amber-line text-p-amber"><b>Concepto Evergreen</b> — validado con resultados; se mantiene activo mes a mes.</Banner>
      )}

      <div className="grid items-start gap-7 xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* Por qué esta idea + mini historia. En celular va antes de las piezas. */}
        <aside className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-24 xl:order-2">
          {concepto.estrategia.porque && (
            <div className="rounded-2xl border border-p-line bg-p-surface p-5">
              <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-p-accent"><Lightbulb className="h-3.5 w-3.5" /> Por qué esta idea</p>
              <p className="mt-2.5 text-[13.5px] leading-relaxed text-p-ink-2"><Clamp text={concepto.estrategia.porque} lines={5} /></p>
            </div>
          )}
          <ConceptStory concepto={concepto} />
        </aside>

        <div className="flex min-w-0 flex-col gap-6 xl:order-1">
          {/* Flujo guion → pieza */}
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <Step label="Guiones" done={okG} total={guiones.length} />
            <span className="text-p-faint">→</span>
            <Step label="Piezas" done={okM} total={media.length} />
            <span className="ml-1 text-[11.5px] text-p-faint">Al aprobar un guion, producimos su pieza.</span>
          </div>

          {pend.length > 0 && !readonly && (
            <Group st="pendiente" count={pend.length} action={pend.length > 1 ? { label: `Revisar las ${pend.length} de corrido`, onClick: () => onReview(pend.map(entryOf)) } : undefined}>
              <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr))]">
                {pend.map((p) => (
                  <PieceCard key={p.id} pieza={p} status="pendiente" feedback={null} readonly={false}
                    onApprove={() => decide(p, "aprobada")} onChanges={(t) => decide(p, "cambios", t)} />
                ))}
              </div>
            </Group>
          )}

          {cam.length > 0 && (
            <Group st="cambios" count={cam.length} hint="Ya recibimos tus comentarios; te mostraremos la nueva versión aquí.">
              <div className="flex flex-col gap-2.5">
                {cam.map((p) => <CompactPiece key={p.id} pieza={p} status="cambios" feedback={getFeedback(p)} />)}
              </div>
            </Group>
          )}

          {pend.length > 0 && readonly && (
            <Group st="pendiente" count={pend.length}>
              <div className="flex flex-col gap-2.5">{pend.map((p) => <CompactPiece key={p.id} pieza={p} status="pendiente" feedback={null} />)}</div>
            </Group>
          )}

          {apr.length > 0 && (
            <Group st="aprobada" count={apr.length} collapsible defaultOpen={pend.length === 0 && cam.length === 0}>
              <ApprovedGrid piezas={apr} />
            </Group>
          )}
        </div>

      </div>
    </div>
  )
}

// Tamaño de letra según el largo, para la columna angosta.
const storyText = (t: string) =>
  `font-semibold tracking-tight ${t.length > 220 ? "text-[15px] leading-[1.4]" : t.length > 120 ? "text-[17px] leading-[1.35]" : "text-[20px] leading-[1.3]"}`

/** Mini historia del concepto: a quién le hablamos → el problema → la transformación. */
function ConceptStory({ concepto }: { concepto: Concepto }) {
  const e = concepto.estrategia
  const slides: StorySlide[] = []
  if (e.quien) slides.push({ key: "quien", label: "A quién le hablamos", bg: "linear-gradient(135deg,#0e1b3d,#1b2f6b)", body: <p className={storyText(e.quien)}>{e.quien}</p> })
  if (e.problema) slides.push({ key: "problema", label: "El problema", bg: "linear-gradient(135deg,#3a0f18,#8a2433)", body: <p className={storyText(e.problema)}>{e.problema}</p> })
  if (e.transformacion) slides.push({ key: "transformacion", label: "La transformación", bg: "linear-gradient(135deg,#052e24,#0b7a55)", body: <p className={storyText(e.transformacion)}>{e.transformacion}</p> })
  return <StoryCarousel title="La idea en tres pasos" slides={slides} size="sm" />
}

function Banner({ icon, tone, children }: { icon: string; tone: string; children: React.ReactNode }) {
  return <div className={`flex items-center gap-3 rounded-2xl border px-4 py-3 text-[12.5px] leading-relaxed ${tone}`}><span className="text-base">{icon}</span><span>{children}</span></div>
}

function Step({ label, done, total }: { label: string; done: number; total: number }) {
  if (!total) return <span className="rounded-full bg-p-sunken px-3 py-1.5 text-p-faint">{label} · aún no</span>
  const ok = done === total
  return <span className={`rounded-full px-3 py-1.5 font-semibold ${ok ? "bg-p-green-soft text-p-green" : "bg-p-sunken text-p-ink-2"}`}>{ok ? "✓ " : ""}{label} {done}/{total}</span>
}

function Group({ st, count, hint, action, collapsible, defaultOpen = true, children }: {
  st: Status; count: number; hint?: string; action?: { label: string; onClick: () => void }
  collapsible?: boolean; defaultOpen?: boolean; children: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  const t = TONE[st]
  return (
    <section>
      <div className="mb-3 flex items-center gap-2.5">
        <button type="button" onClick={collapsible ? () => setOpen((v) => !v) : undefined} className={`flex items-center gap-2.5 text-left ${collapsible ? "cursor-pointer" : "cursor-default"}`} aria-expanded={collapsible ? open : undefined}>
          <i className={`h-2 w-2 rounded-full ${t.dot}`} />
          <span className="text-[14px] font-semibold text-p-ink">{t.label}</span>
          <span className="text-[12.5px] font-semibold tabular-nums text-p-mute">{count}</span>
          {collapsible && <ChevronDown className={`h-4 w-4 text-p-faint transition-transform ${open ? "rotate-180" : ""}`} />}
        </button>
        {hint && <span className="hidden truncate text-[11.5px] text-p-faint md:block">{hint}</span>}
        {action && <button onClick={action.onClick} className="ml-auto rounded-full bg-p-navy px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:bg-p-navy-2">{action.label} →</button>}
      </div>
      {open && children}
    </section>
  )
}

/** Tarjeta de revisión en línea (para quien prefiere revisar pieza por pieza). */
function PieceCard({ pieza, status, feedback, readonly, onApprove, onChanges }: {
  pieza: Pieza; status: Status; feedback: string | null; readonly: boolean
  onApprove: () => void; onChanges: (text: string) => void
}) {
  const [changing, setChanging] = useState(false)
  const [edits, setEdits] = useState<LineEdits>({})
  const t = TONE[status]
  const isGuion = pieza.tipo === "guion"
  const canEdit = isGuion && status === "pendiente" && !readonly
  const changes = changedLines(pieza, edits)
  const hasEdits = changes.length > 0
  const editLine = (n: number, text: string | undefined) =>
    setEdits((prev) => {
      const { [n]: _old, ...rest } = prev
      void _old
      return text === undefined ? rest : { ...rest, [n]: text }
    })
  // Un «pedir cambios» normal: el comentario (si hay) + las líneas editadas, antes → después.
  const send = (text: string) => {
    const full = [text.trim(), changesToText(changes)].filter(Boolean).join("\n\n")
    if (!full) return
    onChanges(full)
    setEdits({})
    setChanging(false)
  }
  const hasRefs = isGuion && !!(pieza.referencias?.length || pieza.briefUrl)

  return (
    <article className={`overflow-hidden rounded-3xl border bg-p-surface ${status === "pendiente" && !readonly ? "border-p-amber-line shadow-[0_6px_24px_rgba(154,77,7,0.07)]" : "border-p-line"}`}>
      <header className="flex items-center gap-3 px-4 py-3.5">
        <Thumb pieza={pieza} className="h-11 w-9 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13.5px] font-semibold text-p-ink">{pieza.titulo}{pieza.nuevaVersion && <span className="ml-2 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700">nueva versión</span>}</h3>
          <p className="truncate text-[11.5px] text-p-mute">{pieza.sub}</p>
        </div>
        <span className={`shrink-0 rounded-full border px-2.5 py-1 text-[10.5px] font-semibold ${t.soft} ${t.line} ${t.text}`}>{t.short}</span>
      </header>
      {hasRefs && (
        <div className="border-t border-p-line px-4 py-3">
          <ReferenceStrip referencias={pieza.referencias} briefUrl={pieza.briefUrl} />
        </div>
      )}
      <div className="bg-p-bg px-4 py-5">
        {canEdit
          ? <PieceViewer pieza={pieza} height="min(60dvh, 560px)" edits={edits} onEdit={editLine} />
          : <PieceViewer pieza={pieza} height="min(52dvh, 440px)" />}
      </div>
      {status === "cambios" && feedback && (
        <p className="border-t border-p-rose-line bg-p-rose-soft px-4 py-3 text-[12.5px] leading-relaxed text-p-rose"><b>Tu comentario:</b> <span className="whitespace-pre-line">{feedback}</span></p>
      )}
      {status === "pendiente" && !readonly && (
        <footer className="border-t border-p-line p-4">
          {changing ? (
            <div className="flex flex-col gap-2">
              {hasEdits && <p className="text-[12px] text-p-amber">Se enviará junto con tus {changes.length === 1 ? "cambios a 1 línea" : `cambios a ${changes.length} líneas`}.</p>}
              <FeedbackForm pieza={pieza} onCancel={() => setChanging(false)} onSubmit={send} />
            </div>
          ) : hasEdits ? (
            <div className="flex flex-col gap-2.5">
              <p className="text-[12.5px] text-p-amber">Cambiaste {changes.length === 1 ? "1 línea" : `${changes.length} líneas`}.</p>
              <button onClick={() => send("")} className="rounded-2xl bg-p-amber-dot py-3 text-[13.5px] font-semibold text-p-ink transition hover:brightness-95">Enviar mis cambios</button>
              <div className="flex items-center justify-between text-[12px] font-medium text-p-mute">
                <button onClick={() => setChanging(true)} className="transition hover:text-p-ink">+ Agregar un comentario</button>
                <button onClick={() => setEdits({})} className="transition hover:text-p-ink">Descartar cambios</button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2.5">
              <button onClick={() => setChanging(true)} className="flex-1 rounded-2xl border border-p-line py-3 text-[13px] font-medium text-p-ink-2 transition hover:bg-p-sunken">Pedir cambios</button>
              <button onClick={onApprove} className="flex-[1.5] rounded-2xl bg-p-green-dot py-3 text-[13.5px] font-semibold text-white shadow-[0_6px_18px_rgba(16,185,129,0.3)] transition hover:brightness-95">
                {isGuion ? "Aprobar guion" : "Aprobar"}
              </button>
            </div>
          )}
        </footer>
      )}
    </article>
  )
}

/** Fila compacta: se expande a la tarjeta completa. */
function CompactPiece({ pieza, status, feedback }: { pieza: Pieza; status: Status; feedback: string | null }) {
  const [open, setOpen] = useState(false)
  const t = TONE[status]
  if (open) {
    return (
      <div>
        <button onClick={() => setOpen(false)} className="mb-2 text-[12px] font-semibold text-p-mute hover:text-p-ink">Contraer ↑</button>
        <PieceCard pieza={pieza} status={status} feedback={feedback} readonly onApprove={() => {}} onChanges={() => {}} />
      </div>
    )
  }
  return (
    <button onClick={() => setOpen(true)} className={`flex w-full items-start gap-3.5 rounded-2xl border bg-p-surface p-3 text-left transition hover:shadow-md ${t.line}`}>
      <Thumb pieza={pieza} className="h-[72px] w-14 shrink-0 rounded-xl" />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold text-p-ink">{pieza.titulo}{pieza.nuevaVersion && <span className="ml-2 text-[10.5px] font-semibold text-sky-700">nueva versión</span>}</span>
        {feedback ? <span className={`mt-1 block text-[12px] leading-snug ${t.text}`}><Clamp text={`Tu comentario: “${feedback}”`} /></span> : <span className="block text-[11.5px] text-p-mute">{pieza.sub}</span>}
      </span>
      <span className="shrink-0 pt-0.5 text-[11.5px] font-medium text-p-faint">Ver</span>
    </button>
  )
}

function ApprovedGrid({ piezas }: { piezas: Pieza[] }) {
  const [lightbox, setLightbox] = useState<Pieza | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const media = piezas.filter((p) => p.tipo !== "guion")
  const guiones = piezas.filter((p) => p.tipo === "guion")
  return (
    <div className="flex flex-col gap-3">
      {media.length > 0 && (
        <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-5">
          {media.map((p) => (
            <button key={p.id} onClick={() => p.mediaUrl && setLightbox(p)} className="group relative overflow-hidden rounded-2xl ring-1 ring-p-green-line transition hover:ring-2 hover:ring-p-green-dot" aria-label={`Ver ${p.titulo}`}>
              <Thumb pieza={p} className="aspect-[9/16] w-full" />
              <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-2.5 pb-2 pt-8 text-[10.5px] font-medium text-white">{p.titulo}</span>
              <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-p-green-dot text-[10px] text-white">✓</span>
              {p.tipo === "video" && <Play className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 text-white/90 drop-shadow" />}
            </button>
          ))}
        </div>
      )}
      {guiones.map((p) => openId === p.id ? (
        <div key={p.id}>
          <button onClick={() => setOpenId(null)} className="mb-2 text-[12px] font-semibold text-p-mute hover:text-p-ink">Contraer ↑</button>
          <PieceCard pieza={p} status="aprobada" feedback={null} readonly onApprove={() => {}} onChanges={() => {}} />
        </div>
      ) : (
        <button key={p.id} onClick={() => setOpenId(p.id)} className="flex w-full items-center gap-3 rounded-2xl border border-p-green-line bg-p-surface px-4 py-3 text-left transition hover:shadow-md">
          <Thumb pieza={p} className="h-10 w-8 shrink-0 rounded-md" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold text-p-ink">{p.titulo}</span>
            <span className="block truncate text-[11.5px] text-p-mute">{p.guion?.[0]?.t}</span>
          </span>
          <span className="shrink-0 text-[11.5px] text-p-faint">{plural(p.guion?.length ?? 0, "línea", "líneas")}</span>
        </button>
      ))}
      {lightbox?.mediaUrl && <MediaLightbox tipo={lightbox.tipo === "video" ? "video" : "imagen"} src={lightbox.mediaUrl} titulo={lightbox.titulo} onClose={() => setLightbox(null)} />}
    </div>
  )
}
