import {
  Activity,
  Brain,
  Database,
  GitBranch,
  KeyRound,
  LogIn,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  ShieldAlert,
  Sun,
  Trash2,
} from "lucide-react"
import type { ReactNode } from "react"
import type { AppMode, AuthMeResponse, OverviewResponse, ViewId } from "../types"
import { formatUsd } from "../utils/format"

interface AppShellProps {
  activeView: ViewId
  onSelectView: (view: ViewId) => void
  mode: AppMode
  onSwitchToLogin: () => void
  onLogout: () => void
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  theme: "dark" | "light"
  onToggleTheme: () => void
  onOpenPalette: () => void
  onTriggerConsolidate: () => void
  consolidating: boolean
  overview: OverviewResponse | null
  serverInfo: AuthMeResponse | null
  children: ReactNode
}

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent)
const PALETTE_SHORTCUT_LABEL = IS_MAC ? "⌘K" : "Ctrl K"

const NAV_ITEMS: Array<{
  id: ViewId
  label: string
  shortTitle: string
  icon: typeof Activity
}> = [
  { id: "overview", label: "Overview", shortTitle: "Overview & Brain Health", icon: Activity },
  { id: "review", label: "Review & Conflicts", shortTitle: "Review & Conflict Center", icon: ShieldAlert },
  { id: "explorer", label: "Memory Explorer", shortTitle: "Memory Explorer & Timeline", icon: Database },
  { id: "graph", label: "Graph & Cards", shortTitle: "Knowledge Graph & Mental Models", icon: GitBranch },
  { id: "agents", label: "Agents & Setup", shortTitle: "Agent Registry & 6-Harness Setup", icon: KeyRound },
  { id: "forget", label: "Forget & Audit", shortTitle: "Forget, Suppressions & Settings", icon: Trash2 },
]

export function AppShell({
  activeView,
  onSelectView,
  mode,
  onSwitchToLogin,
  onLogout,
  sidebarCollapsed,
  onToggleSidebar,
  theme,
  onToggleTheme,
  onOpenPalette,
  onTriggerConsolidate,
  consolidating,
  overview,
  serverInfo,
  children,
}: AppShellProps) {
  const pendingCount = overview?.counts.pending_review ?? 0
  const conflictCount = overview?.counts.conflicts ?? 0
  const spendUsd = overview?.budget.today_usd ?? 0
  const capUsd = overview?.budget.cap_usd ?? 0.5
  const spendPct = capUsd > 0 ? Math.min(100, (spendUsd / capUsd) * 100) : 0
  const circuitOpen = overview?.budget.circuit_open ?? false

  const activeMeta = NAV_ITEMS.find((n) => n.id === activeView) ?? NAV_ITEMS[0]

  return (
    <div className="flex h-screen w-screen overflow-hidden surface-canvas text-primary">
      {/* Left Collapsible Sidebar */}
      <aside
        className={`flex shrink-0 flex-col border-r border-hairline bg-surface transition-[width] duration-200 ${
          sidebarCollapsed ? "w-[68px]" : "w-[252px]"
        }`}
      >
        {/* Brand Header */}
        <div className="flex h-14 items-center justify-between border-b border-hairline px-3.5">
          <button
            type="button"
            onClick={() => onSelectView("overview")}
            className="flex items-center gap-2.5 overflow-hidden text-left"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/12 text-indigo-500 dark:text-indigo-400">
              <Brain className="h-4 w-4" />
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold tracking-tight text-primary">
                  Engram MCP
                </div>
                <div className="truncate text-[10px] font-medium uppercase tracking-wider text-muted">
                  Memory Control Plane
                </div>
              </div>
            )}
          </button>
          <button
            type="button"
            onClick={onToggleSidebar}
            className="rounded-lg p-1.5 text-muted transition hover:bg-slate-500/10 hover:text-primary"
            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!sidebarCollapsed}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Navigation Links */}
        <nav aria-label="Dashboard views" className="flex-1 space-y-1 overflow-y-auto px-2.5 py-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const active = item.id === activeView
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectView(item.id)}
                title={sidebarCollapsed ? item.label : undefined}
                aria-label={sidebarCollapsed ? item.label : undefined}
                aria-current={active ? "page" : undefined}
                className={`group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition ${
                  active
                    ? "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300"
                    : "text-secondary hover:bg-slate-500/8 hover:text-primary"
                } ${sidebarCollapsed ? "justify-center" : ""}`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? "text-indigo-500 dark:text-indigo-400" : "text-muted group-hover:text-secondary"
                  }`}
                />
                {!sidebarCollapsed && (
                  <>
                    <span className="flex-1 truncate text-left">{item.label}</span>
                    {item.id === "review" && (pendingCount > 0 || conflictCount > 0) && (
                      <div className="flex items-center gap-1">
                        {pendingCount > 0 && (
                          <span
                            title={`${pendingCount} pending review`}
                            className="rounded-full bg-amber-500/18 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-300 tabular-nums"
                          >
                            {pendingCount}
                          </span>
                        )}
                        {conflictCount > 0 && (
                          <span
                            title={`${conflictCount} open conflicts`}
                            className="rounded-full bg-rose-500/18 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-600 dark:text-rose-300 tabular-nums"
                          >
                            {conflictCount}
                          </span>
                        )}
                      </div>
                    )}
                  </>
                )}
                {sidebarCollapsed &&
                  item.id === "review" &&
                  pendingCount + conflictCount > 0 && (
                    <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-[var(--bg-surface)]" />
                  )}
              </button>
            )
          })}
        </nav>

        {/* Bottom Status + Budget Mini-Gauge */}
        <div className="space-y-2.5 border-t border-hairline p-3">
          {!sidebarCollapsed ? (
            <>
              {/* Daily LLM Budget Mini-Gauge */}
              <button
                type="button"
                onClick={() => onSelectView("forget")}
                className="w-full rounded-xl border border-hairline surface-elevated p-2.5 text-left transition hover:border-strong"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-secondary">Daily LLM Budget</span>
                  <span
                    className={`rounded px-1 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                      circuitOpen
                        ? "bg-rose-500/15 text-rose-400"
                        : "bg-emerald-500/15 text-emerald-500 dark:text-emerald-400"
                    }`}
                  >
                    {circuitOpen ? "OPEN" : "OK"}
                  </span>
                </div>
                <div className="mt-1 flex items-baseline justify-between font-mono text-xs tabular-nums">
                  <span className="font-semibold text-primary">
                    {formatUsd(spendUsd)}
                  </span>
                  <span className="text-[11px] text-muted">/ {formatUsd(capUsd)}</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-500/20">
                  <div
                    className={`h-full rounded-full transition-all ${
                      circuitOpen || spendPct >= 85
                        ? "bg-rose-500"
                        : spendPct >= 60
                          ? "bg-amber-500"
                          : "bg-indigo-500"
                    }`}
                    style={{ width: `${Math.max(4, spendPct)}%` }}
                  />
                </div>
              </button>

              {/* Mode Status Pill */}
              <div className="flex items-center justify-between rounded-xl border border-hairline surface-elevated px-2.5 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      mode === "live"
                        ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]"
                        : "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]"
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-primary">
                      {mode === "live" ? "Live Server" : "Interactive Preview"}
                    </div>
                    <div className="truncate text-[10px] text-muted">
                      {mode === "live"
                        ? serverInfo
                          ? `${serverInfo.storage_mode} · v${serverInfo.version}`
                          : "/api/v1 connected"
                        : "Mutable local sandbox"}
                    </div>
                  </div>
                </div>
                {mode === "live" ? (
                  <button
                    type="button"
                    onClick={onLogout}
                    title="Sign out"
                    aria-label="Sign out"
                    className="rounded-md p-1 text-muted hover:bg-slate-500/10 hover:text-primary"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onSwitchToLogin}
                    title="Connect to Live Server"
                    aria-label="Connect to Live Server"
                    className="rounded-md p-1 text-muted hover:bg-slate-500/10 hover:text-indigo-400"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <div
                title={`Daily LLM Spend: ${formatUsd(spendUsd)} / ${formatUsd(capUsd)}`}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-hairline surface-elevated font-mono text-[10px] font-semibold text-primary tabular-nums"
              >
                {Math.round(spendPct)}%
              </div>
              <button
                type="button"
                onClick={mode === "live" ? onLogout : onSwitchToLogin}
                title={
                  mode === "live"
                    ? "Live Server (Click to sign out)"
                    : "Interactive Preview (Click to connect)"
                }
                aria-label={mode === "live" ? "Sign out" : "Connect to Live Server"}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-hairline surface-elevated"
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    mode === "live" ? "bg-emerald-400" : "bg-amber-400"
                  }`}
                />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Crisp Top Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-hairline bg-surface px-5">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="truncate text-[15px] font-semibold tracking-tight text-primary">
              {activeMeta.shortTitle}
            </h1>
            {mode === "preview" && (
              <span className="hidden rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-300 sm:inline-flex">
                Interactive Preview
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {/* Global Cmd/Ctrl+K Search Trigger */}
            <button
              type="button"
              onClick={onOpenPalette}
              aria-label="Open command palette"
              aria-keyshortcuts={IS_MAC ? "Meta+K" : "Control+K"}
              className="flex items-center gap-2.5 rounded-lg border border-hairline surface-elevated px-3 py-1.5 text-xs text-muted transition hover:border-strong hover:text-primary"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Quick search & commands...</span>
              <kbd className="rounded border border-hairline surface-card px-1.5 py-0.5 font-mono text-[10px] text-secondary">
                {PALETTE_SHORTCUT_LABEL}
              </kbd>
            </button>

            {/* Run Consolidation */}
            <button
              type="button"
              onClick={onTriggerConsolidate}
              disabled={consolidating}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/12 px-3 py-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-300 transition hover:bg-indigo-500/20 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${consolidating ? "animate-spin" : ""}`}
              />
              <span className="hidden sm:inline">
                {consolidating ? "Consolidating..." : "Run Consolidation"}
              </span>
            </button>

            {/* Dark/Light Toggle */}
            <button
              type="button"
              onClick={onToggleTheme}
              title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-hairline surface-elevated text-secondary transition hover:border-strong hover:text-primary"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          </div>
        </header>

        {/* Scrollable View Canvas */}
        <main className="flex-1 overflow-y-auto px-5 py-5 lg:px-7 lg:py-6">
          <div className="mx-auto max-w-[1440px]">{children}</div>
        </main>
      </div>
    </div>
  )
}
