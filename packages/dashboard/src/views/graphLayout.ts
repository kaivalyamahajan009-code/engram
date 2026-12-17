import type { GraphNode, GraphEdge } from "../types"

export type Link = Pick<GraphEdge, "id" | "source" | "target" | "relation"> & { shared?: boolean }

// Link co-mentions to the most frequently cited term in each record. These
// are visual guides only, never persisted or counted as extracted relations.
export function graphLinks(nodes: GraphNode[], edges: GraphEdge[], includeShared: boolean) {
  const known = new Set(nodes.map((n) => n.id))
  const links: Link[] = edges.filter((e) => known.has(e.source) && known.has(e.target))
  if (!includeShared) return links
  const anchor = new Map<string, string>()
  const pairs = new Set(links.flatMap((e) => [e.source + "/" + e.target, e.target + "/" + e.source]))
  for (const node of [...nodes].sort((a, b) => b.mention_count - a.mention_count)) {
    for (const key of node.cited_memory_ids) {
      const source = anchor.get(key)
      if (!source) {
        anchor.set(key, node.id)
        continue
      }
      const id = source + "/" + node.id
      if (source === node.id || pairs.has(id)) continue
      pairs.add(id)
      links.push({ id, source, target: node.id, relation: "Shared memory", shared: true })
    }
  }
  return links
}

// A stable starting spiral, damped springs and a bounded field keep the map
// reproducible. Geometry stays fixed while users filter or inspect an entity.
export function layout(nodes: GraphNode[], links: Link[], width: number, height: number) {
  const narrow = width < 550
  const gap = Math.max(40, Math.min(138, Math.sqrt((width * height) / Math.max(nodes.length, 1)) * 0.82))
  const points = nodes.map((n, i) => {
    const a = i * 2.4
    const r = Math.sqrt(i / nodes.length) * 0.4
    return {
      ...n,
      x: width * (0.5 + r * Math.cos(a)),
      y: height * (0.5 + r * Math.sin(a)),
      vx: 0,
      vy: 0,
      radius: Math.min(19, 4.5 + Math.sqrt(n.mention_count || 1) * 2.4),
      degree: 0,
    }
  })
  const byId = new Map(points.map((p) => [p.id, p]))
  const springs = links.map((l) => {
    const a = byId.get(l.source)!,
      b = byId.get(l.target)!
    if (!l.shared) {
      a.degree++
      b.degree++
    }
    return { a, b, shared: l.shared }
  })
  const padX = Math.min(width * 0.08, 62)
  for (let step = 0; step < 150; step++) {
    for (let i = 0; i < points.length; i++) {
      const a = points[i]
      for (let j = i + 1; j < points.length; j++) {
        const b = points[j],
          dx = b.x - a.x || 0.01,
          dy = b.y - a.y || 0.01
        const distance = Math.hypot(dx * (narrow ? 1.1 : 0.77), dy * (narrow ? 0.8 : 1))
        const f =
          ((gap * gap * gap * 0.014) / Math.max(distance * distance, 100) +
            Math.max(0, gap * 0.7 - distance) * 0.14) /
          distance
        a.vx -= dx * f
        a.vy -= dy * f
        b.vx += dx * f
        b.vy += dy * f
      }
    }
    for (const { a, b, shared } of springs) {
      const dx = b.x - a.x,
        dy = b.y - a.y,
        d = Math.hypot(dx, dy) || 1
      const f = ((d - gap * (shared ? 1.36 : 1.13)) * (shared ? 0.038 : 0.085)) / d
      a.vx += dx * f
      a.vy += dy * f
      b.vx -= dx * f
      b.vy -= dy * f
    }
    for (const p of points) {
      p.vx = (p.vx + (width / 2 - p.x) * (narrow ? 0.021 : 0.008)) * 0.65
      p.vy = (p.vy + (height / 2 - p.y) * (narrow ? 0.006 : 0.017)) * 0.65
      p.x = Math.min(width - padX, Math.max(padX, p.x + p.vx))
      p.y = Math.min(height - 44, Math.max(35, p.y + p.vy))
    }
  }
  return points.sort((a, b) => b.mention_count - a.mention_count || b.degree - a.degree)
}

export function placeLabels(
  points: ReturnType<typeof layout>,
  view: { x: number; y: number; k: number },
  w: number,
  h: number,
  focus: string | null,
) {
  const coords = points.map((p) => ({
    id: p.id,
    x: p.x * view.k + view.x,
    y: p.y * view.k + view.y,
    r: p.radius * Math.sqrt(view.k),
  }))
  const busy = coords.map((p) => ({ x: p.x, y: p.y, w: p.r + 4, h: p.r + 4 }))
  busy.push({ x: w - 88, y: h - 31, w: 88, h: 25 })
  const result = new Map<string, { x: number; y: number; text: string }>()
  const order = points
    .map((p, i) => ({ p, i }))
    .sort((a, b) => Number(b.p.id === focus) - Number(a.p.id === focus))
  for (const { p, i } of order) {
    const { x, y, r } = coords[i]
    if (x < 0 || x > w || y < 0 || y > h) continue
    const limit = p.id === focus ? Math.min(52, Math.floor(w / 8)) : view.k > 1.4 ? 32 : w < 550 ? 13 : 21
    const text = p.name.length > limit ? p.name.slice(0, limit - 1) + "…" : p.name
    const half = text.length * 3.65 + 6
    for (const dy of [r + 15, -r - 15]) {
      const cx = Math.max(half, Math.min(w - half, x))
      const cy = y + dy
      if (cy < 10 || cy > h - 10) continue
      if (p.id !== focus && busy.some((b) => Math.abs(b.x - cx) < b.w + half && Math.abs(b.y - cy) < b.h + 9))
        continue
      busy.push({ x: cx, y: cy, w: half, h: 10 })
      result.set(p.id, { x: cx, y: cy, text })
      break
    }
    if (!result.has(p.id) && view.k >= 1 && p.mention_count >= 3 && w < 550 && x > 0 && y > 0) {
      const cx = Math.max(half, Math.min(w - half, x)),
        cy = y + r + 15
      if (
        cy < h - 68 &&
        ![...result.values()].some(
          (label) => Math.abs(label.y - cy) < 20 && Math.abs(label.x - cx) < half * 2,
        )
      ) {
        busy.push({ x: cx, y: cy, w: half, h: 10 })
        result.set(p.id, { x: cx, y: cy, text })
      }
    }
  }
  return result
}
