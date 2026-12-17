import {
  Activity,
  BookOpen,
  Boxes,
  Inbox,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings2,
  Sun,
  X,
} from "lucide-react"
import { useEffect, useState } from "react"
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

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent)
const PALETTE_SHORTCUT_LABEL = IS_MAC ? "⌘K" : "Ctrl K"

export function Mark() {
  return (
    <svg
      width="27"
      height="27"
      viewBox="0 0 32 32"
      fill="currentColor"
      className="engram-mark"
      aria-hidden="true"
    >
      <path d="M2 9 16 2l14 7-14 7zM2 16l4.6-2.3L16 18.4l9.4-4.7L30 16l-14 7zM2 23l4.6-2.3L16 25.4l9.4-4.7L30 23l-14 7z" />
    </svg>
  )
}

const pages = [
  { id: "overview", label: "Overview", icon: Activity },
  { id: "explorer", label: "Memories", icon: BookOpen },
  { id: "graph", label: "Knowledge graph", icon: Network },
  { id: "review", label: "Review queue", icon: Inbox },
  { id: "agents", label: "Agents & setup", icon: Boxes },
  { id: "forget", label: "Data & settings", icon: Settings2 },
] as const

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

  const [mobileOpen, setMobileOpen] = useState(false)
  const compact = sidebarCollapsed && !mobileOpen
  const running = consolidating || overview?.worker.running
  const title = pages.find((p) => p.id === activeView)!.label
  const live = mode === "live"
  const go = (view: ViewId) => {
    onSelectView(view)
    setMobileOpen(false)
  }
  useEffect(() => {
    if (!mobileOpen) return
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false)
    }
    window.addEventListener("keydown", close)
    return () => window.removeEventListener("keydown", close)
  }, [mobileOpen])

  return (
    <div className="workspace">
      {mobileOpen && (
        <button className="nav-shade" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />
      )}
      <aside className={"rail" + (compact ? " compact" : "") + (mobileOpen ? " mobile-open" : "")}>
        <div className="rail-head">
          {!compact && (
            <button className="brand" onClick={() => go("overview")}>
              <Mark />
              Engram
            </button>
          )}
          <button
            className="icon-btn"
            aria-label={compact ? "Expand sidebar" : "Collapse sidebar"}
            onClick={mobileOpen ? () => setMobileOpen(false) : onToggleSidebar}
          >
            {mobileOpen ? <X /> : compact ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
        </div>
        <nav aria-label="Main navigation">
          {pages.map(({ id, label, icon: Icon }, i) => (
            <div key={id}>
              {(i === 0 || i === 4) && (
                <div className="rail-label">{!compact && (i ? "Manage" : "Workspace")}</div>
              )}
              <button
                className="nav-link"
                aria-current={activeView === id ? "page" : undefined}
                aria-label={label}
                title={compact ? label : undefined}
                onClick={() => go(id)}
              >
                <Icon size={17} />
                {!compact && label}
                {!compact && id === "review" && pendingCount + conflictCount > 0 && (
                  <span>{pendingCount + conflictCount}</span>
                )}
              </button>
            </div>
          ))}
        </nav>
        <div className="rail-bottom">
          {!compact && (
            <div className="daily" title={circuitOpen ? "Daily limit reached" : "Daily model spending"}>
              <div>
                Daily spend{" "}
                <span>
                  {formatUsd(spendUsd)} / {formatUsd(capUsd)}
                </span>
              </div>
              <div className="track">
                <i style={{ width: spendPct + "%", background: circuitOpen ? "#ec6045" : undefined }} />
              </div>
            </div>
          )}
          <div className="connection">
            {!compact && (
              <span title={serverInfo?.version}>
                <i className={live ? "online" : ""} />
                {live ? "Connected" : "Demo data"}
              </span>
            )}
            <button
              className="icon-btn"
              onClick={live ? onLogout : onSwitchToLogin}
              title={live ? "Sign out" : "Sign in"}
              aria-label={live ? "Sign out" : "Sign in"}
            >
              {live ? <LogOut /> : <LogIn />}
            </button>
          </div>
        </div>
      </aside>
      <div className="page-frame">
        <header className="page-head">
          <button
            className="icon-btn nav-trigger"
            aria-label="Open navigation"
            onClick={() => setMobileOpen(true)}
          >
            <Menu />
          </button>
          <h1>{title}</h1>
          <button
            className="icon-btn command"
            onClick={onOpenPalette}
            aria-label="Open command palette"
            aria-keyshortcuts={IS_MAC ? "Meta+K" : "Control+K"}
          >
            <Search />
            <span>Search</span>
            <kbd>{PALETTE_SHORTCUT_LABEL}</kbd>
          </button>
          <button
            className="icon-btn"
            onClick={onTriggerConsolidate}
            disabled={running}
            title="Run consolidation"
            aria-label="Run consolidation"
          >
            <RefreshCw className={running ? "animate-spin" : ""} />
          </button>
          <button className="icon-btn" title="Switch theme" aria-label="Switch theme" onClick={onToggleTheme}>
            {theme === "dark" ? <Sun /> : <Moon />}
          </button>
        </header>
        <main key={activeView} className={"page-body view-" + activeView}>
          <div>{children}</div>
        </main>
      </div>
    </div>
  )
}
