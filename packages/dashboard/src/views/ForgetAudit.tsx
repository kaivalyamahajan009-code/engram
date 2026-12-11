import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileCheck2,
  Fingerprint,
  RefreshCw,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
} from "lucide-react"
import { useEffect, useState } from "react"
import type { FormEvent } from "react"
import { api } from "../api/client"
import { AgentBadge, ScopeBadge, StatusBadge } from "../components/Badges"
import { useToast } from "../components/Toast"
import type {
  DeletionReceipt,
  MemoryRecord,
  ReplayVerificationResult,
  SettingsResponse,
  SuppressionsResponse,
} from "../types"
import { formatRelativeTime, formatShortDateTime } from "../utils/format"

interface ForgetAuditProps {
  onMutated: () => void
}

export function ForgetAudit({ onMutated }: ForgetAuditProps) {
  const { pushToast } = useToast()

  // Step 1 & 2 Erasure state
  const [forgetQuery, setForgetQuery] = useState("")
  const [forgetScope, setForgetScope] = useState("all")
  const [previewing, setPreviewing] = useState(false)
  const [candidates, setCandidates] = useState<MemoryRecord[] | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [reason, setReason] = useState("")
  const [purgeSources, setPurgeSources] = useState(true)
  const [armedConfirm, setArmedConfirm] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [lastReceipt, setLastReceipt] = useState<DeletionReceipt | null>(null)

  // Suppressions & Ledger state
  const [suppressions, setSuppressions] = useState<SuppressionsResponse | null>(
    null,
  )
  const [replaying, setReplaying] = useState(false)
  const [replayResult, setReplayResult] =
    useState<ReplayVerificationResult | null>(null)

  // Settings state
  const [settings, setSettings] = useState<SettingsResponse | null>(null)
  const [savingSettings, setSavingSettings] = useState(false)

  const loadAuditAndSettings = async () => {
    try {
      const [sup, set] = await Promise.all([
        api.getSuppressions(),
        api.getSettings(),
      ])
      setSuppressions(sup)
      setSettings(set)
    } catch (err) {
      pushToast("Failed to load audit ledger & settings", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }

  useEffect(() => {
    void loadAuditAndSettings()
  }, [])

  useEffect(() => {
    if (!armedConfirm) return
    const t = window.setTimeout(() => setArmedConfirm(false), 8000)
    return () => window.clearTimeout(t)
  }, [armedConfirm])

  const handlePreviewForget = async (e: FormEvent) => {
    e.preventDefault()
    setPreviewing(true)
    setArmedConfirm(false)
    try {
      const res = await api.previewForget({
        query: forgetQuery.trim() || undefined,
        scope: forgetScope === "all" ? undefined : forgetScope,
      })
      setCandidates(res.candidates)
      setSelectedIds(new Set(res.candidates.map((c) => c.id)))
      if (res.candidates.length === 0) {
        pushToast("No matching active memories found for preview", {
          kind: "info",
        })
      }
    } catch (err) {
      pushToast("Preview query failed", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setPreviewing(false)
    }
  }

  const toggleCandidate = (id: string) => {
    setArmedConfirm(false)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleExecuteForget = async () => {
    const ids = Array.from(selectedIds)
    if (ids.length === 0 || !reason.trim()) return
    if (!armedConfirm) {
      setArmedConfirm(true)
      return
    }
    setExecuting(true)
    try {
      const receipt = await api.executeForget({
        ids,
        reason: reason.trim(),
        purge_sources: purgeSources,
        confirm: true,
      })
      setLastReceipt(receipt)
      setCandidates(null)
      setSelectedIds(new Set())
      setReason("")
      setArmedConfirm(false)
      pushToast(`Erased ${receipt.deleted_count} memory record(s)`, {
        kind: "warning",
        description: `Deletion generation #${receipt.deletion_generation} · ${receipt.suppressions_created} hash suppressions written.`,
      })
      await loadAuditAndSettings()
      onMutated()
    } catch (err) {
      pushToast("Forget execution failed", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setExecuting(false)
    }
  }

  const handleReplayLedger = async () => {
    setReplaying(true)
    try {
      const res = await api.replaySuppressions()
      setReplayResult(res)
      pushToast("Suppression ledger replay verified", {
        kind: "success",
        description: res.message,
      })
    } catch (err) {
      pushToast("Ledger replay failed", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setReplaying(false)
    }
  }

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault()
    if (!settings) return
    setSavingSettings(true)
    try {
      const updated = await api.patchSettings({
        daily_cost_cap_usd: Number(settings.daily_cost_cap_usd),
        daily_token_cap: Number(settings.daily_token_cap),
        llm_model: settings.llm_model,
        synthesis_model: settings.synthesis_model,
        embedding_model: settings.embedding_model,
        reranker_mode: settings.reranker_mode,
        vault_sync_enabled: settings.vault_sync_enabled,
        public_oauth_enabled: settings.public_oauth_enabled,
      })
      setSettings(updated)
      pushToast("Runtime settings & spend caps saved", {
        description: `Daily cap: $${updated.daily_cost_cap_usd.toFixed(2)} · Model: ${updated.llm_model}`,
      })
      onMutated()
    } catch (err) {
      pushToast("Failed to update settings", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setSavingSettings(false)
    }
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Safe 2-Step Erasure Console */}
      <section className="surface-card overflow-hidden rounded-2xl border-rose-500/20">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-rose-500/[0.04] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Trash2 className="h-4 w-4 text-rose-500" />
            <div>
              <h2 className="text-sm font-semibold text-primary">
                Safe 2-Step Erasure Console
              </h2>
              <p className="text-xs text-muted">
                Preview exact matching memories before irreversible deletion and hash/shingle suppression.
              </p>
            </div>
          </div>
          <span className="rounded-md border border-hairline surface-card px-2 py-1 font-mono text-[11px] text-secondary tabular-nums">
            gen #{suppressions?.deletion_generation ?? 0}
          </span>
        </div>

        <div className="p-5 space-y-4">
          {/* Step 1: Preview Query */}
          <form
            onSubmit={handlePreviewForget}
            className="flex flex-wrap items-end gap-3"
          >
            <label className="flex-1 min-w-[220px]">
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-muted">
                Step 1 · Search Memories to Erase
              </span>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  value={forgetQuery}
                  onChange={(e) => setForgetQuery(e.target.value)}
                  placeholder="Keyword, slot key, secret pattern, or memory ID (leave blank to inspect scope)..."
                  className="w-full rounded-lg border border-hairline surface-elevated py-2 pr-3 pl-9 text-xs text-primary placeholder:text-muted focus:border-rose-500/50 focus:outline-none"
                />
              </div>
            </label>

            <label className="w-40">
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-muted">
                Scope Filter
              </span>
              <select
                value={forgetScope}
                onChange={(e) => setForgetScope(e.target.value)}
                className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-2 text-xs text-primary"
              >
                <option value="all">All scopes</option>
                <option value="global">global</option>
                <option value="workspace">workspace</option>
                <option value="project">project</option>
                <option value="session">session</option>
                <option value="agent_private">agent_private</option>
              </select>
            </label>

            <button
              type="submit"
              disabled={previewing}
              className="rounded-lg border border-strong surface-elevated px-4 py-2 text-xs font-semibold text-primary transition hover:border-rose-500/40 disabled:opacity-50"
            >
              {previewing ? "Scanning..." : "Preview Affected Records"}
            </button>
          </form>

          {/* Step 2: Inspect Candidates + Execute */}
          {candidates !== null && (
            <div className="rounded-xl border border-hairline surface-elevated p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-primary">
                  Step 2 · Affected Records ({selectedIds.size} of {candidates.length} selected)
                </div>
                {candidates.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedIds(
                        selectedIds.size === candidates.length
                          ? new Set()
                          : new Set(candidates.map((c) => c.id)),
                      )
                    }
                    className="text-xs text-indigo-500 dark:text-indigo-400 hover:underline"
                  >
                    {selectedIds.size === candidates.length
                      ? "Deselect all"
                      : "Select all"}
                  </button>
                )}
              </div>

              {candidates.length === 0 ? (
                <p className="text-xs text-muted">
                  Zero records matched that query.
                </p>
              ) : (
                <>
                  <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                    {candidates.map((c) => {
                      const checked = selectedIds.has(c.id)
                      return (
                        <label
                          key={c.id}
                          className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-xs transition ${
                            checked
                              ? "border-rose-500/35 bg-rose-500/[0.06]"
                              : "border-hairline surface-card opacity-65"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCandidate(c.id)}
                            className="mt-0.5 accent-rose-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-semibold text-primary">
                                {c.id}
                              </span>
                              <ScopeBadge scope={c.scope} />
                              <StatusBadge status={c.status} />
                              <AgentBadge agent={c.agent_kind} />
                            </div>
                            <p className="mt-1 text-primary">{c.content}</p>
                          </div>
                        </label>
                      )
                    })}
                  </div>

                  <div className="grid grid-cols-1 gap-3 border-t border-hairline pt-3.5 md:grid-cols-2">
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-secondary">
                        Erasure Audit Reason (required)
                      </span>
                      <input
                        value={reason}
                        onChange={(e) => {
                          setReason(e.target.value)
                          setArmedConfirm(false)
                        }}
                        placeholder="e.g. Scrub leaked token / remove outdated customer PII"
                        className="w-full rounded-lg border border-hairline surface-card px-3 py-2 text-xs text-primary focus:border-rose-500/50 focus:outline-none"
                      />
                    </label>

                    <label className="flex items-center gap-2.5 self-end rounded-lg border border-hairline surface-card px-3 py-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={purgeSources}
                        onChange={(e) => setPurgeSources(e.target.checked)}
                        className="accent-rose-500"
                      />
                      <span className="text-primary">
                        Also purge retained source excerpts (<code>purge_sources</code>)
                      </span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {armedConfirm ? (
                      <div className="flex items-center gap-2 text-xs font-medium text-rose-600 dark:text-rose-300">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        Click confirm again to permanently forget {selectedIds.size} record(s) and bump deletion generation.
                      </div>
                    ) : (
                      <span className="text-[11px] text-muted">
                        Writes non-reversible SHA-256 + shingle suppression entries to prevent re-ingestion.
                      </span>
                    )}

                    <button
                      type="button"
                      disabled={
                        executing || selectedIds.size === 0 || !reason.trim()
                      }
                      onClick={() => void handleExecuteForget()}
                      className={`rounded-lg px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-45 ${
                        armedConfirm
                          ? "bg-rose-600 hover:bg-rose-500 ring-2 ring-rose-500/40"
                          : "bg-rose-600/85 hover:bg-rose-600"
                      }`}
                    >
                      {executing
                        ? "Executing..."
                        : armedConfirm
                          ? `Confirm Irreversible Forget (${selectedIds.size})`
                          : `Execute Forget (${selectedIds.size})`}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Deletion Receipt Card */}
          {lastReceipt && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.07] p-4 animate-modal-in">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  <FileCheck2 className="h-4 w-4" />
                  DeletionReceipt Issued · {lastReceipt.receipt_id}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(
                      JSON.stringify(lastReceipt, null, 2),
                    )
                    pushToast("Copied DeletionReceipt JSON")
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 surface-card px-2 py-1 text-[11px] font-medium text-primary"
                >
                  <Copy className="h-3 w-3" />
                  Copy JSON
                </button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5 font-mono text-xs sm:grid-cols-4">
                <div>
                  <span className="block text-[10px] text-muted">Generation</span>
                  <span className="font-semibold text-primary">
                    #{lastReceipt.deletion_generation}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-muted">Deleted</span>
                  <span className="font-semibold text-primary">
                    {lastReceipt.deleted_count} record(s)
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-muted">Suppressions</span>
                  <span className="font-semibold text-primary">
                    +{lastReceipt.suppressions_created} hashes
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-muted">Sources Purged</span>
                  <span className="font-semibold text-primary">
                    {lastReceipt.sources_purged ? "Yes" : "No"}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Active Hash & Shingle Suppression Ledger + Settings Split */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Suppression Ledger */}
        <section className="surface-card overflow-hidden rounded-2xl xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-4">
            <div className="flex items-center gap-2">
              <Fingerprint className="h-4 w-4 text-indigo-400" />
              <div>
                <h2 className="text-sm font-semibold text-primary">
                  Hash & Shingle Suppression Ledger
                </h2>
                <p className="text-xs text-muted">
                  Monotonic generation #{suppressions?.deletion_generation ?? 0} · non-reversible hashes block resurrected echoes.
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={replaying}
              onClick={() => void handleReplayLedger()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/12 px-3 py-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-300 transition hover:bg-indigo-500/20 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${replaying ? "animate-spin" : ""}`}
              />
              {replaying ? "Replaying..." : "Replay Ledger (Verify Restore)"}
            </button>
          </div>

          {replayResult && (
            <div className="mx-5 mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.07] px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-semibold">Restore Compliance Verified</div>
                <p className="mt-0.5 text-secondary">{replayResult.message}</p>
              </div>
            </div>
          )}

          <div className="overflow-x-auto p-5 pt-4">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-hairline text-[10px] uppercase tracking-wider text-muted">
                  <th className="pb-2 font-semibold">Content Hash (SHA-256)</th>
                  <th className="pb-2 font-semibold">Shingles</th>
                  <th className="pb-2 font-semibold">Scope</th>
                  <th className="pb-2 font-semibold">Gen</th>
                  <th className="pb-2 font-semibold text-right">Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {suppressions && suppressions.items.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-muted">
                      No suppressions yet. Forgotten memories leave a non-reversible hash here.
                    </td>
                  </tr>
                )}
                {(suppressions?.items ?? []).map((sup) => (
                  <tr key={sup.id}>
                    <td className="py-2.5 pr-3">
                      <code className="font-mono text-[11px] text-primary">
                        {sup.content_hash.slice(0, 18)}…
                      </code>
                      <div className="text-[11px] text-muted truncate max-w-xs">
                        {sup.reason}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-secondary tabular-nums">
                      {sup.shingle_count}
                    </td>
                    <td className="py-2.5 pr-3">
                      <ScopeBadge scope={sup.scope} />
                    </td>
                    <td className="py-2.5 pr-3 font-mono font-semibold text-primary tabular-nums">
                      #{sup.deletion_generation}
                    </td>
                    <td className="py-2.5 text-right font-mono text-[11px] text-muted whitespace-nowrap">
                      {formatRelativeTime(sup.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Audit Ledger History */}
            {(suppressions?.ledger?.length ?? 0) > 0 && (
              <div className="mt-5 border-t border-hairline pt-4">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Deletion Audit Ledger
                </div>
                <div className="space-y-2">
                  {suppressions!.ledger.slice(0, 5).map((entry) => (
                    <div
                      key={entry.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline surface-elevated px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono font-semibold text-primary">
                          gen #{entry.deletion_generation}
                        </span>
                        <span className="text-muted">·</span>
                        <span className="truncate text-secondary">
                          {entry.reason}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 font-mono text-[10px] text-muted tabular-nums">
                        <span>{entry.actor}</span>
                        <span>{entry.deleted_count} del</span>
                        {entry.sources_purged && (
                          <span className="rounded bg-rose-500/12 px-1.5 py-0.5 text-rose-500">
                            sources purged
                          </span>
                        )}
                        <span>{formatShortDateTime(entry.created_at)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Settings & Spend Circuit Breaker Panel */}
        <section className="surface-card rounded-2xl p-5 xl:col-span-5">
          <div className="flex items-center justify-between border-b border-hairline pb-3.5">
            <div className="flex items-center gap-2">
              <Settings2 className="h-4 w-4 text-indigo-400" />
              <div>
                <h2 className="text-sm font-semibold text-primary">
                  Settings & Spend Circuit Breaker
                </h2>
                <p className="text-xs text-muted">
                  Runtime budget caps, LLM routing, and vault mirror controls.
                </p>
              </div>
            </div>
          </div>

          {!settings ? (
            <div className="py-12 text-center text-xs text-muted">
              Loading runtime settings...
            </div>
          ) : (
            <form onSubmit={handleSaveSettings} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Daily USD Cap ($)
                  </span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    value={settings.daily_cost_cap_usd}
                    onChange={(e) =>
                      setSettings((s) =>
                        s
                          ? { ...s, daily_cost_cap_usd: parseFloat(e.target.value) || 0 }
                          : s,
                      )
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Daily Token Cap
                  </span>
                  <input
                    type="number"
                    step="10000"
                    min="10000"
                    value={settings.daily_token_cap}
                    onChange={(e) =>
                      setSettings((s) =>
                        s
                          ? { ...s, daily_token_cap: parseInt(e.target.value, 10) || 0 }
                          : s,
                      )
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Primary LLM Model
                  </span>
                  <input
                    value={settings.llm_model}
                    onChange={(e) =>
                      setSettings((s) => (s ? { ...s, llm_model: e.target.value } : s))
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Synthesis Model
                  </span>
                  <input
                    value={settings.synthesis_model}
                    onChange={(e) =>
                      setSettings((s) =>
                        s ? { ...s, synthesis_model: e.target.value } : s,
                      )
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Embedding Model
                  </span>
                  <input
                    value={settings.embedding_model}
                    onChange={(e) =>
                      setSettings((s) =>
                        s ? { ...s, embedding_model: e.target.value } : s,
                      )
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Reranker Mode
                  </span>
                  <select
                    value={settings.reranker_mode}
                    onChange={(e) =>
                      setSettings((s) =>
                        s
                          ? {
                              ...s,
                              reranker_mode: e.target
                                .value as SettingsResponse["reranker_mode"],
                            }
                          : s,
                      )
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-2 text-xs text-primary"
                  >
                    <option value="hybrid">hybrid (BM25 + Vector)</option>
                    <option value="cross-encoder">cross-encoder</option>
                    <option value="bm25-only">bm25-only (zero-vector)</option>
                  </select>
                </label>
              </div>

              <div className="space-y-2.5 pt-1">
                <label className="flex items-center justify-between rounded-xl border border-hairline surface-elevated px-3.5 py-2.5 text-xs cursor-pointer">
                  <div>
                    <div className="font-medium text-primary">
                      Obsidian Vault Sync Mirror
                    </div>
                    <div className="text-[11px] text-muted">
                      Export active semantic memories as frontmatter Markdown
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.vault_sync_enabled}
                    onChange={(e) =>
                      setSettings((s) =>
                        s ? { ...s, vault_sync_enabled: e.target.checked } : s,
                      )
                    }
                    className="h-4 w-4 accent-indigo-500"
                  />
                </label>

                <label className="flex items-center justify-between rounded-xl border border-hairline surface-elevated px-3.5 py-2.5 text-xs cursor-pointer">
                  <div>
                    <div className="font-medium text-primary">
                      Public OAuth 2.1 Discovery
                    </div>
                    <div className="text-[11px] text-muted">
                      Keep disabled for Tailscale-private single-operator installs
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.public_oauth_enabled}
                    onChange={(e) =>
                      setSettings((s) =>
                        s ? { ...s, public_oauth_enabled: e.target.checked } : s,
                      )
                    }
                    className="h-4 w-4 accent-indigo-500"
                  />
                </label>
              </div>

              {/* Training Telemetry Counter */}
              <div className="flex items-center justify-between rounded-xl border border-indigo-500/25 bg-indigo-500/[0.06] px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2 text-secondary">
                  <ShieldCheck className="h-4 w-4 text-indigo-400" />
                  <span>Collected training_telemetry pairs</span>
                </div>
                <span className="font-mono text-sm font-semibold text-indigo-600 dark:text-indigo-300 tabular-nums">
                  {settings.telemetry_count}
                </span>
              </div>

              <button
                type="submit"
                disabled={savingSettings}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {savingSettings ? "Saving Settings..." : "Save Runtime Settings"}
              </button>
            </form>
          )}
        </section>
      </div>
    </div>
  )
}
