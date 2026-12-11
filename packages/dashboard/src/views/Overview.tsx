import {
  AlertTriangle,
  ArrowUpRight,
  Brain,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  DollarSign,
  GitBranch,
  KeyRound,
  Layers,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from "lucide-react"
import { AgentBadge, ScopeBadge } from "../components/Badges"
import type { OverviewResponse, ViewId } from "../types"
import {
  agentDisplayName,
  formatCompactNumber,
  formatRelativeTime,
  formatUsd,
  scopeDisplayName,
  tierDisplayName,
} from "../utils/format"

interface OverviewProps {
  overview: OverviewResponse | null
  loading: boolean
  error: string | null
  onRetry: () => void
  consolidating: boolean
  onTriggerConsolidate: () => void
  onNavigate: (
    view: ViewId,
    opts?: { reviewTab?: "approvals" | "conflicts"; memoryId?: string },
  ) => void
}

const SCOPE_ORDER = ["global", "workspace", "project", "session", "agent_private"]
const TIER_ORDER = ["working", "episodic", "semantic", "procedural", "prospective"]
const AGENT_ORDER = [
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "gemini-cli",
  "antigravity",
]

const SCOPE_BAR_COLORS: Record<string, string> = {
  global: "bg-indigo-500",
  workspace: "bg-cyan-500",
  project: "bg-emerald-500",
  session: "bg-amber-500",
  agent_private: "bg-purple-500",
}

const TIER_BAR_COLORS: Record<string, string> = {
  working: "bg-slate-400",
  episodic: "bg-sky-500",
  semantic: "bg-violet-500",
  procedural: "bg-teal-500",
  prospective: "bg-orange-500",
}

const AGENT_BAR_COLORS: Record<string, string> = {
  "claude-code": "bg-orange-500",
  codex: "bg-emerald-500",
  cursor: "bg-sky-500",
  opencode: "bg-violet-500",
  "gemini-cli": "bg-blue-500",
  antigravity: "bg-fuchsia-500",
}

export function Overview({
  overview,
  loading,
  error,
  onRetry,
  consolidating,
  onTriggerConsolidate,
  onNavigate,
}: OverviewProps) {
  if (!overview && error && !loading) {
    return (
      <div className="surface-card flex flex-col items-center justify-center rounded-2xl py-16 text-center">
        <AlertTriangle className="h-8 w-8 text-rose-500" />
        <h2 className="mt-3 text-sm font-semibold text-primary">
          Could not load the observatory overview
        </h2>
        <p className="mt-1 max-w-md font-mono text-xs text-muted">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-hairline surface-elevated px-3.5 py-1.5 text-xs font-medium text-primary transition hover:border-strong"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Retry
        </button>
      </div>
    )
  }

  if (loading || !overview) {
    return (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div
            key={idx}
            className="h-28 animate-pulse rounded-xl surface-card"
          />
        ))}
      </div>
    )
  }

  const { counts, by_scope, by_tier, by_agent, budget, worker, recent_activity } =
    overview

  const spendPct =
    budget.cap_usd > 0 ? Math.min(100, (budget.today_usd / budget.cap_usd) * 100) : 0

  const maxScope = Math.max(
    1,
    ...SCOPE_ORDER.map((k) => by_scope[k] ?? 0),
  )
  const maxTier = Math.max(
    1,
    ...TIER_ORDER.map((k) => by_tier[k] ?? 0),
  )
  const maxAgent = Math.max(
    1,
    ...AGENT_ORDER.map((k) => by_agent[k] ?? 0),
  )

  return (
    <div className="space-y-6 animate-fade-in">
      {/* KPI Strip */}
      <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {/* Active Memories */}
        <button
          type="button"
          onClick={() => onNavigate("explorer")}
          className="group surface-card flex flex-col justify-between rounded-xl p-4 text-left transition hover:border-indigo-500/40"
        >
          <div className="flex items-center justify-between text-xs text-secondary">
            <span className="font-medium">Active Memories</span>
            <Database className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tracking-tight text-primary tabular-nums">
              {counts.active}
            </span>
            <span className="text-[11px] text-muted tabular-nums">
              {counts.total} total · {counts.dormant} dormant
            </span>
          </div>
        </button>

        {/* Pending Review */}
        <button
          type="button"
          onClick={() => onNavigate("review", { reviewTab: "approvals" })}
          className="group surface-card flex flex-col justify-between rounded-xl p-4 text-left transition hover:border-amber-500/45"
        >
          <div className="flex items-center justify-between text-xs text-secondary">
            <span className="font-medium">Pending Review</span>
            <ShieldAlert className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tracking-tight text-primary tabular-nums">
              {counts.pending_review}
            </span>
            <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
              Triage
              <ArrowUpRight className="h-3 w-3 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </span>
          </div>
        </button>

        {/* Open Conflicts */}
        <button
          type="button"
          onClick={() => onNavigate("review", { reviewTab: "conflicts" })}
          className="group surface-card flex flex-col justify-between rounded-xl p-4 text-left transition hover:border-rose-500/45"
        >
          <div className="flex items-center justify-between text-xs text-secondary">
            <span className="font-medium">Open Conflicts</span>
            <AlertTriangle className="h-4 w-4 text-rose-500" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tracking-tight text-primary tabular-nums">
              {counts.conflicts}
            </span>
            <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">
              Resolve
              <ArrowUpRight className="h-3 w-3 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </span>
          </div>
        </button>

        {/* Active Agent Installs */}
        <button
          type="button"
          onClick={() => onNavigate("agents")}
          className="group surface-card flex flex-col justify-between rounded-xl p-4 text-left transition hover:border-violet-500/45"
        >
          <div className="flex items-center justify-between text-xs text-secondary">
            <span className="font-medium">Active Installs</span>
            <KeyRound className="h-4 w-4 text-violet-500" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tracking-tight text-primary tabular-nums">
              {counts.active_tokens}
            </span>
            <span className="text-[11px] text-muted">6 harnesses</span>
          </div>
        </button>

        {/* Entities & Mental Models */}
        <button
          type="button"
          onClick={() => onNavigate("graph")}
          className="group surface-card flex flex-col justify-between rounded-xl p-4 text-left transition hover:border-cyan-500/45"
        >
          <div className="flex items-center justify-between text-xs text-secondary">
            <span className="font-medium">Graph & Cards</span>
            <GitBranch className="h-4 w-4 text-cyan-500" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tracking-tight text-primary tabular-nums">
              {counts.entities}
            </span>
            <span className="text-[11px] text-muted tabular-nums">
              {counts.mental_models} cards
            </span>
          </div>
        </button>

        {/* Today's LLM Spend */}
        <button
          type="button"
          onClick={() => onNavigate("forget")}
          className="surface-card flex flex-col justify-between rounded-xl p-4 text-left transition hover:border-indigo-500/40"
        >
          <div className="flex items-center justify-between text-xs text-secondary">
            <span className="font-medium">LLM Spend Today</span>
            <span
              className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                budget.circuit_open
                  ? "border-rose-500/30 bg-rose-500/15 text-rose-400"
                  : "border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {budget.circuit_open ? "BREAKER OPEN" : "CLOSED"}
            </span>
          </div>
          <div className="mt-2.5">
            <div className="flex items-baseline justify-between font-mono tabular-nums">
              <span className="inline-flex items-center gap-0.5 text-lg font-semibold text-primary">
                <DollarSign className="h-3.5 w-3.5 text-muted" />
                {budget.today_usd.toFixed(2)}
              </span>
              <span className="text-[11px] text-muted">
                / {formatUsd(budget.cap_usd)} · {formatCompactNumber(budget.today_tokens)} tok
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-500/20">
              <div
                className={`h-full rounded-full transition-all ${
                  budget.circuit_open || spendPct >= 85
                    ? "bg-rose-500"
                    : spendPct >= 60
                      ? "bg-amber-500"
                      : "bg-indigo-500"
                }`}
                style={{ width: `${Math.max(5, spendPct)}%` }}
              />
            </div>
          </div>
        </button>
      </section>

      {/* 3-Column Visual Breakdown Bars */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* By Scope */}
        <div className="surface-card rounded-xl p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-indigo-400" />
              <h2 className="text-[13px] font-semibold text-primary">
                Memories by Scope
              </h2>
            </div>
            <span className="font-mono text-[11px] text-muted tabular-nums">
              5 boundaries
            </span>
          </div>
          <div className="space-y-3">
            {SCOPE_ORDER.map((scope) => {
              const val = by_scope[scope] ?? 0
              const pct = (val / maxScope) * 100
              return (
                <div key={scope}>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <span className="font-medium text-secondary">
                      {scopeDisplayName(scope)}
                    </span>
                    <span className="font-mono text-primary tabular-nums">{val}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-500/15">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${SCOPE_BAR_COLORS[scope]}`}
                      style={{ width: `${val === 0 ? 0 : Math.max(6, pct)}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* By Cognitive Tier */}
        <div className="surface-card rounded-xl p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Brain className="h-4 w-4 text-violet-400" />
              <h2 className="text-[13px] font-semibold text-primary">
                Cognitive Memory Tiers
              </h2>
            </div>
            <span className="font-mono text-[11px] text-muted tabular-nums">
              FSRS scored
            </span>
          </div>
          <div className="space-y-3">
            {TIER_ORDER.map((tier) => {
              const val = by_tier[tier] ?? 0
              const pct = (val / maxTier) * 100
              return (
                <div key={tier}>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <span className="font-medium text-secondary">
                      {tierDisplayName(tier)}
                    </span>
                    <span className="font-mono text-primary tabular-nums">{val}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-500/15">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${TIER_BAR_COLORS[tier]}`}
                      style={{ width: `${val === 0 ? 0 : Math.max(6, pct)}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Activity by Agent Harness */}
        <div className="surface-card rounded-xl p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-emerald-400" />
              <h2 className="text-[13px] font-semibold text-primary">
                Activity by Agent Harness
              </h2>
            </div>
            <span className="font-mono text-[11px] text-muted tabular-nums">
              writes / harness
            </span>
          </div>
          <div className="space-y-3">
            {AGENT_ORDER.map((agent) => {
              const val = by_agent[agent] ?? 0
              const pct = (val / maxAgent) * 100
              return (
                <div key={agent}>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <span className="font-medium text-secondary">
                      {agentDisplayName(agent)}
                    </span>
                    <span className="font-mono text-primary tabular-nums">{val}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-500/15">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${AGENT_BAR_COLORS[agent]}`}
                      style={{ width: `${val === 0 ? 0 : Math.max(6, pct)}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* Worker & Cross-Agent Activity Feed */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Sleep Consolidation Worker Card */}
        <div className="surface-card flex flex-col justify-between rounded-xl p-5 xl:col-span-5">
          <div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-400" />
                <h2 className="text-[14px] font-semibold text-primary">
                  Sleep Consolidation Worker
                </h2>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  consolidating || worker.running
                    ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
                    : "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    consolidating || worker.running
                      ? "bg-indigo-400 animate-pulse"
                      : "bg-emerald-400"
                  }`}
                />
                {consolidating || worker.running ? "Consolidating" : "Healthy · Idle"}
              </span>
            </div>

            <p className="mt-2 text-xs leading-relaxed text-secondary">
              Compresses episodic wraps into durable semantic facts, recalculates FSRS stability & retrievability curves, links graph entities, and surfaces contradicting slot assertions.
            </p>

            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-hairline surface-elevated p-3">
                <div className="flex items-center gap-1.5 text-[11px] text-muted">
                  <Clock className="h-3 w-3" />
                  Last Pass
                </div>
                <div className="mt-1 font-mono text-sm font-semibold text-primary">
                  {formatRelativeTime(worker.last_consolidation_at)}
                </div>
              </div>
              <div className="rounded-xl border border-hairline surface-elevated p-3">
                <div className="flex items-center gap-1.5 text-[11px] text-muted">
                  <Layers className="h-3 w-3" />
                  Episode Queue
                </div>
                <div className="mt-1 font-mono text-sm font-semibold text-primary tabular-nums">
                  {worker.queue_depth} queued
                </div>
              </div>
            </div>

            <div className="mt-4 space-y-2 rounded-xl border border-hairline surface-elevated p-3.5 text-xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Pipeline Guarantees
              </div>
              <div className="flex items-center gap-2 text-secondary">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                <span>Zero-LLM lookup & recent recall invariant enforced</span>
              </div>
              <div className="flex items-center gap-2 text-secondary">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                <span>Passive recall impressions earn 0 reinforcement credit</span>
              </div>
              <div className="flex items-center gap-2 text-secondary">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                <span>Hash & shingle suppression ledger blocks deleted echoes</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onTriggerConsolidate}
            disabled={consolidating}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${consolidating ? "animate-spin" : ""}`} />
            {consolidating
              ? "Running Sleep Consolidation Pass..."
              : "Trigger Sleep Consolidation Now"}
          </button>
        </div>

        {/* Cross-Agent Activity Feed */}
        <div className="surface-card flex flex-col rounded-xl p-5 xl:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-primary">
              Real-Time Cross-Agent Activity Feed
            </h2>
            <span className="text-[11px] text-muted tabular-nums">
              {recent_activity.length} recent events
            </span>
          </div>

          <div className="divide-y divide-hairline overflow-y-auto max-h-[360px]">
            {recent_activity.length === 0 && (
              <p className="py-10 text-center text-xs text-muted">
                No cross-agent activity recorded yet. Saves, recalls, wraps and reviews will stream in here.
              </p>
            )}
            {recent_activity.map((ev) => (
              <div
                key={ev.id}
                className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <AgentBadge agent={ev.agent_kind} />
                    {ev.scope && <ScopeBadge scope={ev.scope} />}
                    <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                      {ev.type.replace(/_/g, " ")}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[13px] font-medium text-primary leading-snug">
                    {ev.summary}
                  </p>
                  {ev.detail && (
                    <p className="mt-0.5 text-xs text-muted">{ev.detail}</p>
                  )}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <span className="font-mono text-[11px] text-muted tabular-nums">
                    {formatRelativeTime(ev.created_at)}
                  </span>
                  {ev.memory_id && (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate("explorer", { memoryId: ev.memory_id })
                      }
                      className="rounded-md border border-hairline surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-indigo-500 dark:text-indigo-400 hover:border-indigo-500/40"
                    >
                      {ev.memory_id}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  )
}
