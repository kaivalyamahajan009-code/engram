import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Edit3,
  GitMerge,
  Quote,
  Scale,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react"
import { useEffect, useState } from "react"
import { api } from "../api/client"
import {
  AgentBadge,
  ScopeBadge,
  StatusBadge,
  TierBadge,
  TrustBadge,
} from "../components/Badges"
import { useToast } from "../components/Toast"
import type { ConflictDetail, ReviewQueueItem, ScopeKind } from "../types"
import { formatRelativeTime, formatShortDateTime } from "../utils/format"

interface ReviewQueueProps {
  initialTab?: "approvals" | "conflicts"
  telemetryCount: number
  onMutated: () => void
}

const SCOPES: ScopeKind[] = ["session", "project", "workspace", "global"]

export function ReviewQueue({
  initialTab = "approvals",
  telemetryCount,
  onMutated,
}: ReviewQueueProps) {
  const { pushToast } = useToast()
  const [tab, setTab] = useState<"approvals" | "conflicts">(initialTab)
  const [stateFilter, setStateFilter] = useState<"open" | "resolved">("open")
  const [reviews, setReviews] = useState<ReviewQueueItem[]>([])
  const [conflicts, setConflicts] = useState<ConflictDetail[]>([])
  const [loading, setLoading] = useState(true)

  // Per-review interactive state
  const [editingReviewId, setEditingReviewId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState("")
  const [scopeOverride, setScopeOverride] = useState<Record<string, ScopeKind>>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  // Per-conflict merge editor state
  const [mergingConflictId, setMergingConflictId] = useState<string | null>(null)
  const [mergeDraft, setMergeDraft] = useState("")

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const loadData = async () => {
    setLoading(true)
    try {
      const [revRes, confRes] = await Promise.all([
        api.listReviews(stateFilter),
        api.listConflicts(stateFilter),
      ])
      setReviews(revRes.items)
      setConflicts(confRes.items)
    } catch (err) {
      pushToast("Failed to load review queue", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadData()
  }, [stateFilter])

  const handleResolveReview = async (
    item: ReviewQueueItem,
    decision: "approve" | "reject",
    editedContent?: string,
  ) => {
    setBusyId(item.id)
    try {
      const targetScope = scopeOverride[item.id] ?? item.target_scope
      await api.resolveReview(item.id, {
        decision,
        edited_content: editedContent,
        target_scope: targetScope,
        note:
          decision === "approve"
            ? editedContent
              ? "Edited & approved in dashboard"
              : "Approved in dashboard"
            : "Rejected in dashboard",
      })
      setEditingReviewId(null)
      pushToast(
        decision === "approve"
          ? `Approved memory into ${targetScope} scope`
          : "Rejected proposed memory",
        {
          kind: decision === "approve" ? "success" : "info",
          description:
            "Preference pair logged to training_telemetry for Phase 3 librarian tuning.",
        },
      )
      await loadData()
      onMutated()
    } catch (err) {
      pushToast("Failed to resolve review item", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setBusyId(null)
    }
  }

  const handleResolveConflict = async (
    conf: ConflictDetail,
    action: "keep_a" | "keep_b" | "keep_both" | "merge",
  ) => {
    if (action === "merge" && mergingConflictId !== conf.id) {
      setMergingConflictId(conf.id)
      setMergeDraft(`${conf.memory_a.content}\n\n${conf.memory_b.content}`)
      return
    }
    setBusyId(conf.id)
    try {
      await api.resolveConflict(conf.id, {
        action,
        winner_memory_id:
          action === "keep_a"
            ? conf.memory_a_id
            : action === "keep_b"
              ? conf.memory_b_id
              : undefined,
        merged_content: action === "merge" ? mergeDraft : undefined,
        note: `Resolved via ${action}`,
      })
      setMergingConflictId(null)
      pushToast(`Resolved conflict on ${conf.slot_key}`, {
        kind: "success",
        description:
          action === "keep_both"
            ? "Preserved both memories with scope shadowing."
            : action === "merge"
              ? "Merged into a unified human-trust memory."
              : "Superseded losing assertion cleanly in bi-temporal history.",
      })
      await loadData()
      onMutated()
    } catch (err) {
      pushToast("Failed to resolve conflict", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Controls + Telemetry Notice */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-hairline surface-card p-1">
          <button
            type="button"
            onClick={() => setTab("approvals")}
            aria-pressed={tab === "approvals"}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
              tab === "approvals"
                ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                : "text-secondary hover:text-primary"
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
            {stateFilter === "open" ? "Pending Approvals" : "Resolved Approvals"}
            <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-300 tabular-nums">
              {reviews.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTab("conflicts")}
            aria-pressed={tab === "conflicts"}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
              tab === "conflicts"
                ? "bg-rose-500/15 text-rose-600 dark:text-rose-300"
                : "text-secondary hover:text-primary"
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5 text-rose-500" />
            {stateFilter === "open" ? "Contested Conflicts [CONTESTED]" : "Resolved Conflicts"}
            <span className="rounded-full bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-600 dark:text-rose-300 tabular-nums">
              {conflicts.length}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-3">
          <div className="inline-flex rounded-lg border border-hairline surface-card p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setStateFilter("open")}
              aria-pressed={stateFilter === "open"}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                stateFilter === "open"
                  ? "bg-elevated text-primary shadow-sm"
                  : "text-muted hover:text-primary"
              }`}
            >
              Open
            </button>
            <button
              type="button"
              onClick={() => setStateFilter("resolved")}
              aria-pressed={stateFilter === "resolved"}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                stateFilter === "resolved"
                  ? "bg-elevated text-primary shadow-sm"
                  : "text-muted hover:text-primary"
              }`}
            >
              Resolved
            </button>
          </div>
        </div>
      </div>

      {/* Phase 3 Training Telemetry Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-500/20 bg-indigo-500/[0.06] px-4 py-2.5 text-xs">
        <div className="flex items-center gap-2 text-secondary">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
          <span>
            Every approve, inline edit, rejection, and conflict resolution logs a structured preference pair to{" "}
            <code className="rounded bg-indigo-500/12 px-1 py-0.5 font-mono text-[11px] text-indigo-600 dark:text-indigo-300">
              training_telemetry
            </code>{" "}
            for future Phase 3 librarian tuning.
          </span>
        </div>
        <span className="font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-300 tabular-nums">
          {telemetryCount} pairs logged
        </span>
      </div>

      {loading ? (
        <div className="space-y-3">
          <div className="h-44 animate-pulse rounded-xl surface-card" />
          <div className="h-44 animate-pulse rounded-xl surface-card" />
        </div>
      ) : tab === "approvals" ? (
        reviews.length === 0 ? (
          <div className="surface-card flex flex-col items-center justify-center rounded-2xl py-16 text-center">
            <CheckCircle2 className="h-9 w-9 text-emerald-500" />
            <h3 className="mt-3 text-sm font-semibold text-primary">
              {stateFilter === "open"
                ? "Approval queue is clear"
                : "No resolved approvals yet"}
            </h3>
            <p className="mt-1 max-w-sm text-xs text-muted">
              {stateFilter === "open"
                ? "All cross-scope agent proposals have been triaged. New promotions from session or project to workspace/global will appear here."
                : "Approved and rejected items will appear here for auditability."}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {reviews.map((item) => {
              const isEditing = editingReviewId === item.id
              const selectedScope = scopeOverride[item.id] ?? item.target_scope
              const busy = busyId === item.id
              return (
                <div
                  key={item.id}
                  className="surface-card rounded-xl p-5 transition hover:border-strong"
                >
                  {/* Meta Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <AgentBadge agent={item.agent_kind} />
                      <TrustBadge trust={item.trust} />
                      <TierBadge tier={item.tier} />
                      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                        <ScopeBadge scope={item.from_scope} />
                        <ArrowRight className="h-3 w-3" />
                        <ScopeBadge scope={selectedScope} />
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted font-mono tabular-nums">
                      <span>conf {Math.round(item.confidence * 100)}%</span>
                      <span>·</span>
                      <span>imp {item.importance}/10</span>
                      <span>·</span>
                      <span>{formatRelativeTime(item.created_at)}</span>
                    </div>
                  </div>

                  {/* Proposed Content */}
                  <div className="mt-3.5">
                    {isEditing ? (
                      <div className="space-y-2">
                        <label className="text-[11px] font-medium text-secondary">
                          Edit memory content before approving (upgrades trust to human):
                        </label>
                        <textarea
                          autoFocus
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault()
                              setEditingReviewId(null)
                            } else if (
                              e.key === "Enter" &&
                              (e.metaKey || e.ctrlKey) &&
                              editDraft.trim() &&
                              !busy
                            ) {
                              e.preventDefault()
                              void handleResolveReview(item, "approve", editDraft)
                            }
                          }}
                          aria-label="Edited memory content"
                          rows={3}
                          className="w-full rounded-lg border border-indigo-500/40 surface-elevated p-3 text-sm text-primary focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                    ) : (
                      <p className="text-[14px] font-medium leading-relaxed text-primary">
                        {item.content}
                      </p>
                    )}
                    <p className="mt-1.5 text-xs text-secondary">{item.context}</p>
                  </div>

                  {/* Review Reason + Provenance Quote */}
                  <div className="mt-3.5 grid grid-cols-1 gap-3 lg:grid-cols-2">
                    <div className="rounded-lg border border-hairline surface-elevated px-3 py-2.5 text-xs">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                        Review Reason
                      </div>
                      <p className="mt-1 text-secondary">{item.review_reason}</p>
                    </div>
                    {item.quote && (
                      <div className="rounded-lg border border-hairline surface-elevated px-3 py-2.5 text-xs">
                        <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                          <Quote className="h-3 w-3" />
                          Verbatim Provenance Quote
                        </div>
                        <p className="mt-1 italic text-primary">“{item.quote}”</p>
                      </div>
                    )}
                  </div>

                  {/* Action Footer */}
                  {stateFilter === "open" ? (
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3.5">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="text-muted">Target scope:</span>
                        <select
                          value={selectedScope}
                          onChange={(e) =>
                            setScopeOverride((prev) => ({
                              ...prev,
                              [item.id]: e.target.value as ScopeKind,
                            }))
                          }
                          className="rounded-lg border border-hairline surface-elevated px-2.5 py-1 text-xs font-medium text-primary focus:border-indigo-500/50 focus:outline-none"
                        >
                          {SCOPES.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setEditingReviewId(null)}
                              className="rounded-lg border border-hairline surface-elevated px-3 py-1.5 text-xs font-medium text-secondary hover:text-primary"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={busy || !editDraft.trim()}
                              onClick={() =>
                                handleResolveReview(item, "approve", editDraft)
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Save Edit & Approve
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleResolveReview(item, "reject")}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-50"
                            >
                              <X className="h-3.5 w-3.5" />
                              Reject
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setEditingReviewId(item.id)
                                setEditDraft(item.content)
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline surface-elevated px-3 py-1.5 text-xs font-medium text-primary transition hover:border-strong"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Inline Edit & Approve
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleResolveReview(item, "approve")}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Approve
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 flex items-center justify-between border-t border-hairline pt-3 text-xs text-muted">
                      <span>
                        Decision:{" "}
                        <strong className="capitalize text-primary">
                          {item.decision}
                        </strong>{" "}
                        {item.resolution_note ? `— ${item.resolution_note}` : ""}
                      </span>
                      <span className="font-mono">
                        {formatRelativeTime(item.resolved_at)}
                      </span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )
      ) : conflicts.length === 0 ? (
        <div className="surface-card flex flex-col items-center justify-center rounded-2xl py-16 text-center">
          <Scale className="h-9 w-9 text-emerald-500" />
          <h3 className="mt-3 text-sm font-semibold text-primary">
            {stateFilter === "open"
              ? "Zero contested conflicts"
              : "No resolved conflicts yet"}
          </h3>
          <p className="mt-1 max-w-sm text-xs text-muted">
            {stateFilter === "open"
              ? "All semantic slots are consistent across your agents and workspaces."
              : "Resolved conflict decisions will be audited here."}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {conflicts.map((conf) => {
            const isMerging = mergingConflictId === conf.id
            const busy = busyId === conf.id
            return (
              <div
                key={conf.id}
                className="surface-card overflow-hidden rounded-xl border-rose-500/25"
              >
                {/* Conflict Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-rose-500/[0.06] px-5 py-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <StatusBadge status="conflicted" />
                    <code className="rounded-md border border-hairline surface-card px-2 py-0.5 font-mono text-xs font-semibold text-primary">
                      {conf.slot_key}
                    </code>
                  </div>
                  <span className="font-mono text-[11px] text-muted">
                    Detected {formatRelativeTime(conf.created_at)}
                  </span>
                </div>

                <div className="p-5">
                  <p className="mb-4 text-xs text-secondary">{conf.reason}</p>

                  {/* Side-by-Side Comparison */}
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {[
                      { label: "Memory A", mem: conf.memory_a, accent: "border-sky-500/30" },
                      { label: "Memory B", mem: conf.memory_b, accent: "border-violet-500/30" },
                    ].map(({ label, mem, accent }) => (
                      <div
                        key={mem.id}
                        className={`rounded-xl border ${accent} surface-elevated p-4`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-slate-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary">
                              {label}
                            </span>
                            <span className="font-mono text-[11px] text-muted">
                              {mem.id}
                            </span>
                          </div>
                          <AgentBadge agent={mem.agent_kind} />
                        </div>

                        <p className="mt-3 text-[13.5px] font-medium leading-relaxed text-primary">
                          {mem.content}
                        </p>
                        <p className="mt-1.5 text-xs text-muted">{mem.context}</p>

                        {mem.quote && (
                          <div className="mt-3 rounded-lg border border-hairline surface-card px-3 py-2 text-xs italic text-secondary">
                            “{mem.quote}”
                          </div>
                        )}

                        <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-hairline pt-2.5 text-[11px] text-muted font-mono tabular-nums">
                          <ScopeBadge scope={mem.scope} />
                          <TrustBadge trust={mem.trust} />
                          <span>ev:{mem.evidence_type}</span>
                          <span>conf:{Math.round(mem.confidence * 100)}%</span>
                          <span>valid:{formatShortDateTime(mem.valid_from)}</span>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Merge Editor */}
                  {isMerging && (
                    <div className="mt-4 rounded-xl border border-indigo-500/35 surface-elevated p-4">
                      <label className="text-xs font-semibold text-primary">
                        Custom Merged Content (creates a new human-trust record superseding both A & B):
                      </label>
                      <textarea
                        value={mergeDraft}
                        onChange={(e) => setMergeDraft(e.target.value)}
                        rows={3}
                        className="mt-2 w-full rounded-lg border border-hairline surface-card p-3 text-sm text-primary focus:border-indigo-500/50 focus:outline-none"
                      />
                    </div>
                  )}

                  {/* Conflict Action Bar */}
                  {stateFilter === "open" ? (
                    <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-hairline pt-4">
                      {isMerging ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setMergingConflictId(null)}
                            className="rounded-lg border border-hairline surface-elevated px-3 py-1.5 text-xs font-medium text-secondary hover:text-primary"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy || !mergeDraft.trim()}
                            onClick={() => handleResolveConflict(conf, "merge")}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                          >
                            <GitMerge className="h-3.5 w-3.5" />
                            Confirm Merge Resolution
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResolveConflict(conf, "keep_a")}
                            className="rounded-lg border border-sky-500/30 bg-sky-500/12 px-3 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 transition hover:bg-sky-500/20 disabled:opacity-50"
                          >
                            Keep A (Supersede B)
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResolveConflict(conf, "keep_b")}
                            className="rounded-lg border border-violet-500/30 bg-violet-500/12 px-3 py-1.5 text-xs font-semibold text-violet-700 dark:text-violet-300 transition hover:bg-violet-500/20 disabled:opacity-50"
                          >
                            Keep B (Supersede A)
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResolveConflict(conf, "keep_both")}
                            className="rounded-lg border border-hairline surface-elevated px-3 py-1.5 text-xs font-medium text-primary transition hover:border-strong disabled:opacity-50"
                          >
                            Keep Both (Scope Shadowing)
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResolveConflict(conf, "merge")}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
                          >
                            <GitMerge className="h-3.5 w-3.5" />
                            Merge Custom
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="mt-4 flex items-center justify-between border-t border-hairline pt-3 text-xs text-muted">
                      <span>
                        Resolution:{" "}
                        <strong className="font-mono text-primary">
                          {conf.resolution_action}
                        </strong>
                      </span>
                      <span className="font-mono">
                        {formatRelativeTime(conf.resolved_at)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
