import { useCallback, useEffect, useRef, useState } from "react"
import { api } from "./api/client"
import { AppShell } from "./components/AppShell"
import { CommandPalette } from "./components/CommandPalette"
import { LoginScreen } from "./components/LoginScreen"
import { ToastProvider, useToast } from "./components/Toast"
import type {
  AppMode,
  AuthMeResponse,
  GraphNode,
  MemoryRecord,
  OverviewResponse,
  ViewId,
} from "./types"
import { AgentsSetup } from "./views/AgentsSetup"
import { Explorer } from "./views/Explorer"
import { ForgetAudit } from "./views/ForgetAudit"
import { GraphAndCards } from "./views/GraphAndCards"
import { Overview } from "./views/Overview"
import { ReviewQueue } from "./views/ReviewQueue"

function DashboardApp() {
  const { pushToast } = useToast()

  // Auth & boot state
  const [bootState, setBootState] = useState<"checking" | "login" | "ready">(
    "checking",
  )
  const bootStateRef = useRef(bootState)
  bootStateRef.current = bootState
  const [serverOnline, setServerOnline] = useState(false)
  const [serverInfo, setServerInfo] = useState<AuthMeResponse | null>(null)
  const [mode, setMode] = useState<AppMode>("preview")

  // Theme
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    if (typeof document !== "undefined") {
      return document.documentElement.classList.contains("dark")
        ? "dark"
        : "light"
    }
    return "dark"
  })

  // Shell & navigation
  const [activeView, setActiveView] = useState<ViewId>("overview")
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)

  // Deep-link signals between views
  const [reviewTab, setReviewTab] = useState<"approvals" | "conflicts">("approvals")
  const [selectedMemoryId, setSelectedMemoryId] = useState<string | null>(null)
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null)
  const [addMemorySignal, setAddMemorySignal] = useState(0)

  // Global observatory state
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(false)
  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [consolidating, setConsolidating] = useState(false)
  const [telemetryCount, setTelemetryCount] = useState(0)
  const [paletteMemories, setPaletteMemories] = useState<MemoryRecord[]>([])
  const [paletteEntities, setPaletteEntities] = useState<GraphNode[]>([])

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark"
      document.documentElement.classList.toggle("dark", next === "dark")
      try {
        localStorage.setItem("cortex-theme", next)
      } catch {
        // ignore storage errors
      }
      return next
    })
  }, [])

  const refreshGlobalData = useCallback(async () => {
    setOverviewLoading(true)
    try {
      const [ov, set, mems, graph] = await Promise.all([
        api.getOverview(),
        api.getSettings().catch(() => null),
        api.listMemories({ limit: 50 }).catch(() => ({ items: [], total: 0 })),
        api.getGraph({ limit: 80 }).catch(() => ({ nodes: [], edges: [] })),
      ])
      setOverview(ov)
      setOverviewError(null)
      if (set) setTelemetryCount(set.telemetry_count)
      setPaletteMemories(mems.items)
      setPaletteEntities(graph.nodes)
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error"
      setOverviewError(message)
      pushToast("Failed to sync observatory state", {
        kind: "error",
        description: message,
      })
    } finally {
      setOverviewLoading(false)
    }
  }, [pushToast])

  // Initial auth probe
  useEffect(() => {
    let cancelled = false
    const probe = async () => {
      const res = await api.probeAuth()
      if (cancelled) return
      if (res.status === "authenticated") {
        setServerOnline(true)
        setServerInfo(res.me ?? null)
        setMode("live")
        api.setMode("live")
        setBootState("ready")
      } else if (res.status === "unauthenticated") {
        setServerOnline(true)
        setBootState("login")
      } else {
        // Backend offline / standalone preview: enter Interactive Preview smoothly
        setServerOnline(false)
        setMode("preview")
        api.setMode("preview")
        setBootState("ready")
      }
    }
    void probe()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    api.setUnauthorizedHandler(() => {
      if (bootStateRef.current !== "ready") return
      bootStateRef.current = "login"
      setBootState("login")
      setServerInfo(null)
      pushToast("Admin session expired", {
        kind: "warning",
        description: "Sign in again to keep working against the live server.",
      })
    })
    return () => api.setUnauthorizedHandler(null)
  }, [pushToast])

  useEffect(() => {
    if (bootState === "ready") {
      void refreshGlobalData()
    }
  }, [bootState, mode, refreshGlobalData])

  // Global Cmd/Ctrl + K keyboard shortcut
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        if (bootState === "ready") {
          setPaletteOpen((open) => !open)
        }
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [bootState])

  const handleLogin = async (password: string) => {
    const res = await api.login(password)
    setMode("live")
    api.setMode("live")
    setServerOnline(true)
    setServerInfo(await api.getMe().catch(() => null))
    setBootState("ready")
    pushToast("Connected to live Engram server", {
      description:
        res.mode === "memory-store"
          ? "Authenticated · server is running on the in-memory store."
          : "Authenticated via admin session cookie.",
    })
  }

  const handleEnterPreview = () => {
    setMode("preview")
    api.setMode("preview")
    setBootState("ready")
    pushToast("Entered Interactive Preview mode", {
      kind: "info",
      description:
        "All actions mutate realistic local state across all 6 agent harnesses.",
    })
  }

  const handleLogout = async () => {
    await api.logout()
    setServerInfo(null)
    setBootState("login")
    pushToast("Signed out of Engram server", { kind: "info" })
  }

  const handleTriggerConsolidate = async () => {
    setConsolidating(true)
    try {
      const res = await api.triggerConsolidation()
      pushToast("Sleep consolidation pass complete", {
        kind: "success",
        description: `Compressed ${res.compressed_episodes} episodes · updated ${res.decayed_records} FSRS records in ${res.duration_ms}ms.`,
      })
      await refreshGlobalData()
    } catch (err) {
      pushToast("Consolidation pass failed", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setConsolidating(false)
    }
  }

  const handleNavigate = (
    view: ViewId,
    opts?: {
      reviewTab?: "approvals" | "conflicts"
      memoryId?: string
      entityId?: string
    },
  ) => {
    if (opts?.reviewTab) setReviewTab(opts.reviewTab)
    if (opts?.memoryId) setSelectedMemoryId(opts.memoryId)
    if (opts?.entityId) setSelectedEntityId(opts.entityId)
    setActiveView(view)
  }

  const handleOpenNewMemory = () => {
    setActiveView("explorer")
    setAddMemorySignal((n) => n + 1)
  }

  if (bootState === "checking") {
    return (
      <div className="flex h-screen w-screen items-center justify-center surface-canvas">
        <div className="flex flex-col items-center gap-3 text-xs text-muted">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-indigo-500/30 border-t-indigo-500" />
          <span>Connecting to Engram MCP...</span>
        </div>
      </div>
    )
  }

  if (bootState === "login") {
    return (
      <LoginScreen
        serverOnline={serverOnline}
        onLogin={handleLogin}
        onEnterPreview={handleEnterPreview}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    )
  }

  return (
    <>
      <AppShell
        activeView={activeView}
        onSelectView={(v) => setActiveView(v)}
        mode={mode}
        onSwitchToLogin={() => setBootState("login")}
        onLogout={() => void handleLogout()}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenPalette={() => setPaletteOpen(true)}
        onTriggerConsolidate={() => void handleTriggerConsolidate()}
        consolidating={consolidating}
        overview={overview}
        serverInfo={mode === "live" ? serverInfo : null}
      >
        {activeView === "overview" && (
          <Overview
            overview={overview}
            loading={overviewLoading && !overview}
            error={overview ? null : overviewError}
            onRetry={() => void refreshGlobalData()}
            consolidating={consolidating}
            onTriggerConsolidate={() => void handleTriggerConsolidate()}
            onNavigate={handleNavigate}
          />
        )}

        {activeView === "review" && (
          <ReviewQueue
            initialTab={reviewTab}
            telemetryCount={telemetryCount}
            onMutated={() => void refreshGlobalData()}
          />
        )}

        {activeView === "explorer" && (
          <Explorer
            selectedMemoryId={selectedMemoryId}
            openAddModalSignal={addMemorySignal}
            onClearSelection={() => setSelectedMemoryId(null)}
            onOpenConflicts={() => {
              setSelectedMemoryId(null)
              handleNavigate("review", { reviewTab: "conflicts" })
            }}
            onMutated={() => void refreshGlobalData()}
          />
        )}

        {activeView === "graph" && (
          <GraphAndCards
            initialEntityId={selectedEntityId}
            onJumpToMemory={(id) => handleNavigate("explorer", { memoryId: id })}
            onMutated={() => void refreshGlobalData()}
          />
        )}

        {activeView === "agents" && (
          <AgentsSetup onMutated={() => void refreshGlobalData()} />
        )}

        {activeView === "forget" && (
          <ForgetAudit onMutated={() => void refreshGlobalData()} />
        )}
      </AppShell>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={handleNavigate}
        onTriggerConsolidate={() => void handleTriggerConsolidate()}
        onOpenNewMemory={handleOpenNewMemory}
        onToggleTheme={toggleTheme}
        theme={theme}
        memories={paletteMemories}
        entities={paletteEntities}
      />
    </>
  )
}

export default function App() {
  return (
    <ToastProvider>
      <DashboardApp />
    </ToastProvider>
  )
}
