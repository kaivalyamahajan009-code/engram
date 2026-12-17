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

const detailStyle = "bg-elevated text-secondary border-hairline"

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

export const ENTITY_HEX: Record<EntityType, string> = {
  person: "#ed8293",
  project: "#f57b45",
  tool: "#5cbda9",
  service: "#579fe1",
  decision: "#d9ac48",
  concept: "#a99ad1",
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
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${detailStyle}`}
    >
      <Icon className="h-2.5 w-2.5 opacity-80" />
      {scopeDisplayName(scope)}
    </span>
  )
}

export function TierBadge({ tier }: { tier: MemoryTier }) {
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${detailStyle}`}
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
        ? "Conflict"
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

export function AgentBadge({ agent }: { agent: AgentKind | string }) {
  const key = agent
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
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${detailStyle}`}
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
        User rule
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
      className={`inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px] font-medium capitalize ${detailStyle}`}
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
