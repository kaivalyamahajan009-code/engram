export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "Never"
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const diffMs = Date.now() - date.getTime()
  const absSec = Math.floor(Math.abs(diffMs) / 1000)
  const future = diffMs < 0

  const wrap = (val: string) => (future ? `in ${val}` : `${val} ago`)
  if (absSec < 45) return future ? "in moments" : "just now"
  if (absSec < 3600) return wrap(`${Math.floor(absSec / 60)}m`)
  if (absSec < 86400) return wrap(`${Math.floor(absSec / 3600)}h`)
  if (absSec < 86400 * 30) return wrap(`${Math.floor(absSec / 86400)}d`)
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
}

export function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return "Present"
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount)) return "$0.00"
  return amount < 0.01 && amount > 0
    ? `$${amount.toFixed(4)}`
    : `$${amount.toFixed(2)}`
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0"
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

export function agentDisplayName(kind: string): string {
  switch (kind) {
    case "claude-code":
      return "Claude Code"
    case "codex":
      return "Codex CLI"
    case "cursor":
      return "Cursor"
    case "opencode":
      return "OpenCode"
    case "gemini-cli":
      return "Gemini CLI"
    case "antigravity":
      return "Antigravity"
    case "human":
      return "Human"
    case "any":
      return "Any Agent"
    default:
      return kind
  }
}

export function scopeDisplayName(scope: string): string {
  switch (scope) {
    case "global":
      return "Global"
    case "workspace":
      return "Workspace"
    case "project":
      return "Project"
    case "session":
      return "Session"
    case "agent_private":
      return "Agent Private"
    default:
      return scope
  }
}

export function tierDisplayName(tier: string): string {
  switch (tier) {
    case "working":
      return "Working"
    case "episodic":
      return "Episodic"
    case "semantic":
      return "Semantic"
    case "procedural":
      return "Procedural"
    case "prospective":
      return "Prospective"
    default:
      return tier
  }
}

export function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`
}
