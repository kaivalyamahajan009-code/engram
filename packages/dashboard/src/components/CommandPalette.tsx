import {
  Activity,
  Brain,
  Database,
  GitBranch,
  KeyRound,
  Moon,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sun,
  Trash2,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { ReactNode } from "react"
import type { GraphNode, MemoryRecord, ViewId } from "../types"
import { ScopeBadge, StatusBadge } from "./Badges"

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  onNavigate: (view: ViewId, opts?: { memoryId?: string; entityId?: string }) => void
  onTriggerConsolidate: () => void
  onOpenNewMemory: () => void
  onToggleTheme: () => void
  theme: "dark" | "light"
  memories: MemoryRecord[]
  entities: GraphNode[]
}

interface PaletteEntry {
  id: string
  group: "Navigation" | "Quick Actions" | "Memories" | "Entities"
  title: string
  subtitle?: string
  badge?: ReactNode
  icon: ReactNode
  onSelect: () => void
}

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  onTriggerConsolidate,
  onOpenNewMemory,
  onToggleTheme,
  theme,
  memories,
  entities,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("")
  const [selectedIndex, setSelectedIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) {
      setQuery("")
      setSelectedIndex(0)
    }
  }, [open])

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = query.trim().toLowerCase()

    const nav: PaletteEntry[] = [
      {
        id: "nav_overview",
        group: "Navigation",
        title: "Overview & Brain Health",
        subtitle: "KPIs, scope breakdown, spend circuit breaker & activity",
        icon: <Activity className="h-4 w-4 text-indigo-400" />,
        onSelect: () => onNavigate("overview"),
      },
      {
        id: "nav_review",
        group: "Navigation",
        title: "Review & Conflict Center",
        subtitle: "Approve scope promotions and resolve [CONTESTED] slots",
        icon: <ShieldAlert className="h-4 w-4 text-amber-400" />,
        onSelect: () => onNavigate("review"),
      },
      {
        id: "nav_explorer",
        group: "Navigation",
        title: "Memory Explorer & Bi-Temporal Timeline",
        subtitle: "Filter memories, inspect versions, as_of time-travel",
        icon: <Database className="h-4 w-4 text-emerald-400" />,
        onSelect: () => onNavigate("explorer"),
      },
      {
        id: "nav_graph",
        group: "Navigation",
        title: "Knowledge Graph & Living Mental Models",
        subtitle: "Interactive entity graph, profile briefs & handoffs",
        icon: <GitBranch className="h-4 w-4 text-cyan-400" />,
        onSelect: () => onNavigate("graph"),
      },
      {
        id: "nav_agents",
        group: "Navigation",
        title: "Agent Registry, Tokens & 6-Harness Setup",
        subtitle: "Mint tokens, kill-switch installs, copy MCP configs",
        icon: <KeyRound className="h-4 w-4 text-violet-400" />,
        onSelect: () => onNavigate("agents"),
      },
      {
        id: "nav_forget",
        group: "Navigation",
        title: "Forget, Suppressions & Audit Ledger",
        subtitle: "2-step erasure console, hash ledger & spend settings",
        icon: <Trash2 className="h-4 w-4 text-rose-400" />,
        onSelect: () => onNavigate("forget"),
      },
    ]

    const actions: PaletteEntry[] = [
      {
        id: "act_new_mem",
        group: "Quick Actions",
        title: "Add Human Memory / [user-approved rule]",
        subtitle: "Create a human-trust memory directly in Explorer",
        icon: <Plus className="h-4 w-4 text-emerald-400" />,
        onSelect: () => onOpenNewMemory(),
      },
      {
        id: "act_consolidate",
        group: "Quick Actions",
        title: "Run Sleep Consolidation Now",
        subtitle: "Compress episodes, decay FSRS scores, link entities",
        icon: <RefreshCw className="h-4 w-4 text-indigo-400" />,
        onSelect: () => onTriggerConsolidate(),
      },
      {
        id: "act_theme",
        group: "Quick Actions",
        title: `Switch to ${theme === "dark" ? "Light" : "Dark"} Theme`,
        subtitle: "Toggle observatory color scheme",
        icon:
          theme === "dark" ? (
            <Sun className="h-4 w-4 text-amber-400" />
          ) : (
            <Moon className="h-4 w-4 text-indigo-400" />
          ),
        onSelect: () => onToggleTheme(),
      },
    ]

    const memMatches: PaletteEntry[] = memories
      .filter((m) =>
        q
          ? m.content.toLowerCase().includes(q) ||
            m.id.toLowerCase().includes(q) ||
            (m.slot_key && m.slot_key.toLowerCase().includes(q)) ||
            m.context.toLowerCase().includes(q)
          : m.pinned,
      )
      .slice(0, q ? 6 : 3)
      .map((m) => ({
        id: `mem_${m.id}`,
        group: "Memories",
        title: m.content,
        subtitle: `${m.id}${m.slot_key ? ` · ${m.slot_key}` : ""}`,
        badge: (
          <div className="flex items-center gap-1.5">
            <ScopeBadge scope={m.scope} />
            <StatusBadge status={m.status} />
          </div>
        ),
        icon: <Brain className="h-4 w-4 text-muted" />,
        onSelect: () => onNavigate("explorer", { memoryId: m.id }),
      }))

    const entityMatches: PaletteEntry[] = q
      ? entities
          .filter(
            (e) =>
              e.name.toLowerCase().includes(q) ||
              e.description.toLowerCase().includes(q) ||
              e.type.toLowerCase().includes(q),
          )
          .slice(0, 4)
          .map((e) => ({
            id: `ent_${e.id}`,
            group: "Entities",
            title: e.name,
            subtitle: `${e.type} · ${e.description}`,
            icon: <GitBranch className="h-4 w-4 text-cyan-400" />,
            onSelect: () => onNavigate("graph", { entityId: e.id }),
          }))
      : []

    const filteredNav = q
      ? nav.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.subtitle?.toLowerCase().includes(q),
        )
      : nav

    const filteredActions = q
      ? actions.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.subtitle?.toLowerCase().includes(q),
        )
      : actions

    return [...filteredNav, ...filteredActions, ...memMatches, ...entityMatches]
  }, [
    query,
    memories,
    entities,
    theme,
    onNavigate,
    onOpenNewMemory,
    onTriggerConsolidate,
    onToggleTheme,
  ])

  useEffect(() => {
    setSelectedIndex(0)
  }, [query])

  useEffect(() => {
    if (!open) return
    // Capture phase so the palette consumes navigation keys before drawers/modals underneath.
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      } else if (e.key === "ArrowDown") {
        e.preventDefault()
        e.stopPropagation()
        setSelectedIndex((i) => (entries.length === 0 ? 0 : (i + 1) % entries.length))
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        e.stopPropagation()
        setSelectedIndex((i) =>
          entries.length === 0 ? 0 : (i - 1 + entries.length) % entries.length,
        )
      } else if (e.key === "Enter" && !e.isComposing && entries[selectedIndex]) {
        e.preventDefault()
        e.stopPropagation()
        entries[selectedIndex].onSelect()
        onClose()
      }
    }
    window.addEventListener("keydown", handler, true)
    return () => window.removeEventListener("keydown", handler, true)
  }, [open, entries, selectedIndex, onClose])

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`)
      ?.scrollIntoView({ block: "nearest" })
  }, [selectedIndex])

  if (!open) return null

  const groups: Array<PaletteEntry["group"]> = [
    "Navigation",
    "Quick Actions",
    "Memories",
    "Entities",
  ]

  let runningIndex = -1

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-xs animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-2xl overflow-hidden rounded-2xl surface-card shadow-2xl shadow-black/40 animate-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-hairline px-4 py-3.5">
          <Search className="h-4 w-4 text-muted" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search memories, entities, views, or run a command..."
            aria-label="Search memories, entities, views, or commands"
            className="flex-1 bg-transparent text-sm text-primary placeholder:text-muted focus:outline-none"
          />
          <kbd className="rounded-md border border-hairline surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-muted">
            ESC
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[60vh] overflow-y-auto p-2">
          {entries.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted">
              No matching views, actions, memories, or entities.
            </div>
          ) : (
            groups.map((groupName) => {
              const items = entries.filter((e) => e.group === groupName)
              if (items.length === 0) return null
              return (
                <div key={groupName} className="mb-2 last:mb-0">
                  <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
                    {groupName}
                  </div>
                  {items.map((entry) => {
                    runningIndex += 1
                    const idx = runningIndex
                    const active = idx === selectedIndex
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        data-index={idx}
                        aria-current={active ? "true" : undefined}
                        onMouseMove={() => {
                          if (idx !== selectedIndex) setSelectedIndex(idx)
                        }}
                        onClick={() => {
                          entry.onSelect()
                          onClose()
                        }}
                        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                          active
                            ? "bg-indigo-500/14 text-primary"
                            : "text-secondary hover:bg-slate-500/8"
                        }`}
                      >
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-hairline surface-elevated">
                          {entry.icon}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-medium text-primary">
                            {entry.title}
                          </div>
                          {entry.subtitle && (
                            <div className="truncate text-[11px] text-muted">
                              {entry.subtitle}
                            </div>
                          )}
                        </div>
                        {entry.badge && <div className="shrink-0">{entry.badge}</div>}
                      </button>
                    )
                  })}
                </div>
              )
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-hairline bg-elevated px-4 py-2 text-[11px] text-muted">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="font-mono">↑↓</kbd> Navigate
            </span>
            <span>
              <kbd className="font-mono">↵</kbd> Open
            </span>
          </div>
          <span>Cortex Command Palette</span>
        </div>
      </div>
    </div>
  )
}
