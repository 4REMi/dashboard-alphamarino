"use client"

import { useState, useTransition, useEffect } from "react"
import type { ProjectIntegration } from "@/lib/types"
import { upsertProjectIntegration, deleteProjectIntegration } from "@/lib/actions/integrations"
import { getMetaAdAccounts } from "@/lib/actions/meta"
import { setProjectMetaWrite, type ProjectAiPermissions } from "@/lib/actions/ai-permissions"
import type { MetaAdAccount } from "@/lib/actions/meta"
import { Loader2, Search, Check, Unplug, ExternalLink, Bot, Lock } from "lucide-react"
import { SiMeta } from "@icons-pack/react-simple-icons"
import { cn } from "@/lib/utils"

interface Props {
  projectId: string
  integrations: ProjectIntegration[]
  canEdit: boolean
  /** Interruptor "La IA puede editar campañas"; null = no se muestra (empleados). */
  ai?: ProjectAiPermissions | null
  /** Solo admin mueve el interruptor. */
  canToggleAi?: boolean
}

export function IntegrationsCard({ projectId, integrations: initial, canEdit, ai = null, canToggleAi = false }: Props) {
  const [aiWrite, setAiWrite] = useState(ai?.metaWrite ?? false)
  const [aiSaving, setAiSaving] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)

  async function toggleAi() {
    const next = !aiWrite
    if (next && !confirm("¿Permitir que la IA (conector MCP) modifique las campañas de Meta de este proyecto? Aplica a subadmins; tú como admin siempre puedes.")) return
    setAiSaving(true)
    setAiError(null)
    setAiWrite(next)
    try {
      await setProjectMetaWrite(projectId, next)
    } catch (e) {
      setAiWrite(!next)
      setAiError(e instanceof Error ? e.message : "No se pudo guardar")
    } finally {
      setAiSaving(false)
    }
  }

  const [integration, setIntegration] = useState<ProjectIntegration | null>(
    initial.find((i) => i.platform === "meta") ?? null
  )
  const [isPending, startTransition] = useTransition()
  const [showPicker, setShowPicker] = useState(false)
  const [accounts, setAccounts] = useState<MetaAdAccount[]>([])
  const [loadingAccounts, setLoadingAccounts] = useState(false)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [search, setSearch] = useState("")

  function openPicker() {
    setShowPicker(true)
    setSearch("")
    if (accounts.length === 0) loadAccounts()
  }

  async function loadAccounts() {
    setLoadingAccounts(true)
    setAccountError(null)
    const { accounts: accs, error } = await getMetaAdAccounts()
    setAccounts(accs)
    if (error) setAccountError(error)
    setLoadingAccounts(false)
  }

  function selectAccount(account: MetaAdAccount) {
    startTransition(async () => {
      await upsertProjectIntegration(projectId, "meta", account.account_id, { name: account.name, business_name: account.business_name })
      setIntegration({
        id: integration?.id ?? crypto.randomUUID(),
        project_id: projectId,
        platform: "meta",
        account_id: account.account_id,
        extra: { name: account.name, business_name: account.business_name },
        created_at: integration?.created_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      setShowPicker(false)
    })
  }

  function handleDisconnect() {
    if (!confirm("¿Desconectar esta cuenta de Meta Ads?")) return
    startTransition(async () => {
      await deleteProjectIntegration(projectId, "meta")
      setIntegration(null)
    })
  }

  const filtered = accounts.filter((a) => {
    if (!search) return true
    const q = search.toLowerCase()
    return (
      a.name.toLowerCase().includes(q) ||
      (a.business_name?.toLowerCase().includes(q) ?? false) ||
      a.account_id.includes(q)
    )
  })

  const selectedAccount = integration
    ? accounts.find((a) => a.account_id === integration.account_id)
    : null
  const displayName = (integration?.extra as any)?.name ?? selectedAccount?.name ?? null
  const displayBusiness = (integration?.extra as any)?.business_name ?? selectedAccount?.business_name ?? null

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden">
      <div className="flex items-center justify-between px-5 py-3 border-b border-border">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground">Cuenta publicitaria</h3>
          {integration && (
            <span className="text-xs px-1.5 py-0.5 rounded-full bg-green-100 text-green-700 font-medium">
              Conectada
            </span>
          )}
        </div>
      </div>

      {/* Connected state */}
      {integration && !showPicker && (
        <div className="px-5 py-4">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-xl bg-[#0866FF] flex items-center justify-center shrink-0">
              <SiMeta color="white" size={22} title="Meta" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-foreground truncate">
                {displayName ?? "Meta Ads"}
              </p>
              <div className="flex items-center gap-2 mt-0.5">
                {displayBusiness && (
                  <span className="text-xs text-muted-foreground truncate">{displayBusiness}</span>
                )}
                <span className="text-xs text-muted-foreground font-mono">
                  act_{integration.account_id}
                </span>
              </div>
            </div>
            {canEdit && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={openPicker}
                  className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                >
                  Cambiar
                </button>
                <button
                  onClick={handleDisconnect}
                  disabled={isPending}
                  className="text-xs text-muted-foreground hover:text-destructive transition-colors"
                >
                  <Unplug className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
          {ai && (
            <div className="mt-4 flex items-start gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
              <Bot className={cn("mt-0.5 size-4 shrink-0", aiWrite ? "text-violet-600 dark:text-violet-400" : "text-muted-foreground")} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">La IA puede editar campañas</p>
                <p className="text-xs text-muted-foreground">
                  {aiWrite
                    ? "Subadmins pueden pausar, cambiar presupuesto y crear o editar anuncios desde su IA (MCP)."
                    : "Solo lectura: la IA de un subadmin puede ver las campañas, pero no modificarlas."}
                  {" "}Admin siempre puede.
                  {ai.updatedBy && ai.updatedAt && (
                    <> · Último cambio: {ai.updatedBy}, {new Date(ai.updatedAt).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" })}</>
                  )}
                </p>
                {aiError && <p className="mt-1 text-xs text-destructive">{aiError}</p>}
              </div>
              {canToggleAi ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={aiWrite}
                  aria-label="La IA puede editar campañas"
                  onClick={toggleAi}
                  disabled={aiSaving}
                  className={cn(
                    "relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-60",
                    aiWrite ? "bg-violet-600" : "bg-muted-foreground/30",
                  )}
                >
                  <span className={cn("inline-block size-4 rounded-full bg-white shadow transition-transform", aiWrite ? "translate-x-[18px]" : "translate-x-0.5")} />
                </button>
              ) : (
                <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title="Solo un admin puede cambiarlo">
                  <Lock className="size-3" aria-hidden />{aiWrite ? "Encendido" : "Apagado"}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Empty state */}
      {!integration && !showPicker && (
        <div className="px-5 py-6 text-center">
          <div className="w-12 h-12 rounded-xl bg-muted/50 flex items-center justify-center mx-auto mb-3">
            <span className="text-xl font-bold text-muted-foreground">𝕄</span>
          </div>
          <p className="text-sm text-muted-foreground mb-1">Sin cuenta publicitaria conectada</p>
          <p className="text-xs text-muted-foreground/60 mb-4">Conecta una cuenta de Meta Ads para sincronizar campañas</p>
          {canEdit && (
            <button
              onClick={openPicker}
              className="text-sm font-medium text-primary hover:text-primary/80 transition-colors"
            >
              Conectar cuenta
            </button>
          )}
        </div>
      )}

      {/* Account picker */}
      {showPicker && (
        <div className="border-t border-border">
          {/* Search */}
          <div className="px-4 py-3 border-b border-border">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
              <input
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar cuenta..."
                className="w-full rounded-lg border border-input bg-background pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </div>

          {/* Account list */}
          <div className="max-h-[280px] overflow-y-auto">
            {loadingAccounts ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                <Loader2 className="w-4 h-4 animate-spin" />
                Cargando cuentas…
              </div>
            ) : accountError ? (
              <div className="px-5 py-6 text-center">
                <p className="text-sm text-destructive mb-2">{accountError}</p>
                <button onClick={loadAccounts} className="text-xs text-primary hover:text-primary/80">
                  Reintentar
                </button>
              </div>
            ) : filtered.length === 0 ? (
              <p className="px-5 py-6 text-center text-sm text-muted-foreground">
                {search ? "Sin resultados" : "No se encontraron cuentas"}
              </p>
            ) : (
              <div className="divide-y divide-border">
                {filtered.map((account) => {
                  const isSelected = integration?.account_id === account.account_id
                  const isActive = account.account_status === 1
                  return (
                    <button
                      key={account.id}
                      type="button"
                      onClick={() => selectAccount(account)}
                      disabled={isPending}
                      className={cn(
                        "w-full flex items-center gap-3 px-5 py-3 text-left transition-colors",
                        isSelected ? "bg-primary/5" : "hover:bg-muted/50",
                      )}
                    >
                      <div className="w-8 h-8 rounded-lg bg-[#0866FF]/10 flex items-center justify-center shrink-0">
                        <SiMeta color="#0866FF" size={16} title="Meta" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-foreground truncate">{account.name}</span>
                          {!isActive && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 font-medium shrink-0">
                              Inactiva
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5">
                          {account.business_name && (
                            <span className="text-xs text-muted-foreground truncate">{account.business_name}</span>
                          )}
                          <span className="text-xs text-muted-foreground/60 font-mono">
                            act_{account.account_id}
                          </span>
                        </div>
                      </div>
                      {isSelected && (
                        <Check className="w-4 h-4 text-primary shrink-0" />
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="px-4 py-3 border-t border-border bg-muted/20 flex justify-end">
            <button
              onClick={() => setShowPicker(false)}
              className="text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
