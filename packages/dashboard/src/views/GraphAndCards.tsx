import {
  ArrowRight,
  BookOpen,
  Compass,
  FolderGit2,
  GitBranch,
  Maximize2,
  RefreshCw,
  Search,
  Sparkles,
  UserCircle2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent, PointerEvent } from "react"
import { api } from "../api/client"
import {
  AgentBadge,
  ENTITY_HEX,
  EntityTypeBadge,
  StatusBadge,
} from "../components/Badges"
import { useToast } from "../components/Toast"
import type {
  EntityType,
  GraphEdge,
  GraphNode,
  MemoryRecord,
  MentalModelCard,
} from "../types"
import { formatRelativeTime } from "../utils/format"

interface GraphAndCardsProps {
  initialEntityId?: string | null
  onJumpToMemory: (memoryId: string) => void
  onMutated: () => void
}

const ENTITY_TYPES: EntityType[] = [
  "person",
  "project",
  "tool",
  "service",
  "decision",
  "concept",
]

interface PositionedNode extends GraphNode {
  x: number
  y: number
  radius: number
}

const VIEW_W = 900
const VIEW_H = 520
const MIN_ZOOM = 0.5
const MAX_ZOOM = 2.6

interface ViewTransform {
  x: number
  y: number
  k: number
}

const IDENTITY_VIEW: ViewTransform = { x: 0, y: 0, k: 1 }

/** Zooms around a fixed point (in viewBox units) so that point stays under the cursor. */
function zoomAround(view: ViewTransform, nextK: number, px: number, py: number): ViewTransform {
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextK))
  const wx = (px - view.x) / view.k
  const wy = (py - view.y) / view.k
  return { x: px - wx * k, y: py - wy * k, k }
}

function toViewBoxPoint(svg: SVGSVGElement, clientX: number, clientY: number) {
  const ctm = svg.getScreenCTM()
  if (!ctm) return { x: clientX, y: clientY }
  const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse())
  return { x: pt.x, y: pt.y }
}

function computeGraphLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  width: number,
  height: number,
): PositionedNode[] {
  if (nodes.length === 0) return []
  const cx = width / 2
  const cy = height / 2

  // Deterministic initial placement grouped softly by entity type
  const degreeMap = new Map<string, number>()
  for (const e of edges) {
    degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1)
    degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1)
  }

  const pts = nodes.map((n, idx) => {
    const angle = (idx / nodes.length) * Math.PI * 2 - Math.PI / 2
    const deg = degreeMap.get(n.id) ?? 1
    const ring = deg >= 5 ? 95 : deg >= 3 ? 195 : 275
    return {
      ...n,
      x: cx + Math.cos(angle) * ring * 1.18,
      y: cy + Math.sin(angle) * ring * 0.85,
      vx: 0,
      vy: 0,
      radius: Math.min(26, Math.max(13, 11 + deg * 1.9)),
    }
  })

  const byId = new Map(pts.map((p) => [p.id, p]))

  // Run lightweight deterministic force iterations for crisp, zero-overlap spacing
  for (let iter = 0; iter < 95; iter++) {
    // Repulsion
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i]
        const b = pts[j]
        const dx = b.x - a.x || 0.01
        const dy = b.y - a.y || 0.01
        const distSq = dx * dx + dy * dy
        const dist = Math.sqrt(distSq)
        const force = 5200 / Math.max(distSq, 900)
        const fx = (dx / dist) * force
        const fy = (dy / dist) * force
        a.vx -= fx
        a.vy -= fy
        b.vx += fx
        b.vy += fy
      }
    }

    // Spring attraction on edges
    for (const e of edges) {
      const a = byId.get(e.source)
      const b = byId.get(e.target)
      if (!a || !b) continue
      const dx = b.x - a.x
      const dy = b.y - a.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 1
      const targetLen = 148
      const spring = (dist - targetLen) * 0.016
      const fx = (dx / dist) * spring
      const fy = (dy / dist) * spring
      a.vx += fx
      a.vy += fy
      b.vx -= fx
      b.vy -= fy
    }

    // Center gravity & damping
    for (const p of pts) {
      p.vx += (cx - p.x) * 0.008
      p.vy += (cy - p.y) * 0.011
      p.vx *= 0.82
      p.vy *= 0.82
      p.x += p.vx
      p.y += p.vy
    }
  }

  const marginX = 48
  const marginY = 36
  return pts.map(({ vx: _vx, vy: _vy, ...rest }) => ({
    ...rest,
    x: Math.min(width - marginX, Math.max(marginX, rest.x)),
    y: Math.min(height - marginY - 14, Math.max(marginY, rest.y)),
  }))
}

export function GraphAndCards({
  initialEntityId,
  onJumpToMemory,
  onMutated,
}: GraphAndCardsProps) {
  const { pushToast } = useToast()
  const [section, setSection] = useState<"all" | "graph" | "cards" | "loops">("all")
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [cards, setCards] = useState<MentalModelCard[]>([])
  const [openLoops, setOpenLoops] = useState<MemoryRecord[]>([])
  const [allMemories, setAllMemories] = useState<MemoryRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshingCardId, setRefreshingCardId] = useState<string | null>(null)

  // Graph interaction state
  const [search, setSearch] = useState("")
  const [enabledTypes, setEnabledTypes] = useState<Set<EntityType>>(
    () => new Set(ENTITY_TYPES),
  )
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    initialEntityId ?? null,
  )
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [view, setView] = useState<ViewTransform>(IDENTITY_VIEW)
  const [panning, setPanning] = useState(false)
  const svgRef = useRef<SVGSVGElement>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    origin: ViewTransform
  } | null>(null)

  useEffect(() => {
    if (initialEntityId) {
      setSelectedNodeId(initialEntityId)
    }
  }, [initialEntityId])

  const loadAll = async () => {
    setLoading(true)
    try {
      const [g, c, mems] = await Promise.all([
        api.getGraph({ limit: 80 }),
        api.listCards(),
        api.listMemories({ limit: 200 }),
      ])
      setNodes(g.nodes)
      setEdges(g.edges)
      setCards(c.items)
      setAllMemories(mems.items)
      setOpenLoops(
        mems.items.filter(
          (m) => m.tier === "prospective" || m.kind === "open-loop" || Boolean(m.handoff_to),
        ),
      )
      if (!selectedNodeId && g.nodes.length > 0) {
        setSelectedNodeId(g.nodes[1]?.id ?? g.nodes[0].id)
      }
    } catch (err) {
      pushToast("Failed to load knowledge graph & cards", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadAll()
  }, [])

  const positioned = useMemo(
    () => computeGraphLayout(nodes, edges, VIEW_W, VIEW_H),
    [nodes, edges],
  )

  const nodeMap = useMemo(
    () => new Map(positioned.map((n) => [n.id, n])),
    [positioned],
  )

  const visibleNodeIds = useMemo(() => {
    const set = new Set<string>()
    for (const n of positioned) {
      if (enabledTypes.has(n.type)) set.add(n.id)
    }
    return set
  }, [positioned, enabledTypes])

  const searchLower = search.trim().toLowerCase()
  const matchedNodeIds = useMemo(() => {
    if (!searchLower) return null
    const set = new Set<string>()
    for (const n of positioned) {
      if (
        n.name.toLowerCase().includes(searchLower) ||
        n.description.toLowerCase().includes(searchLower) ||
        n.type.toLowerCase().includes(searchLower)
      ) {
        set.add(n.id)
      }
    }
    return set
  }, [positioned, searchLower])

  const selectedNode = selectedNodeId ? nodeMap.get(selectedNodeId) ?? null : null

  const connectedEdges = useMemo(() => {
    if (!selectedNode) return []
    return edges.filter(
      (e) => e.source === selectedNode.id || e.target === selectedNode.id,
    )
  }, [edges, selectedNode])

  const citingMemories = useMemo(() => {
    if (!selectedNode) return []
    const set = new Set(selectedNode.cited_memory_ids)
    return allMemories.filter((m) => set.has(m.id))
  }, [allMemories, selectedNode])

  const toggleType = (t: EntityType) => {
    setEnabledTypes((prev) => {
      const next = new Set(prev)
      if (next.has(t)) {
        if (next.size > 1) next.delete(t)
      } else {
        next.add(t)
      }
      return next
    })
  }

  const handlePointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("[data-graph-node]")) return
    const svg = e.currentTarget
    const start = toViewBoxPoint(svg, e.clientX, e.clientY)
    svg.setPointerCapture(e.pointerId)
    dragRef.current = { pointerId: e.pointerId, startX: start.x, startY: start.y, origin: view }
    setPanning(true)
  }

  const handlePointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const cur = toViewBoxPoint(e.currentTarget, e.clientX, e.clientY)
    setView({
      ...drag.origin,
      x: drag.origin.x + (cur.x - drag.startX),
      y: drag.origin.y + (cur.y - drag.startY),
    })
  }

  const endPan = (e: PointerEvent<SVGSVGElement>) => {
    if (dragRef.current?.pointerId !== e.pointerId) return
    dragRef.current = null
    setPanning(false)
  }

  // React registers wheel handlers as passive, so preventDefault (needed to stop page scroll) requires a native listener.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const p = toViewBoxPoint(svg, e.clientX, e.clientY)
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018))
      setView((v) => zoomAround(v, v.k * factor, p.x, p.y))
    }
    svg.addEventListener("wheel", onWheel, { passive: false })
    return () => svg.removeEventListener("wheel", onWheel)
  }, [loading, section])

  const zoomBy = (factor: number) =>
    setView((v) => zoomAround(v, v.k * factor, VIEW_W / 2, VIEW_H / 2))

  const handleNodeKeyDown = (e: KeyboardEvent<SVGGElement>, id: string) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      setSelectedNodeId(id)
    }
  }

  const handleRefreshCard = async (card: MentalModelCard) => {
    setRefreshingCardId(card.id)
    try {
      const updated = await api.refreshCard(card.id)
      if (updated) {
        setCards((prev) => prev.map((c) => (c.id === card.id ? updated : c)))
        pushToast(`Refreshed ${card.title}`, {
          description: `Updated to v${updated.version} · confidence ${Math.round(updated.confidence * 100)}%`,
        })
      } else {
        const fresh = await api.listCards()
        setCards(fresh.items)
        pushToast(`Refreshed ${card.title}`)
      }
      onMutated()
    } catch (err) {
      pushToast("Failed to refresh card", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setRefreshingCardId(null)
    }
  }

  const activeFocusId = hoveredNodeId ?? selectedNodeId

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Sub-navigation Pill */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-hairline surface-card p-1 text-xs">
          {[
            { id: "all", label: "All Observatory" },
            { id: "graph", label: `Knowledge Graph (${nodes.length})` },
            { id: "cards", label: `Mental Model Cards (${cards.length})` },
            { id: "loops", label: `Open Loops & Handoffs (${openLoops.length})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSection(t.id as typeof section)}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                section === t.id
                  ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                  : "text-secondary hover:text-primary"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive SVG Knowledge Graph */}
      {(section === "all" || section === "graph") && (
        <section className="surface-card overflow-hidden rounded-2xl">
          {/* Graph Controls Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Highlight entity..."
                  className="w-44 rounded-lg border border-hairline surface-elevated py-1 pr-2.5 pl-8 text-xs text-primary placeholder:text-muted focus:border-indigo-500/50 focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {ENTITY_TYPES.map((t) => {
                  const on = enabledTypes.has(t)
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => toggleType(t)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium capitalize transition ${
                        on
                          ? "border-strong surface-elevated text-primary"
                          : "border-hairline text-muted opacity-45 hover:opacity-80"
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: ENTITY_HEX[t] }}
                      />
                      {t}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="mr-1 w-10 text-right font-mono text-[11px] text-muted tabular-nums">
                {Math.round(view.k * 100)}%
              </span>
              <button
                type="button"
                onClick={() => zoomBy(1.2)}
                disabled={view.k >= MAX_ZOOM}
                title="Zoom in"
                aria-label="Zoom in"
                className="rounded-lg border border-hairline surface-elevated p-1.5 text-secondary hover:text-primary disabled:opacity-40"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => zoomBy(1 / 1.2)}
                disabled={view.k <= MIN_ZOOM}
                title="Zoom out"
                aria-label="Zoom out"
                className="rounded-lg border border-hairline surface-elevated p-1.5 text-secondary hover:text-primary disabled:opacity-40"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setView(IDENTITY_VIEW)}
                title="Reset view"
                aria-label="Reset view"
                className="rounded-lg border border-hairline surface-elevated p-1.5 text-secondary hover:text-primary"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Graph Canvas + Right Inspector */}
          <div className="grid grid-cols-1 lg:grid-cols-12">
            <div className="relative h-[490px] overflow-hidden lg:col-span-8 bg-[radial-gradient(circle_at_1px_1px,rgba(148,163,184,0.14)_1px,transparent_0)] [background-size:22px_22px]">
              {loading ? (
                <div className="flex h-full items-center justify-center text-xs text-muted">
                  Building entity graph...
                </div>
              ) : (
                <svg
                  ref={svgRef}
                  viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
                  role="group"
                  aria-label="Knowledge graph. Drag to pan, scroll to zoom, Tab to move between entities."
                  className={`h-full w-full touch-none select-none ${
                    panning ? "cursor-grabbing" : "cursor-grab"
                  }`}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={endPan}
                  onPointerCancel={endPan}
                  onDoubleClick={(e) => {
                    if (!(e.target as Element).closest("[data-graph-node]")) {
                      setView(IDENTITY_VIEW)
                    }
                  }}
                >
                  <defs>
                    <marker
                      id="arrow-edge"
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      markerUnits="userSpaceOnUse"
                      orient="auto"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="rgba(148,163,184,0.7)" />
                    </marker>
                    <marker
                      id="arrow-edge-active"
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="9"
                      markerHeight="9"
                      markerUnits="userSpaceOnUse"
                      orient="auto"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#818cf8" />
                    </marker>
                  </defs>

                  <g transform={`translate(${view.x}, ${view.y}) scale(${view.k})`}>
                    {/* Edges */}
                    {edges.map((e) => {
                      if (!visibleNodeIds.has(e.source) || !visibleNodeIds.has(e.target)) {
                        return null
                      }
                      const src = nodeMap.get(e.source)
                      const tgt = nodeMap.get(e.target)
                      if (!src || !tgt) return null

                      const isFocused =
                        activeFocusId === e.source || activeFocusId === e.target
                      const dimmed = Boolean(activeFocusId && !isFocused)
                      const dx = tgt.x - src.x
                      const dy = tgt.y - src.y
                      const len = Math.hypot(dx, dy) || 1
                      const ux = dx / len
                      const uy = dy / len
                      const x1 = src.x + ux * (src.radius + 2)
                      const y1 = src.y + uy * (src.radius + 2)
                      const x2 = tgt.x - ux * (tgt.radius + 3)
                      const y2 = tgt.y - uy * (tgt.radius + 3)
                      const mx = (x1 + x2) / 2
                      const my = (y1 + y2) / 2
                      const labelWidth = Math.max(44, String(e.relation).length * 6 + 14)

                      return (
                        <g key={e.id} opacity={dimmed ? 0.16 : 1} className="transition-opacity">
                          <line
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={isFocused ? "#818cf8" : "rgba(148,163,184,0.34)"}
                            strokeWidth={isFocused ? 2 : 1.2}
                            markerEnd={
                              isFocused
                                ? "url(#arrow-edge-active)"
                                : "url(#arrow-edge)"
                            }
                          />
                          {isFocused && (
                            <g transform={`translate(${mx}, ${my})`}>
                              <rect
                                x={-labelWidth / 2}
                                y={-9}
                                width={labelWidth}
                                height={17}
                                rx={5}
                                fill="var(--bg-surface)"
                                stroke="rgba(129,140,248,0.45)"
                                strokeWidth={0.9}
                              />
                              <text
                                textAnchor="middle"
                                dy="3.5"
                                fontSize="9.5"
                                fontFamily="var(--font-mono)"
                                fill="var(--text-primary)"
                              >
                                {e.relation}
                              </text>
                            </g>
                          )}
                        </g>
                      )
                    })}

                    {/* Nodes */}
                    {positioned.map((n) => {
                      if (!visibleNodeIds.has(n.id)) return null
                      const color = ENTITY_HEX[n.type]
                      const isSelected = selectedNodeId === n.id
                      const isMatch = matchedNodeIds ? matchedNodeIds.has(n.id) : true
                      const isNeighbor =
                        !activeFocusId ||
                        activeFocusId === n.id ||
                        edges.some(
                          (e) =>
                            (e.source === activeFocusId && e.target === n.id) ||
                            (e.target === activeFocusId && e.source === n.id),
                        )
                      const opacity = !isMatch ? 0.18 : isNeighbor ? 1 : 0.28

                      return (
                        <g
                          key={n.id}
                          data-graph-node="true"
                          role="button"
                          tabIndex={0}
                          aria-label={`${n.name} (${n.type})`}
                          aria-pressed={isSelected}
                          transform={`translate(${n.x}, ${n.y})`}
                          opacity={opacity}
                          className="cursor-pointer transition-opacity focus:outline-none"
                          onClick={() => setSelectedNodeId(n.id)}
                          onKeyDown={(e) => handleNodeKeyDown(e, n.id)}
                          onMouseEnter={() => setHoveredNodeId(n.id)}
                          onMouseLeave={() => setHoveredNodeId(null)}
                          onFocus={() => setHoveredNodeId(n.id)}
                          onBlur={() => setHoveredNodeId(null)}
                        >
                          {isSelected && (
                            <circle
                              r={n.radius + 7}
                              fill={color}
                              fillOpacity={0.18}
                              stroke={color}
                              strokeWidth={1.5}
                              strokeDasharray="3 3"
                            />
                          )}
                          <circle
                            r={n.radius}
                            fill="var(--bg-surface)"
                            stroke={color}
                            strokeWidth={isSelected ? 2.6 : 1.8}
                          />
                          <circle r={n.radius - 4.5} fill={color} fillOpacity={0.22} />
                          <text
                            y={n.radius + 14}
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight={isSelected ? "600" : "500"}
                            fill="var(--text-primary)"
                          >
                            {n.name}
                          </text>
                        </g>
                      )
                    })}
                  </g>
                </svg>
              )}

              <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg border border-hairline bg-surface/90 px-2.5 py-1 text-[11px] text-muted backdrop-blur-xs">
                Drag to pan · Scroll to zoom · Double-click to reset · Click a node to inspect
              </div>
            </div>

            {/* Right Entity Inspector Panel */}
            <div className="flex flex-col border-t border-hairline bg-elevated lg:col-span-4 lg:border-t-0 lg:border-l">
              {selectedNode ? (
                <div className="flex h-[490px] flex-col">
                  <div className="flex items-start justify-between gap-2 border-b border-hairline p-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-primary">
                          {selectedNode.name}
                        </h3>
                        <EntityTypeBadge type={selectedNode.type} />
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-secondary">
                        {selectedNode.description}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedNodeId(null)}
                      aria-label="Clear entity selection"
                      className="rounded-md p-1 text-muted hover:text-primary"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex-1 space-y-4 overflow-y-auto p-4">
                    {/* Connected Edges */}
                    <div>
                      <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Connected Edges ({connectedEdges.length})
                      </div>
                      <div className="space-y-1.5">
                        {connectedEdges.map((e) => {
                          const outgoing = e.source === selectedNode.id
                          const otherId = outgoing ? e.target : e.source
                          const other = nodeMap.get(otherId)
                          if (!other) return null
                          return (
                            <button
                              key={e.id}
                              type="button"
                              onClick={() => setSelectedNodeId(other.id)}
                              className="flex w-full items-center justify-between gap-2 rounded-lg border border-hairline surface-card px-2.5 py-2 text-left text-xs transition hover:border-indigo-500/40"
                            >
                              <span className="flex items-center gap-1.5 truncate">
                                {!outgoing && (
                                  <span className="font-medium text-primary">
                                    {other.name}
                                  </span>
                                )}
                                <code className="rounded bg-indigo-500/12 px-1.5 py-0.5 font-mono text-[10px] text-indigo-600 dark:text-indigo-300">
                                  {e.relation}
                                </code>
                                {outgoing && (
                                  <>
                                    <ArrowRight className="h-3 w-3 text-muted" />
                                    <span className="font-medium text-primary">
                                      {other.name}
                                    </span>
                                  </>
                                )}
                              </span>
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: ENTITY_HEX[other.type] }}
                              />
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    {/* Citing Memories */}
                    <div>
                      <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Citing Memories ({citingMemories.length})
                      </div>
                      {citingMemories.length === 0 ? (
                        <p className="text-xs text-muted">
                          No active citing memories linked directly.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {citingMemories.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => onJumpToMemory(m.id)}
                              className="block w-full rounded-lg border border-hairline surface-card p-2.5 text-left transition hover:border-indigo-500/45"
                            >
                              <div className="flex items-center justify-between font-mono text-[10px] text-indigo-500 dark:text-indigo-400">
                                <span>{m.id}</span>
                                <span className="text-muted">{m.scope}</span>
                              </div>
                              <p className="mt-1 line-clamp-2 text-xs text-primary">
                                {m.content}
                              </p>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex h-[490px] flex-col items-center justify-center p-6 text-center">
                  <GitBranch className="h-7 w-7 text-muted" />
                  <p className="mt-2.5 text-xs font-medium text-primary">
                    Select any entity node
                  </p>
                  <p className="mt-1 text-[11px] text-muted">
                    Inspect incoming/outgoing relationships and jump straight to citing memories.
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Living Mental Model Cards */}
      {(section === "all" || section === "cards") && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-indigo-400" />
              <h2 className="text-sm font-semibold text-primary">
                Living Mental Model Cards
              </h2>
            </div>
            <span className="text-xs text-muted">
              Click any cited memory pill to inspect provenance in Explorer
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {cards.map((card) => {
              const refreshing = refreshingCardId === card.id
              return (
                <article
                  key={card.id}
                  className="surface-card flex flex-col justify-between rounded-2xl p-5"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline surface-elevated text-indigo-400">
                          {card.card_type === "user_profile" ? (
                            <UserCircle2 className="h-4 w-4" />
                          ) : (
                            <FolderGit2 className="h-4 w-4" />
                          )}
                        </div>
                        <div>
                          <h3 className="text-[13.5px] font-semibold text-primary leading-snug">
                            {card.title}
                          </h3>
                          {card.subtitle && (
                            <p className="text-[11px] text-muted">{card.subtitle}</p>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={refreshing}
                        onClick={() => void handleRefreshCard(card)}
                        title="Refresh Mental Model Card"
                        className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2 py-1 text-[11px] font-medium text-secondary transition hover:border-indigo-500/40 hover:text-primary disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`}
                        />
                        Refresh
                      </button>
                    </div>

                    <p className="mt-3 text-xs leading-relaxed text-secondary">
                      {card.summary}
                    </p>

                    <div className="mt-4 space-y-3.5">
                      {card.sections.map((sec) => (
                        <div key={sec.heading}>
                          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
                            {sec.heading}
                          </div>
                          <ul className="space-y-2">
                            {sec.bullets.map((b, idx) => (
                              <li
                                key={idx}
                                className="rounded-lg border border-hairline surface-elevated p-2.5 text-xs text-primary"
                              >
                                <p className="leading-relaxed">{b.text}</p>
                                {b.cited_ids.length > 0 && (
                                  <div className="mt-1.5 flex flex-wrap gap-1">
                                    {b.cited_ids.map((cid) => (
                                      <button
                                        key={cid}
                                        type="button"
                                        onClick={() => onJumpToMemory(cid)}
                                        className="rounded border border-indigo-500/25 bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/20"
                                      >
                                        [{cid}]
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-hairline pt-3 font-mono text-[10px] text-muted tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Sparkles className="h-3 w-3 text-indigo-400" />
                      v{card.version} · conf {Math.round(card.confidence * 100)}%
                    </span>
                    <span>Updated {formatRelativeTime(card.updated_at)}</span>
                  </div>
                </article>
              )
            })}
          </div>
        </section>
      )}

      {/* Prospective Open Loops & Cross-Agent Handoffs Table */}
      {(section === "all" || section === "loops") && (
        <section className="surface-card overflow-hidden rounded-2xl">
          <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Compass className="h-4 w-4 text-orange-400" />
              <h2 className="text-sm font-semibold text-primary">
                Prospective Open Loops & Cross-Agent Handoffs
              </h2>
            </div>
            <span className="font-mono text-[11px] text-muted tabular-nums">
              {openLoops.length} active handoffs
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-hairline bg-elevated text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-5 py-2.5 font-semibold">Open Loop / Next Step</th>
                  <th className="px-4 py-2.5 font-semibold">From → Handoff To</th>
                  <th className="px-4 py-2.5 font-semibold">Trigger Paths</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {openLoops.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-10 text-center text-muted">
                      No prospective open loops queued across agents.
                    </td>
                  </tr>
                ) : (
                  openLoops.map((loop) => (
                    <tr
                      key={loop.id}
                      tabIndex={0}
                      onClick={() => onJumpToMemory(loop.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") onJumpToMemory(loop.id)
                      }}
                      className="cursor-pointer transition hover:bg-slate-500/[0.04] focus-visible:bg-indigo-500/[0.06] focus-visible:outline-none"
                    >
                      <td className="px-5 py-3.5 max-w-md">
                        <div className="font-medium text-primary leading-snug">
                          {loop.content}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted">
                          {loop.project_name ?? "Global"} ·{" "}
                          <span className="font-mono">{loop.id}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <AgentBadge agent={loop.agent_kind} />
                          <ArrowRight className="h-3 w-3 text-muted" />
                          <AgentBadge agent={loop.handoff_to ?? "any"} />
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-wrap gap-1">
                          {(loop.trigger_paths ?? []).map((p) => (
                            <code
                              key={p}
                              className="rounded border border-hairline surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-secondary"
                            >
                              {p}
                            </code>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <StatusBadge status={loop.status} />
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-[11px] text-muted whitespace-nowrap">
                        {formatRelativeTime(loop.recorded_at)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
