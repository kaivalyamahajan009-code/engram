import {
  Bot,
  Cpu,
  Globe,
  Layers,
  Lock,
  ShieldCheck,
  Sparkles,
  Terminal,
  User,
} from "lucide-react"
import type {
  AgentKind,
  EntityType,
  MemoryStatus,
  MemoryTier,
  ScopeKind,
  TrustLevel,
} from "../types"
import { agentDisplayName, scopeDisplayName, tierDisplayName } from "../utils/format"

const scopeStyles: Record<ScopeKind, string> = {
  global:
    "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 border-indigo-500/25",
  workspace:
    "bg-cyan-500/12 text-cyan-700 dark:text-cyan-300 border-cyan-500/25",
  project:
    "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
  session:
    "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25",
  agent_private:
    "bg-purple-500/12 text-purple-700 dark:text-purple-300 border-purple-500/25",
}

const tierStyles: Record<MemoryTier, string> = {
  working: "bg-slate-500/12 text-slate-600 dark:text-slate-300 border-slate-500/20",
  episodic: "bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/20",
  semantic: "bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/20",
  procedural: "bg-teal-500/12 text-teal-700 dark:text-teal-300 border-teal-500/20",
  prospective: "bg-orange-500/12 text-orange-700 dark:text-orange-300 border-orange-500/20",
}

const statusStyles: Record<MemoryStatus, string> = {
  active:
    "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
  pending_review:
    "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  conflicted:
    "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
  superseded:
    "bg-slate-500/12 text-slate-600 dark:text-slate-400 border-slate-500/20",
  dormant:
    "bg-zinc-500/12 text-zinc-600 dark:text-zinc-400 border-zinc-500/20",
  invalidated:
    "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20",
  archived:
    "bg-slate-500/10 text-slate-500 dark:text-slate-400 border-slate-500/20",
  rejected:
    "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20",
  forgotten:
    "bg-zinc-500/10 text-zinc-500 dark:text-zinc-400 border-zinc-500/20 line-through",
}

const agentColors: Record<AgentKind, string> = {
  "claude-code":
    "bg-orange-500/12 text-orange-700 dark:text-orange-300 border-orange-500/25",
  codex:
    "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
  cursor:
    "bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25",
  opencode:
    "bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/25",
  "gemini-cli":
    "bg-blue-500/12 text-blue-700 dark:text-blue-300 border-blue-500/25",
  antigravity:
    "bg-fuchsia-500/12 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-500/25",
  human:
    "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/25",
}

const entityColors: Record<EntityType, string> = {
  person: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
  project: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  tool: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  service: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30",
  decision: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
  concept: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
}

export const ENTITY_HEX: Record<EntityType, string> = {
  person: "#818cf8",
  project: "#34d399",
  tool: "#fbbf24",
  service: "#22d3ee",
  decision: "#fb7185",
  concept: "#a78bfa",
}

export function ScopeBadge({ scope }: { scope: ScopeKind }) {
  const Icon =
    scope === "global"
      ? Globe
      : scope === "agent_private"
        ? Lock
        : Layers
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${scopeStyles[scope] ?? scopeStyles.project}`}
    >
      <Icon className="h-2.5 w-2.5 opacity-80" />
      {scopeDisplayName(scope)}
    </span>
  )
}

export function TierBadge({ tier }: { tier: MemoryTier }) {
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${tierStyles[tier] ?? tierStyles.semantic}`}
    >
      {tierDisplayName(tier)}
    </span>
  )
}

export function StatusBadge({ status }: { status: MemoryStatus }) {
  const label =
    status === "pending_review"
      ? "Pending Review"
      : status === "conflicted"
        ? "[CONTESTED]"
        : status.charAt(0).toUpperCase() + status.slice(1)
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${statusStyles[status] ?? statusStyles.active}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          status === "active"
            ? "bg-emerald-400"
            : status === "pending_review"
              ? "bg-amber-400"
              : status === "conflicted"
                ? "bg-rose-400 animate-pulse"
                : "bg-slate-400"
        }`}
      />
      {label}
    </span>
  )
}

const neutralAgentStyle =
  "bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/25 border-dashed"

export function AgentBadge({ agent }: { agent: AgentKind | string }) {
  const key = agent in agentColors ? (agent as AgentKind) : null
  const Icon =
    key === "human"
      ? User
      : key === "codex" || key === "gemini-cli" || key === "opencode"
        ? Terminal
        : key === "antigravity"
          ? Sparkles
          : key === "claude-code"
            ? Cpu
            : Bot
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${key ? agentColors[key] : neutralAgentStyle}`}
    >
      <Icon className="h-2.5 w-2.5 opacity-85" />
      {agentDisplayName(agent)}
    </span>
  )
}

export function TrustBadge({
  trust,
  isUserRule,
}: {
  trust: TrustLevel
  isUserRule?: boolean
}) {
  if (isUserRule) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-indigo-500/35 bg-indigo-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
        <ShieldCheck className="h-3 w-3" />
        [user-approved rule]
      </span>
    )
  }
  const label = trust.replace(/_/g, " ")
  const strong = trust === "human" || trust === "user_stated_verified"
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
        strong
          ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          : "border-slate-500/20 bg-slate-500/10 text-slate-600 dark:text-slate-300"
      }`}
    >
      {label}
    </span>
  )
}

export function EntityTypeBadge({ type }: { type: EntityType }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px] font-medium capitalize ${entityColors[type]}`}
    >
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: ENTITY_HEX[type] }}
      />
      {type}
    </span>
  )
}

export function FsrsPill({
  stabilityDays,
  retrievability,
}: {
  stabilityDays: number
  retrievability: number
}) {
  const pct = Number.isFinite(retrievability) ? Math.round(retrievability * 100) : 0
  const stability = Number.isFinite(stabilityDays) ? Math.round(stabilityDays) : 0
  const barColor =
    pct >= 85
      ? "bg-emerald-500"
      : pct >= 60
        ? "bg-amber-500"
        : "bg-rose-500"
  return (
    <span
      title={`FSRS Stability: ${stability} days · Retrievability: ${pct}%`}
      className="inline-flex items-center gap-1.5 rounded-md border border-hairline surface-elevated px-1.5 py-0.5 font-mono text-[11px] text-secondary tabular-nums"
    >
      <span>S={stability}d</span>
      <span className="opacity-40">·</span>
      <span>R={pct}%</span>
      <span className="h-1.5 w-7 overflow-hidden rounded-full bg-slate-500/20">
        <span
          className={`block h-full rounded-full ${barColor}`}
          style={{ width: `${Math.max(4, Math.min(100, pct))}%` }}
        />
      </span>
    </span>
  )
}
