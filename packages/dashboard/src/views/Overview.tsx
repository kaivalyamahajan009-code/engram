import { useState } from "react"
import { AlertTriangle, ArrowUpRight, RefreshCw, ArrowRight } from "lucide-react"
import type { OverviewResponse, ViewId } from "../types"
import {
  agentDisplayName,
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
  onNavigate: (view: ViewId, opts?: { reviewTab?: "approvals" | "conflicts"; memoryId?: string }) => void
}

const SCOPE_ORDER = ["global", "workspace", "project", "session", "agent_private"]
const TIER_ORDER = ["working", "episodic", "semantic", "procedural", "prospective"]
const AGENT_ORDER = ["claude-code", "codex", "cursor", "opencode", "gemini-cli", "antigravity", "human"]

export function Overview({
  overview,
  loading,
  error,
  onRetry,
  consolidating,
  onTriggerConsolidate,
  onNavigate,
}: OverviewProps) {
  const [group, setGroup] = useState<"Agent" | "Scope" | "Tier">("Agent")
  if (!overview && error && !loading) {
    return (
      <div className="surface-card flex flex-col items-center justify-center rounded-2xl py-16 text-center">
        <AlertTriangle className="h-8 w-8 text-rose-500" />
        <h2 className="mt-3 text-sm font-semibold text-primary">Could not load overview</h2>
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
          <div key={idx} className="h-28 animate-pulse rounded-xl surface-card" />
        ))}
      </div>
    )
  }

  const { counts, by_scope, by_tier, by_agent, budget, worker, recent_activity } = overview

  const totals = group === "Agent" ? by_agent : group === "Scope" ? by_scope : by_tier
  const order = group === "Agent" ? AGENT_ORDER : group === "Scope" ? SCOPE_ORDER : TIER_ORDER
  const name = group === "Agent" ? agentDisplayName : group === "Scope" ? scopeDisplayName : tierDisplayName
  const series = [...new Set([...order, ...Object.keys(totals)])]
    .filter((key) => key !== "human" || totals[key])
    .sort((a, b) => (totals[b] || 0) - (totals[a] || 0))
  const max = Math.max(1, ...Object.values(totals))
  const busy = consolidating || worker.running
  const metrics = [
    ["Active memories", counts.active, counts.total + " total · " + counts.dormant + " dormant", "explorer"],
    ["Entities", counts.entities, counts.mental_models + " summaries", "graph"],
    ["Agent connections", counts.active_tokens, "Manage access", "agents"],
    ["Pending review", counts.pending_review, counts.conflicts + " open conflicts", "review"],
  ] as const
  return (
    <div className="overview animate-fade-in">
      <div className="metrics">
        {metrics.map(([label, value, caption, page]) => (
          <button
            key={page}
            onClick={() =>
              onNavigate(
                page,
                page === "review"
                  ? { reviewTab: counts.pending_review ? "approvals" : "conflicts" }
                  : undefined,
              )
            }
          >
            <span>
              {label}
              <ArrowUpRight size={14} />
            </span>
            <strong>{value}</strong>
            <small>{caption}</small>
          </button>
        ))}
      </div>
      <div className="overview-columns">
        <section>
          <div className="section-heading">
            <h2>Recent activity</h2>
            <button onClick={() => onNavigate("explorer")}>
              All memories <ArrowRight size={14} />
            </button>
          </div>
          <div className="history-list">
            {recent_activity.length === 0 && <p className="empty-copy">No activity yet.</p>}
            {recent_activity.map((ev) => (
              <button
                key={ev.id}
                disabled={!ev.memory_id}
                onClick={() => onNavigate("explorer", { memoryId: ev.memory_id })}
              >
                <i className="key-dot" />
                <span>
                  <span className="event-line">
                    <strong>{agentDisplayName(ev.agent_kind)}</strong> {ev.type.replaceAll("_", " ")}
                    {ev.scope && <span>· {scopeDisplayName(ev.scope)}</span>}
                  </span>
                  <span className="event-summary">{ev.summary}</span>
                  {ev.detail && <small>{ev.detail}</small>}
                </span>
                <time>{formatRelativeTime(ev.created_at)}</time>
              </button>
            ))}
          </div>
        </section>
        <aside>
          <section>
            <div className="section-heading">
              <h2>Memories by</h2>
              <select
                aria-label="Group memories by"
                value={group}
                onChange={(e) => setGroup(e.target.value as typeof group)}
              >
                <option>Agent</option>
                <option>Scope</option>
                <option>Tier</option>
              </select>
            </div>
            <div className="distribution">
              {series.map((key) => (
                <div key={key}>
                  <span>{name(key)}</span>
                  <div className="track">
                    <i style={{ width: ((totals[key] || 0) / max) * 100 + "%" }} />
                  </div>
                  <span>{totals[key] || 0}</span>
                </div>
              ))}
            </div>
          </section>
          <section>
            <div className="section-heading">
              <h2>Consolidation</h2>
              <button onClick={onTriggerConsolidate} disabled={busy}>
                <RefreshCw className={busy ? "animate-spin" : ""} size={13} />
                {busy ? "Running…" : "Run now"}
              </button>
            </div>
            <dl>
              <div>
                <dt>Last run</dt>
                <dd>{formatRelativeTime(worker.last_consolidation_at)}</dd>
              </div>
              <div>
                <dt>In queue</dt>
                <dd>{worker.queue_depth}</dd>
              </div>
              <div>
                <dt>Tokens today</dt>
                <dd>
                  {budget.today_tokens.toLocaleString()} / {budget.token_cap.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt>Daily spend</dt>
                <dd>
                  {formatUsd(budget.today_usd)} / {formatUsd(budget.cap_usd)}
                </dd>
              </div>
            </dl>
            {budget.circuit_open && <p className="text-accent">Daily limit reached</p>}
          </section>
        </aside>
      </div>
    </div>
  )
}
