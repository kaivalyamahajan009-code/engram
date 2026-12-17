import {
  ArrowRight,
  Minus,
  Compass,
  FolderGit2,
  Plus,
  Maximize2,
  RefreshCw,
  Search,
  Sparkles,
  UserCircle2,
  X,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent, PointerEvent } from "react"
import { api } from "../api/client"
import { AgentBadge, ENTITY_HEX, StatusBadge } from "../components/Badges"
import { useToast } from "../components/Toast"
import type { EntityType, GraphEdge, GraphNode, MemoryRecord, MentalModelCard } from "../types"
import { layout, graphLinks, placeLabels } from "./graphLayout"
import { agentDisplayName, formatRelativeTime } from "../utils/format"

interface GraphAndCardsProps {
  initialEntityId?: string | null
  onJumpToMemory: (memoryId: string) => void
  onMutated: () => void
}

const ENTITY_TYPES: EntityType[] = ["person", "project", "tool", "service", "decision", "concept"]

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

export function GraphAndCards({ initialEntityId, onJumpToMemory, onMutated }: GraphAndCardsProps) {
  const { pushToast } = useToast()
  const [section, setSection] = useState<"index" | "graph" | "cards" | "loops">("graph")
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [cards, setCards] = useState<MentalModelCard[]>([])
  const [openLoops, setOpenLoops] = useState<MemoryRecord[]>([])
  const [allMemories, setAllMemories] = useState<MemoryRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshingCardId, setRefreshingCardId] = useState<string | null>(null)

  // Graph interaction state
  const [search, setSearch] = useState("")
  const [enabledTypes, setEnabledTypes] = useState<Set<EntityType>>(() => new Set(ENTITY_TYPES))
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialEntityId ?? null)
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
      setSection("graph")
      setEnabledTypes(new Set(ENTITY_TYPES))
      setSearch("")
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
        mems.items.filter((m) => m.tier === "prospective" || m.kind === "open-loop" || Boolean(m.handoff_to)),
      )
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

  const [shared, setShared] = useState(true)
  const surface = useRef<HTMLDivElement>(null)
  const [{ width: VIEW_W, height: VIEW_H }, setSize] = useState({ width: 1000, height: 600 })
  useEffect(() => {
    const el = surface.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) {
        setSize({ width, height })
        setView(IDENTITY_VIEW)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [loading, section])
  const links = useMemo(() => graphLinks(nodes, edges, shared), [nodes, edges, shared])
  const positioned = useMemo(
    () => layout(nodes, links, VIEW_W, VIEW_H - (VIEW_W < 550 ? 48 : 0)),
    [nodes, links, VIEW_W, VIEW_H],
  )

  const nodeMap = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned])

  const visibleNodeIds = useMemo(() => {
    const set = new Set<string>()
    for (const n of positioned) {
      if (enabledTypes.has(n.type)) set.add(n.id)
    }
    return set
  }, [positioned, enabledTypes])

  const visibleLinks = links.filter((e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target))
  useEffect(() => {
    if (selectedNodeId && !loading && !visibleNodeIds.has(selectedNodeId)) setSelectedNodeId(null)
  }, [visibleNodeIds, selectedNodeId, loading])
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

  const selectedNode = selectedNodeId ? (nodeMap.get(selectedNodeId) ?? null) : null

  const connectedEdges = useMemo(() => {
    if (!selectedNode) return []
    return edges.filter((e) => e.source === selectedNode.id || e.target === selectedNode.id)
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

  const zoomBy = (factor: number) => setView((v) => zoomAround(v, v.k * factor, VIEW_W / 2, VIEW_H / 2))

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

  const focus = selectedNodeId ?? hoveredNodeId
  const relevant = new Set<string>()
  if (focus) {
    relevant.add(focus)
    for (const e of visibleLinks) {
      if (e.source === focus) relevant.add(e.target)
      if (e.target === focus) relevant.add(e.source)
    }
  }
  const matches = positioned.filter(
    (n) => visibleNodeIds.has(n.id) && (!matchedNodeIds || matchedNodeIds.has(n.id)),
  )
  const pick = (id: string | null) => {
    setSelectedNodeId(id)
    setHoveredNodeId(null)
    if (id && section === "index") setSection("graph")
    if (id) {
      const p = nodeMap.get(id)
      if (p && (view.k !== 1 || view.x || view.y))
        setView((v) => ({ ...v, x: VIEW_W / 2 - p.x * v.k, y: VIEW_H / 2 - p.y * v.k }))
    }
  }
  const labels = placeLabels(
    positioned.filter((p) => visibleNodeIds.has(p.id)),
    view,
    VIEW_W,
    VIEW_H,
    hoveredNodeId ?? (searchLower ? matches[0]?.id : selectedNodeId) ?? null,
  )
  const directCount = visibleLinks.filter((l) => !l.shared).length
  const controls = (
    <div className="graph-tools">
      <label className="search-box">
        <Search size={15} />
        <input
          type="search"
          aria-label="Find an entity"
          placeholder="Find an entity…"
          value={search}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matches[0]) pick(matches[0].id)
          }}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      <div className="type-keys">
        {ENTITY_TYPES.map((t) => (
          <button key={t} aria-pressed={enabledTypes.has(t)} onClick={() => toggleType(t)}>
            <i className="key-dot" style={{ background: ENTITY_HEX[t] }} />
            {t}
          </button>
        ))}
        {enabledTypes.size < ENTITY_TYPES.length && (
          <button onClick={() => setEnabledTypes(new Set(ENTITY_TYPES))}>Reset</button>
        )}
      </div>
    </div>
  )

  return (
    <div className="network animate-fade-in">
      <nav className="view-tabs" aria-label="Knowledge views">
        {(
          [
            ["graph", "Map", null],
            ["index", "Entities", nodes.length],
            ["cards", "Summaries", cards.length],
            ["loops", "Handoffs", openLoops.length],
          ] as const
        ).map(([id, label, count]) => (
          <button key={id} onClick={() => setSection(id)} aria-current={section === id ? "page" : undefined}>
            {label}
            {count !== null && <span>{count}</span>}
          </button>
        ))}
      </nav>
      {loading ? (
        <p className="empty-copy">Loading graph…</p>
      ) : (
        <>
          {(section === "graph" || section === "index") && controls}
          {section === "index" && (
            <div className="entity-list">
              {matches.length === 0 && <p className="empty-copy">No matching entities</p>}
              {matches.map((n) => (
                <button key={n.id} onClick={() => pick(n.id)}>
                  <i className="key-dot" style={{ background: ENTITY_HEX[n.type] }} />
                  <strong>{n.name}</strong>
                  <span>{n.type}</span>
                  <span>
                    {n.mention_count} {n.mention_count === 1 ? "mention" : "mentions"}
                  </span>
                  <ArrowRight size={14} />
                </button>
              ))}
            </div>
          )}
          {section === "graph" && (
            <>
              <section className="map-window">
                <div className="map-surface" ref={surface}>
                  {matches.length === 0 && (
                    <div className="map-empty">
                      {nodes.length === 0
                        ? "No entities yet. Run consolidation to process saved memories."
                        : "No matching entities"}
                    </div>
                  )}
                  <svg
                    ref={svgRef}
                    width="100%"
                    height="100%"
                    viewBox={"0 0 " + VIEW_W + " " + VIEW_H}
                    style={{ touchAction: "none", cursor: panning ? "grabbing" : "grab" }}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endPan}
                    onPointerCancel={endPan}
                    onDoubleClick={() => setView(IDENTITY_VIEW)}
                    aria-label="Knowledge graph"
                    role="group"
                  >
                    <defs>
                      <marker
                        id="direction"
                        viewBox="0 0 8 8"
                        refX="7"
                        refY="4"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto"
                      >
                        <path d="M0 0 8 4 0 8Z" fill="var(--text-muted)" />
                      </marker>
                    </defs>
                    {visibleLinks.map((e) => {
                      const a = nodeMap.get(e.source)!,
                        b = nodeMap.get(e.target)!
                      const ax = a.x * view.k + view.x,
                        ay = a.y * view.k + view.y,
                        bx = b.x * view.k + view.x,
                        by = b.y * view.k + view.y
                      const dx = bx - ax,
                        dy = by - ay,
                        dist = Math.hypot(dx, dy) || 1
                      const inset = (b.radius * Math.sqrt(view.k) + 4) / dist
                      const active = e.source === focus || e.target === focus
                      return (
                        <path
                          key={e.id}
                          d={
                            "M" +
                            ax +
                            " " +
                            ay +
                            " Q" +
                            ((ax + bx) / 2 - dy * 0.085) +
                            " " +
                            ((ay + by) / 2 + dx * 0.085) +
                            " " +
                            (bx - dx * inset) +
                            " " +
                            (by - dy * inset)
                          }
                          fill="none"
                          stroke={active ? "var(--text-primary)" : "var(--text-muted)"}
                          strokeWidth={e.shared ? 1 : 1.45}
                          markerEnd={e.shared ? undefined : "url(#direction)"}
                          strokeDasharray={e.shared ? "3 5" : undefined}
                          opacity={active ? 0.92 : focus ? 0.16 : e.shared ? 0.44 : 0.72}
                        >
                          <title>{a.name + " · " + e.relation + " · " + b.name}</title>
                        </path>
                      )
                    })}
                    {positioned.map((n) => {
                      if (!visibleNodeIds.has(n.id)) return null
                      const x = n.x * view.k + view.x,
                        y = n.y * view.k + view.y,
                        r = n.radius * Math.sqrt(view.k)
                      const color = ENTITY_HEX[n.type],
                        active = focus === n.id || selectedNodeId === n.id
                      const label = labels.get(n.id)
                      const faded = matchedNodeIds ? !matchedNodeIds.has(n.id) : focus && !relevant.has(n.id)
                      return (
                        <g
                          key={n.id}
                          data-graph-node=""
                          role="button"
                          tabIndex={0}
                          aria-label={n.name + " (" + n.type + ")"}
                          aria-pressed={selectedNodeId === n.id}
                          onMouseEnter={() => setHoveredNodeId(n.id)}
                          onMouseLeave={() => setHoveredNodeId(null)}
                          onFocus={() => setHoveredNodeId(n.id)}
                          onBlur={() => setHoveredNodeId(null)}
                          onClick={() => pick(n.id)}
                          onKeyDown={(e) => handleNodeKeyDown(e, n.id)}
                          style={{
                            cursor: "pointer",
                            opacity: faded && n.id !== hoveredNodeId ? 0.5 : 1,
                            transition: "opacity .14s",
                          }}
                        >
                          <title>{n.name + " · " + n.mention_count + " mentions"}</title>
                          <circle cx={x} cy={y} r={Math.max(13, r + 5)} fill="transparent" />
                          <circle
                            cx={x}
                            cy={y}
                            r={r + 4}
                            fill={color}
                            fillOpacity={active ? 0.28 : 0.13}
                            stroke={active ? color : "none"}
                          />
                          <circle cx={x} cy={y} r={r} fill={color} stroke="var(--map)" strokeWidth="1.6" />
                          {label && (
                            <text
                              x={label.x}
                              y={label.y}
                              dominantBaseline="central"
                              textAnchor="middle"
                              fill="var(--text-primary)"
                              fontSize={n.mention_count > 2 ? 13 : 12}
                              fontWeight={active || n.mention_count > 2 ? 600 : 450}
                              stroke="var(--map)"
                              strokeWidth="4"
                              strokeLinejoin="round"
                              paintOrder="stroke"
                            >
                              {label.text}
                            </text>
                          )}
                        </g>
                      )
                    })}
                  </svg>
                  <div className="map-zoom">
                    <button className="icon-btn" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>
                      <Minus />
                    </button>
                    <button title="Reset zoom" onClick={() => setView(IDENTITY_VIEW)}>
                      {Math.round(view.k * 100)}%
                    </button>
                    <button className="icon-btn" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
                      <Plus />
                    </button>
                    <button
                      className="icon-btn"
                      aria-label="Fit graph"
                      onClick={() => setView(IDENTITY_VIEW)}
                    >
                      <Maximize2 />
                    </button>
                  </div>
                </div>
                {selectedNode && (
                  <aside className="entity-detail">
                    <div className="flex items-center justify-between">
                      <span className="type-name">
                        <i className="key-dot" style={{ background: ENTITY_HEX[selectedNode.type] }} />
                        {selectedNode.type}
                      </span>
                      <button className="icon-btn" aria-label="Close details" onClick={() => pick(null)}>
                        <X />
                      </button>
                    </div>
                    <h2>{selectedNode.name}</h2>
                    <p>{selectedNode.description}</p>
                    {!!connectedEdges.length && <h3>Relationships · {connectedEdges.length}</h3>}
                    {connectedEdges.map((e) => {
                      const outgoing = e.source === selectedNode.id
                      const other = nodeMap.get(outgoing ? e.target : e.source)
                      if (!other) return null
                      return (
                        <button
                          key={e.id}
                          className="relation"
                          onClick={() => {
                            setEnabledTypes(new Set(ENTITY_TYPES))
                            setSearch("")
                            pick(other.id)
                          }}
                        >
                          <ArrowRight size={14} style={{ transform: outgoing ? "" : "rotate(180deg)" }} />
                          <span>{e.relation.replaceAll("_", " ")}</span>
                          {other.name}
                        </button>
                      )
                    })}
                    <h3>Source memories · {selectedNode.cited_memory_ids.length}</h3>
                    {selectedNode.cited_memory_ids.map((id, i) => {
                      const memory = citingMemories.find((m) => m.id === id)
                      return (
                        <button className="source-note" key={id} onClick={() => onJumpToMemory(id)}>
                          {memory?.content || "Open source " + (i + 1)}
                          {memory && (
                            <small>
                              {agentDisplayName(memory.agent_kind)} · {formatRelativeTime(memory.updated_at)}
                            </small>
                          )}
                        </button>
                      )
                    })}
                  </aside>
                )}
              </section>
              <div className="map-caption">
                <span>
                  {searchLower ? matches.length + " matches" : visibleNodeIds.size + " entities"} ·{" "}
                  {directCount} relationships
                </span>
                <button
                  onClick={() => setShared(!shared)}
                  aria-pressed={shared}
                  title="Show dashed connections between entities mentioned in the same memory"
                >
                  <i />
                  Shared memories
                </button>
              </div>
            </>
          )}
          {/* Living Mental Model Cards */}
          {section === "cards" && (
            <section className="space-y-3">
              <div className="summary-grid">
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
                                {card.title.replace(
                                  /^local-([a-f0-9]{4})[a-f0-9]{12,}$/i,
                                  "Local project · $1",
                                )}
                              </h3>
                              {card.subtitle && <p className="text-[11px] text-muted">{card.subtitle}</p>}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={refreshing}
                            onClick={() => void handleRefreshCard(card)}
                            title="Refresh Mental Model Card"
                            className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2 py-1 text-[11px] font-medium text-secondary transition hover:border-indigo-500/40 hover:text-primary disabled:opacity-50"
                          >
                            <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
                            Refresh
                          </button>
                        </div>

                        <p className="mt-3 text-xs leading-relaxed text-secondary">{card.summary}</p>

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
                                        {b.cited_ids.map((cid, idx) => (
                                          <button
                                            key={cid}
                                            type="button"
                                            onClick={() => onJumpToMemory(cid)}
                                            className="rounded border border-indigo-500/25 bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/20"
                                          >
                                            Source {idx + 1}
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
                          <Sparkles className="h-3 w-3 text-indigo-400" />v{card.version} · conf{" "}
                          {Math.round(card.confidence * 100)}%
                        </span>
                        <span>Updated {formatRelativeTime(card.updated_at)}</span>
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          )}

          {/* Open handoffs Table */}
          {section === "loops" && (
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
                            <div className="font-medium text-primary leading-snug">{loop.content}</div>
                            <div className="mt-0.5 text-[11px] text-muted">
                              {loop.project_name ?? "Global"}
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
        </>
      )}
    </div>
  )
}
