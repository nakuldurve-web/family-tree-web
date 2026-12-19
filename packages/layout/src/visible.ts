import type { LayoutEdge, LayoutNode, LayoutResult, Viewport } from './types';

type Rect = { x0: number; y0: number; x1: number; y1: number };

const rectOf = (v: Viewport): Rect => ({ x0: v.x, y0: v.y, x1: v.x + v.width, y1: v.y + v.height });

const inside = (r: Rect, x: number, y: number): boolean => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;

/** Liang–Barsky: does the segment (a → b) touch the closed rectangle? */
function segmentHits(r: Rect, ax: number, ay: number, bx: number, by: number): boolean {
  if (inside(r, ax, ay) || inside(r, bx, by)) return true;
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, ax - r.x0) && clip(dx, r.x1 - ax) && clip(-dy, ay - r.y0) && clip(dy, r.y1 - ay) && t0 <= t1;
}

export function nodeVisible(n: LayoutNode, r: Rect): boolean {
  return n.x <= r.x1 && n.x + n.width >= r.x0 && n.y <= r.y1 && n.y + n.height >= r.y0;
}

export function edgeVisible(e: LayoutEdge, r: Rect): boolean {
  const pts = e.points;
  if (pts.length === 1) {
    const p = pts[0] as { x: number; y: number };
    return inside(r, p.x, p.y);
  }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as { x: number; y: number };
    const b = pts[i] as { x: number; y: number };
    if (segmentHits(r, a.x, a.y, b.x, b.y)) return true;
  }
  return false;
}

/**
 * Nodes whose rectangle intersects the viewport and edges with a point or a
 * segment inside it (boundaries count as inside). A viewport with negative
 * size is normalised; one with non-finite numbers matches nothing.
 */
export function visibleIn(layout: LayoutResult, viewport: Viewport): { nodes: LayoutNode[]; edges: LayoutEdge[] } {
  const v = { ...viewport };
  if (![v.x, v.y, v.width, v.height].every((n) => typeof n === 'number' && Number.isFinite(n))) return { nodes: [], edges: [] };
  if (v.width < 0) {
    v.x += v.width;
    v.width = -v.width;
  }
  if (v.height < 0) {
    v.y += v.height;
    v.height = -v.height;
  }
  const r = rectOf(v);
  return { nodes: layout.nodes.filter((n) => nodeVisible(n, r)), edges: layout.edges.filter((e) => edgeVisible(e, r)) };
}
