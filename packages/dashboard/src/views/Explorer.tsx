import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Check,
  Clock,
  Copy,
  Edit3,
  GitCommitHorizontal,
  History,
  Pin,
  Plus,
  Quote,
  RotateCcw,
  Search,
  ShieldCheck,
  Tag,
  Trash2,
  X,
} from "lucide-react"
import { useEffect, useState } from "react"
import type { FormEvent } from "react"
import { api } from "../api/client"
import {
  AgentBadge,
  EntityTypeBadge,
  FsrsPill,
  ScopeBadge,
  StatusBadge,
  TierBadge,
  TrustBadge,
} from "../components/Badges"
import { useToast } from "../components/Toast"
import type {
  CreateHumanMemoryPayload,
  MemoryDetailResponse,
  MemoryKind,
  MemoryRecord,
  MemoryTier,
  ProjectRecord,
  ScopeKind,
} from "../types"
import {
  formatRelativeTime,
  formatShortDateTime,
  toDatetimeLocalValue,
} from "../utils/format"
import { useEscapeKey } from "../utils/useEscapeKey"

interface ExplorerProps {
  selectedMemoryId?: string | null
  openAddModalSignal?: number
  onClearSelection?: () => void
  onOpenConflicts?: () => void
  onMutated: () => void
}

const DRAWER_EXIT_MS = 170

const SCOPE_OPTIONS = ["all", "global", "workspace", "project", "session", "agent_private"]
const TIER_OPTIONS = ["all", "working", "episodic", "semantic", "procedural", "prospective"]
const KIND_OPTIONS = [
  "all",
  "fact",
  "preference",
  "decision",
  "procedure",
  "gotcha",
  "event",
  "open-loop",
  "condensed",
  "project-context",
  "goal",
]
const STATUS_OPTIONS = [
  "all",
  "active",
  "pending_review",
  "conflicted",
  "superseded",
  "dormant",
  "invalidated",
  "rejected",
]
const AGENT_OPTIONS = [
  "all",
  "human",
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "gemini-cli",
  "antigravity",
]

export function Explorer({
  selectedMemoryId,
  openAddModalSignal,
  onClearSelection,
  onOpenConflicts,
  onMutated,
}: ExplorerProps) {
  const { pushToast } = useToast()

  // Filter state
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState("all")
  const [tier, setTier] = useState("all")
  const [kind, setKind] = useState("all")
  const [status, setStatus] = useState("all")
  const [agent, setAgent] = useState("all")
  const [asOfLocal, setAsOfLocal] = useState("")

  const [items, setItems] = useState<MemoryRecord[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [projects, setProjects] = useState<ProjectRecord[]>([])

  // Inspector drawer state
  const [activeId, setActiveId] = useState<string | null>(selectedMemoryId ?? null)
  const [detail, setDetail] = useState<MemoryDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [drawerMode, setDrawerMode] = useState<"view" | "edit" | "supersede" | "forget">("view")
  const [editContent, setEditContent] = useState("")
  const [editScope, setEditScope] = useState<ScopeKind>("project")
  const [supersedeContent, setSupersedeContent] = useState("")
  const [supersedeReason, setSupersedeReason] = useState("")
  const [forgetReason, setForgetReason] = useState("")
  const [drawerBusy, setDrawerBusy] = useState(false)
  const [drawerClosing, setDrawerClosing] = useState(false)

  // Add Human Memory Modal
  const [addOpen, setAddOpen] = useState(false)
  const [newMem, setNewMem] = useState<CreateHumanMemoryPayload>({
    content: "",
    context: "",
    scope: "global",
    tier: "semantic",
    kind: "preference",
    workspace: "personal",
    project_id: "",
    subject: "",
    attribute: "",
    importance: 8,
    pinned: true,
    is_user_rule: true,
  })
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    if (selectedMemoryId) {
      setActiveId(selectedMemoryId)
    }
  }, [selectedMemoryId])

  useEffect(() => {
    if (openAddModalSignal && openAddModalSignal > 0) {
      setAddOpen(true)
    }
  }, [openAddModalSignal])

  useEffect(() => {
    void api.listProjects().then((r) => setProjects(r.items)).catch(() => {})
  }, [])

  const loadMemories = async () => {
    setLoading(true)
    try {
      const asOfIso = asOfLocal ? new Date(asOfLocal).toISOString() : undefined
      const res = await api.listMemories({
        q: query,
        scope,
        tier,
        kind,
        status,
        agent,
        as_of: asOfIso,
        limit: 100,
      })
      setItems(res.items)
      setTotal(res.total)
    } catch (err) {
      pushToast("Failed to query memories", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadMemories()
    }, 120)
    return () => window.clearTimeout(t)
  }, [query, scope, tier, kind, status, agent, asOfLocal])

  const loadDetail = async (id: string) => {
    setDetailLoading(true)
    setDrawerMode("view")
    try {
      const d = await api.getMemoryDetail(id)
      setDetail(d)
      setEditContent(d.memory.content)
      setEditScope(d.memory.scope)
      setSupersedeContent(d.memory.content)
      setSupersedeReason("")
      setForgetReason("")
    } catch (err) {
      pushToast("Could not load memory detail", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setDetailLoading(false)
    }
  }

  useEffect(() => {
    if (activeId) {
      void loadDetail(activeId)
    } else {
      setDetail(null)
    }
  }, [activeId])

  const closeDrawer = () => {
    if (drawerClosing) return
    setDrawerClosing(true)
    window.setTimeout(() => {
      setActiveId(null)
      setDrawerClosing(false)
      onClearSelection?.()
    }, DRAWER_EXIT_MS)
  }

  useEscapeKey(Boolean(activeId) && !addOpen, closeDrawer)
  useEscapeKey(addOpen, () => setAddOpen(false))

  const handleQuickPin = async (m: MemoryRecord) => {
    try {
      await api.patchMemory(m.id, { pinned: !m.pinned })
      pushToast(m.pinned ? "Unpinned memory" : "Pinned memory for context priority")
      await loadMemories()
      if (activeId === m.id) await loadDetail(m.id)
      onMutated()
    } catch (err) {
      pushToast("Failed to update pin state", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }

  const handleSaveEdit = async () => {
    if (!detail || !editContent.trim()) return
    setDrawerBusy(true)
    try {
      await api.patchMemory(detail.memory.id, {
        content: editContent,
        scope: editScope,
        expected_version: detail.memory.version,
      })
      pushToast("Updated memory record", {
        description: `New version recorded for ${detail.memory.id}`,
      })
      await loadMemories()
      await loadDetail(detail.memory.id)
      onMutated()
    } catch (err) {
      pushToast("Failed to update memory", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setDrawerBusy(false)
    }
  }

  const handleSupersede = async () => {
    if (!detail || !supersedeContent.trim() || !supersedeReason.trim()) return
    setDrawerBusy(true)
    try {
      const res = await api.supersedeMemory(detail.memory.id, {
        new_content: supersedeContent,
        reason: supersedeReason,
      })
      pushToast("Superseded memory cleanly", {
        description: `${res.old_id} -> ${res.new_memory.id} linked in bi-temporal chain.`,
      })
      await loadMemories()
      setActiveId(res.new_memory.id)
      onMutated()
    } catch (err) {
      pushToast("Failed to supersede memory", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setDrawerBusy(false)
    }
  }

  const handleForgetFromDrawer = async () => {
    if (!detail || !forgetReason.trim()) return
    setDrawerBusy(true)
    try {
      const receipt = await api.executeForget({
        ids: [detail.memory.id],
        reason: forgetReason,
        purge_sources: true,
        confirm: true,
      })
      pushToast("Memory forgotten & suppressed", {
        kind: "warning",
        description: `Receipt ${receipt.receipt_id} · deletion generation #${receipt.deletion_generation}`,
      })
      closeDrawer()
      await loadMemories()
      onMutated()
    } catch (err) {
      pushToast("Failed to forget memory", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setDrawerBusy(false)
    }
  }

  const handleCreateHumanMemory = async (e: FormEvent) => {
    e.preventDefault()
    const context = newMem.context.trim()
    if (!newMem.content.trim() || context.length < 10) {
      pushToast("Context must be at least 10 characters", { kind: "warning" })
      return
    }
    if (context.toLowerCase() === "general") {
      pushToast('Context must be specific — "general" is rejected', { kind: "warning" })
      return
    }
    if (newMem.scope === "project" && !newMem.project_id) {
      pushToast("Select a project for project-scoped memories", { kind: "warning" })
      return
    }
    setCreating(true)
    try {
      const created = await api.createHumanMemory(newMem)
      pushToast(
        newMem.is_user_rule
          ? "Created [user-approved rule]"
          : "Added human-trust memory",
        { description: `${created.id} · ${created.scope} scope` },
      )
      setAddOpen(false)
      setNewMem((prev) => ({ ...prev, content: "", context: "", subject: "", attribute: "" }))
      await loadMemories()
      setActiveId(created.id)
      onMutated()
    } catch (err) {
      pushToast("Failed to create memory", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setCreating(false)
    }
  }

  const applyTimePreset = (daysBack: number) => {
    if (daysBack === 0) {
      setAsOfLocal("")
      return
    }
    const iso = new Date(Date.now() - daysBack * 86400_000).toISOString()
    setAsOfLocal(toDatetimeLocalValue(iso))
  }

  const resetFilters = () => {
    setQuery("")
    setScope("all")
    setTier("all")
    setKind("all")
    setStatus("all")
    setAgent("all")
    setAsOfLocal("")
  }

  const hasActiveFilters =
    query !== "" ||
    scope !== "all" ||
    tier !== "all" ||
    kind !== "all" ||
    status !== "all" ||
    agent !== "all" ||
    asOfLocal !== ""

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Top Action + Search Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-xl">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search content, slot keys, quotes, project names, or memory ID..."
            className="w-full rounded-xl border border-hairline surface-card py-2 pr-3 pl-9 text-sm text-primary placeholder:text-muted focus:border-indigo-500/50 focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
          />
        </div>

        <button
          type="button"
          onClick={() => setAddOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Human Memory
        </button>
      </div>

      {/* Multi-Facet Filter Bar + Bi-Temporal as_of Time-Travel */}
      <div className="surface-card rounded-xl p-3.5 space-y-3">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          {[
            { label: "Scope", val: scope, set: setScope, opts: SCOPE_OPTIONS },
            { label: "Tier", val: tier, set: setTier, opts: TIER_OPTIONS },
            { label: "Kind", val: kind, set: setKind, opts: KIND_OPTIONS },
            { label: "Status", val: status, set: setStatus, opts: STATUS_OPTIONS },
            { label: "Agent", val: agent, set: setAgent, opts: AGENT_OPTIONS },
          ].map((f) => (
            <label key={f.label} className="flex flex-col gap-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                {f.label}
              </span>
              <select
                value={f.val}
                onChange={(e) => f.set(e.target.value)}
                className="rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs font-medium text-primary focus:border-indigo-500/50 focus:outline-none"
              >
                {f.opts.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt === "all" ? `All ${f.label}s` : opt}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>

        {/* Bi-Temporal Time-Travel Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-secondary">
              <CalendarClock className="h-4 w-4 text-indigo-400" />
              <span>Bi-Temporal Time-Travel</span>
              <code className="rounded bg-indigo-500/12 px-1 py-0.5 font-mono text-[10px] text-indigo-500 dark:text-indigo-300">
                as_of
              </code>
            </div>
            <input
              type="datetime-local"
              value={asOfLocal}
              onChange={(e) => setAsOfLocal(e.target.value)}
              className="rounded-lg border border-hairline surface-elevated px-2.5 py-1 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
            />
            <div className="inline-flex items-center gap-1">
              {[
                { label: "Now", days: 0 },
                { label: "-24h", days: 1 },
                { label: "-7d", days: 7 },
                { label: "-30d", days: 30 },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyTimePreset(p.days)}
                  className="rounded-md border border-hairline surface-elevated px-2 py-1 font-mono text-[11px] text-secondary hover:border-indigo-500/40 hover:text-primary"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs text-muted">
            <span className="font-mono tabular-nums">{total} memories</span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 text-indigo-500 dark:text-indigo-400 hover:underline"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Active Time-Travel Indicator */}
      {asOfLocal && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-200">
            <History className="h-4 w-4 shrink-0" />
            <span>
              Viewing bi-temporal memory state valid as of{" "}
              <strong className="font-mono">
                {formatShortDateTime(new Date(asOfLocal).toISOString())}
              </strong>
              . Superseded versions valid at that moment are reconstructed.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAsOfLocal("")}
            className="rounded-md border border-indigo-500/30 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-200 hover:bg-indigo-500/25"
          >
            Return to Present
          </button>
        </div>
      )}

      {/* Memory List */}
      {loading ? (
        <div className="space-y-2.5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl surface-card" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="surface-card rounded-2xl py-16 text-center">
          <p className="text-sm font-medium text-primary">
            No memories match the current filters
          </p>
          <p className="mt-1 text-xs text-muted">
            Try clearing a scope/status filter or adjusting the bi-temporal as_of timestamp.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((m) => {
            const selected = activeId === m.id
            return (
              <div
                key={m.id}
                role="button"
                tabIndex={0}
                aria-label={`Inspect memory ${m.id}`}
                onClick={() => setActiveId(m.id)}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault()
                    setActiveId(m.id)
                  }
                }}
                className={`group cursor-pointer rounded-xl surface-card p-4 transition ${
                  selected
                    ? "border-indigo-500/60 ring-1 ring-indigo-500/25"
                    : "hover:border-strong"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    {/* Badges */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ScopeBadge scope={m.scope} />
                      <TierBadge tier={m.tier} />
                      <StatusBadge status={m.status} />
                      <AgentBadge agent={m.agent_kind} />
                      <TrustBadge trust={m.trust} isUserRule={m.is_user_rule} />
                      {m.slot_key && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-hairline surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-secondary">
                          <Tag className="h-2.5 w-2.5 opacity-60" />
                          {m.slot_key}
                        </span>
                      )}
                    </div>

                    {/* Content */}
                    <p className="mt-2.5 text-[13.5px] font-medium leading-relaxed text-primary">
                      {m.content}
                    </p>

                    {/* Context & Provenance Preview */}
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <span className="truncate max-w-2xl">{m.context}</span>
                      {m.quote && (
                        <span className="inline-flex items-center gap-1 truncate max-w-md italic text-secondary">
                          <Quote className="h-3 w-3 shrink-0 opacity-70" />
                          “{m.quote}”
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right Side Metrics + Pin */}
                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <div className="flex items-center gap-1.5">
                      <FsrsPill
                        stabilityDays={m.fsrs_stability_days}
                        retrievability={m.fsrs_retrievability}
                      />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleQuickPin(m)
                        }}
                        title={m.pinned ? "Unpin memory" : "Pin memory"}
                        aria-label={m.pinned ? "Unpin memory" : "Pin memory"}
                        aria-pressed={m.pinned}
                        className={`rounded-lg border p-1.5 transition ${
                          m.pinned
                            ? "border-indigo-500/35 bg-indigo-500/15 text-indigo-500 dark:text-indigo-300"
                            : "border-hairline surface-elevated text-muted hover:text-primary"
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[11px] text-muted tabular-nums">
                      <span>{m.id}</span>
                      <span>·</span>
                      <span>v{m.version}</span>
                      <span>·</span>
                      <span>{formatRelativeTime(m.updated_at)}</span>
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Slide-Over Memory Inspector Drawer */}
      {activeId && (
        <div
          className={`fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[1px] ${
            drawerClosing ? "animate-fade-out" : "animate-fade-in"
          }`}
          onClick={closeDrawer}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={`Memory inspector for ${activeId}`}
            className={`flex h-full w-full max-w-xl flex-col border-l border-hairline bg-surface shadow-2xl ${
              drawerClosing ? "animate-drawer-out" : "animate-drawer-in"
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-xs font-semibold text-primary">
                  {activeId}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(activeId)
                    pushToast(`Copied ${activeId}`)
                  }}
                  className="rounded p-1 text-muted hover:text-primary"
                  title="Copy memory ID"
                  aria-label="Copy memory ID"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                {detail && <StatusBadge status={detail.memory.status} />}
              </div>
              <button
                type="button"
                autoFocus
                onClick={closeDrawer}
                aria-label="Close inspector"
                title="Close (Esc)"
                className="rounded-lg p-1.5 text-muted hover:bg-slate-500/10 hover:text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {detailLoading || !detail ? (
                <div className="space-y-3">
                  <div className="h-24 animate-pulse rounded-xl surface-elevated" />
                  <div className="h-40 animate-pulse rounded-xl surface-elevated" />
                </div>
              ) : (
                <>
                  {/* Quick Action Toolbar */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerMode(drawerMode === "edit" ? "view" : "edit")
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        drawerMode === "edit"
                          ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-500 dark:text-indigo-300"
                          : "border-hairline surface-elevated text-primary hover:border-strong"
                      }`}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleQuickPin(detail.memory)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        detail.memory.pinned
                          ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-500 dark:text-indigo-300"
                          : "border-hairline surface-elevated text-primary hover:border-strong"
                      }`}
                    >
                      <Pin className="h-3.5 w-3.5" />
                      {detail.memory.pinned ? "Pinned" : "Pin"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerMode(
                          drawerMode === "supersede" ? "view" : "supersede",
                        )
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        drawerMode === "supersede"
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-500"
                          : "border-hairline surface-elevated text-primary hover:border-strong"
                      }`}
                    >
                      <GitCommitHorizontal className="h-3.5 w-3.5" />
                      Supersede
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerMode(drawerMode === "forget" ? "view" : "forget")
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        drawerMode === "forget"
                          ? "border-rose-500/40 bg-rose-500/15 text-rose-500"
                          : "border-rose-500/25 bg-rose-500/8 text-rose-600 dark:text-rose-300 hover:bg-rose-500/15"
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Forget
                    </button>
                  </div>

                  {/* Inline Action Forms */}
                  {drawerMode === "edit" && (
                    <div className="rounded-xl border border-indigo-500/35 surface-elevated p-4 space-y-3">
                      <div className="text-xs font-semibold text-primary">
                        Inline Edit Memory
                      </div>
                      <textarea
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        rows={4}
                        className="w-full rounded-lg border border-hairline surface-card p-2.5 text-sm text-primary focus:border-indigo-500/50 focus:outline-none"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <select
                          value={editScope}
                          onChange={(e) => setEditScope(e.target.value as ScopeKind)}
                          className="rounded-lg border border-hairline surface-card px-2.5 py-1.5 text-xs text-primary"
                        >
                          {SCOPE_OPTIONS.filter((s) => s !== "all").map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDrawerMode("view")}
                            className="rounded-lg border border-hairline px-3 py-1.5 text-xs text-secondary"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={drawerBusy}
                            onClick={() => void handleSaveEdit()}
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Save v{detail.memory.version + 1}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {drawerMode === "supersede" && (
                    <div className="rounded-xl border border-amber-500/35 surface-elevated p-4 space-y-3">
                      <div className="text-xs font-semibold text-primary">
                        Supersede with New Bi-Temporal Version
                      </div>
                      <textarea
                        value={supersedeContent}
                        onChange={(e) => setSupersedeContent(e.target.value)}
                        rows={3}
                        placeholder="New factual state..."
                        className="w-full rounded-lg border border-hairline surface-card p-2.5 text-sm text-primary focus:border-amber-500/50 focus:outline-none"
                      />
                      <input
                        value={supersedeReason}
                        onChange={(e) => setSupersedeReason(e.target.value)}
                        placeholder="Reason for superseding (required)"
                        className="w-full rounded-lg border border-hairline surface-card px-3 py-1.5 text-xs text-primary focus:border-amber-500/50 focus:outline-none"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setDrawerMode("view")}
                          className="rounded-lg border border-hairline px-3 py-1.5 text-xs text-secondary"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={
                            drawerBusy ||
                            !supersedeContent.trim() ||
                            !supersedeReason.trim()
                          }
                          onClick={() => void handleSupersede()}
                          className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                        >
                          Confirm Supersede
                        </button>
                      </div>
                    </div>
                  )}

                  {drawerMode === "forget" && (
                    <div className="rounded-xl border border-rose-500/35 bg-rose-500/[0.06] p-4 space-y-3">
                      <div className="text-xs font-semibold text-rose-600 dark:text-rose-300">
                        Irreversible Forget & Hash Suppression
                      </div>
                      <p className="text-xs text-secondary">
                        Marks this record forgotten, purges retained source excerpts, and writes a non-reversible SHA-256 + shingle suppression entry.
                      </p>
                      <input
                        value={forgetReason}
                        onChange={(e) => setForgetReason(e.target.value)}
                        placeholder="Reason for erasure (required)"
                        className="w-full rounded-lg border border-rose-500/30 surface-card px-3 py-1.5 text-xs text-primary focus:outline-none"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setDrawerMode("view")}
                          className="rounded-lg border border-hairline px-3 py-1.5 text-xs text-secondary"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={drawerBusy || !forgetReason.trim()}
                          onClick={() => void handleForgetFromDrawer()}
                          className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                        >
                          Execute Forget
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Badges & Content */}
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ScopeBadge scope={detail.memory.scope} />
                      <TierBadge tier={detail.memory.tier} />
                      <AgentBadge agent={detail.memory.agent_kind} />
                      <TrustBadge
                        trust={detail.memory.trust}
                        isUserRule={detail.memory.is_user_rule}
                      />
                      <FsrsPill
                        stabilityDays={detail.memory.fsrs_stability_days}
                        retrievability={detail.memory.fsrs_retrievability}
                      />
                    </div>
                    <p className="mt-3 text-[15px] font-medium leading-relaxed text-primary">
                      {detail.memory.content}
                    </p>
                    <p className="mt-2 text-xs leading-relaxed text-secondary">
                      {detail.memory.context}
                    </p>
                  </div>

                  {detail.conflicts.some((c) => c.state === "open") && (
                    <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/[0.07] p-3 text-xs">
                      <div className="flex items-start gap-2 text-rose-700 dark:text-rose-300">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <div>
                          <div className="font-semibold">[CONTESTED] slot</div>
                          <p className="mt-0.5 text-secondary">
                            {detail.conflicts
                              .filter((c) => c.state === "open")
                              .map((c) => c.slot_key)
                              .join(", ")}{" "}
                            has an open conflict with another memory.
                          </p>
                        </div>
                      </div>
                      {onOpenConflicts && (
                        <button
                          type="button"
                          onClick={onOpenConflicts}
                          className="shrink-0 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-500/20 dark:text-rose-300"
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  )}

                  {/* Metadata Grid */}
                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-hairline surface-elevated p-3.5 text-xs">
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-muted">
                        Slot Key
                      </span>
                      <div className="mt-0.5 font-mono text-primary">
                        {detail.memory.slot_key ?? "—"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-muted">
                        Project / Workspace
                      </span>
                      <div className="mt-0.5 text-primary">
                        {detail.memory.project_name ?? "Global"} ·{" "}
                        {detail.memory.workspace ?? "default"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-muted">
                        Kind / Evidence
                      </span>
                      <div className="mt-0.5 font-mono text-primary">
                        {detail.memory.kind} · {detail.memory.evidence_type}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-muted">
                        Importance / Confidence
                      </span>
                      <div className="mt-0.5 font-mono text-primary tabular-nums">
                        {detail.memory.importance}/10 ·{" "}
                        {Math.round(detail.memory.confidence * 100)}%
                      </div>
                    </div>
                  </div>

                  {/* Provenance Quotes / Sources */}
                  {(detail.memory.quote || detail.sources.length > 0) && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
                        <Quote className="h-3.5 w-3.5" />
                        Provenance & Source Excerpts
                      </div>
                      {detail.sources.length > 0 ? (
                        detail.sources.map((src) => (
                          <div
                            key={src.id}
                            className="rounded-xl border border-hairline surface-elevated p-3 text-xs"
                          >
                            <p className="italic text-primary">“{src.quote}”</p>
                            <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted">
                              <span>{src.agent_kind}</span>
                              {src.attestation && <span>· {src.attestation}</span>}
                              <span>· {formatShortDateTime(src.captured_at)}</span>
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="rounded-xl border border-hairline surface-elevated p-3 text-xs italic text-primary">
                          “{detail.memory.quote}”
                        </div>
                      )}
                    </div>
                  )}

                  {/* Linked Entities */}
                  {detail.entities.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Linked Knowledge Graph Entities ({detail.entities.length})
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {detail.entities.map((ent) => (
                          <div
                            key={ent.id}
                            className="inline-flex items-center gap-2 rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs"
                          >
                            <span className="font-medium text-primary">
                              {ent.name}
                            </span>
                            <EntityTypeBadge type={ent.type} />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Bi-Temporal Version Chain Timeline */}
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
                      <Clock className="h-3.5 w-3.5" />
                      Bi-Temporal Version Chain ({detail.versions.length})
                    </div>
                    <div className="relative space-y-3 pl-4 before:absolute before:top-2 before:bottom-2 before:left-1.5 before:w-px before:bg-indigo-500/30">
                      {[...detail.versions].reverse().map((v) => (
                        <div
                          key={`${v.version}_${v.recorded_at}`}
                          className="relative rounded-xl border border-hairline surface-elevated p-3 text-xs"
                        >
                          <span
                            className={`absolute top-3.5 -left-[14.5px] h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-surface)] ${
                              v.valid_until ? "bg-slate-400" : "bg-emerald-400"
                            }`}
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-primary">
                              v{v.version} · by {v.changed_by}
                            </span>
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-muted">
                              {formatShortDateTime(v.valid_from)}
                              <ArrowRight className="h-2.5 w-2.5" />
                              {v.valid_until
                                ? formatShortDateTime(v.valid_until)
                                : "Present"}
                            </span>
                          </div>
                          <p className="mt-1.5 text-primary leading-relaxed">
                            {v.content}
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-muted font-mono">
                            <span>recorded {formatShortDateTime(v.recorded_at)}</span>
                            {v.superseded_by && (
                              <span className="text-amber-500">
                                · superseded_by {v.superseded_by}
                              </span>
                            )}
                            {v.reason && <span>· {v.reason}</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {detail.events.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
                        <Activity className="h-3.5 w-3.5" />
                        Audit Events ({detail.events.length})
                      </div>
                      <ul className="divide-y divide-hairline rounded-xl border border-hairline surface-elevated">
                        {detail.events.map((ev) => (
                          <li
                            key={ev.id}
                            className="flex items-start justify-between gap-3 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-mono font-semibold text-primary">
                                {ev.action}
                              </span>
                              <span className="text-muted"> · {ev.actor}</span>
                              {ev.note && (
                                <p className="mt-0.5 truncate text-secondary">{ev.note}</p>
                              )}
                            </div>
                            <span className="shrink-0 font-mono text-[10px] text-muted">
                              {formatRelativeTime(ev.created_at)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* + Add Human Memory Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 backdrop-blur-xs animate-fade-in"
          onClick={() => setAddOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-memory-title"
            className="w-full max-w-lg overflow-hidden rounded-2xl surface-card shadow-2xl animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
              <div>
                <h3 id="add-memory-title" className="text-sm font-semibold text-primary">
                  Add Human Memory
                </h3>
                <p className="text-[11px] text-muted">
                  Direct human-trust creation (trust = "human") — bypasses agent review queue.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                aria-label="Close"
                className="rounded-lg p-1 text-muted hover:text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateHumanMemory} className="space-y-4 p-5">
              <div>
                <label
                  htmlFor="new-memory-content"
                  className="mb-1 block text-xs font-medium text-secondary"
                >
                  Memory Content
                </label>
                <textarea
                  id="new-memory-content"
                  autoFocus
                  required
                  maxLength={1500}
                  rows={3}
                  value={newMem.content}
                  onChange={(e) =>
                    setNewMem((p) => ({ ...p, content: e.target.value }))
                  }
                  placeholder="e.g. Never run destructive migrations without creating an explicit backup snapshot first."
                  className="w-full rounded-lg border border-hairline surface-elevated p-2.5 text-sm text-primary placeholder:text-muted focus:border-indigo-500/50 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="new-memory-context"
                  className="mb-1 block text-xs font-medium text-secondary"
                >
                  Specific Context (min 10 chars, never "general")
                </label>
                <input
                  id="new-memory-context"
                  required
                  minLength={10}
                  value={newMem.context}
                  onChange={(e) =>
                    setNewMem((p) => ({ ...p, context: e.target.value }))
                  }
                  placeholder="Where and why this rule/fact applies..."
                  className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 text-xs text-primary placeholder:text-muted focus:border-indigo-500/50 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">Scope</span>
                  <select
                    value={newMem.scope}
                    onChange={(e) =>
                      setNewMem((p) => ({
                        ...p,
                        scope: e.target.value as ScopeKind,
                      }))
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-primary"
                  >
                    {SCOPE_OPTIONS.filter((s) => s !== "all").map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">Tier</span>
                  <select
                    value={newMem.tier}
                    onChange={(e) =>
                      setNewMem((p) => ({
                        ...p,
                        tier: e.target.value as MemoryTier,
                      }))
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-primary"
                  >
                    {TIER_OPTIONS.filter((s) => s !== "all").map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">Kind</span>
                  <select
                    value={newMem.kind}
                    onChange={(e) =>
                      setNewMem((p) => ({
                        ...p,
                        kind: e.target.value as MemoryKind,
                      }))
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-primary"
                  >
                    {KIND_OPTIONS.filter((s) => s !== "all").map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">
                    Importance ({newMem.importance}/10)
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    value={newMem.importance}
                    onChange={(e) =>
                      setNewMem((p) => ({ ...p, importance: Number(e.target.value) }))
                    }
                    className="mt-1.5 w-full accent-indigo-500"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">Project</span>
                  <select
                    value={newMem.project_id ?? ""}
                    onChange={(e) => {
                      const project = projects.find((pr) => pr.id === e.target.value)
                      setNewMem((p) => ({
                        ...p,
                        project_id: e.target.value,
                        workspace: project?.workspace ?? p.workspace,
                      }))
                    }}
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-primary"
                  >
                    <option value="">Global / None</option>
                    {projects.map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">Workspace</span>
                  <input
                    value={newMem.workspace ?? ""}
                    onChange={(e) =>
                      setNewMem((p) => ({ ...p, workspace: e.target.value }))
                    }
                    placeholder="personal"
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-primary"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">Subject</span>
                  <input
                    value={newMem.subject ?? ""}
                    onChange={(e) =>
                      setNewMem((p) => ({ ...p, subject: e.target.value }))
                    }
                    placeholder="e.g. toolchain"
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-primary"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">Attribute</span>
                  <input
                    value={newMem.attribute ?? ""}
                    onChange={(e) =>
                      setNewMem((p) => ({ ...p, attribute: e.target.value }))
                    }
                    placeholder="e.g. migrations"
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-primary"
                  />
                </label>
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-indigo-500/25 bg-indigo-500/[0.07] p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newMem.is_user_rule}
                  onChange={(e) =>
                    setNewMem((p) => ({
                      ...p,
                      is_user_rule: e.target.checked,
                      pinned: e.target.checked ? true : p.pinned,
                    }))
                  }
                  className="mt-0.5 accent-indigo-500"
                />
                <div className="text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-indigo-600 dark:text-indigo-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Tag as [user-approved rule]
                  </div>
                  <p className="mt-0.5 text-[11px] text-secondary">
                    Elevated instruction-safe trust tier injected into every authorized agent session.
                  </p>
                </div>
              </label>

              <div className="flex justify-end gap-2 border-t border-hairline pt-3">
                <button
                  type="button"
                  onClick={() => setAddOpen(false)}
                  className="rounded-lg border border-hairline surface-elevated px-3.5 py-2 text-xs font-medium text-secondary hover:text-primary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {creating ? "Saving..." : "Create Human Memory"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
