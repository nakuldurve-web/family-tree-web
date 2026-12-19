import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { layoutDescendants, visibleIn, type LayoutEdge, type LayoutNode, type LayoutResult } from '../src/index';
import { TreeBuilder } from './helpers';

const node = (id: string, x: number, y: number, w = 10, h = 10): LayoutNode => ({ id, kind: 'person', personId: id, x, y, width: w, height: h, generation: 0 });
const edge = (from: string, to: string, points: Array<[number, number]>): LayoutEdge => ({ from, to, kind: 'parent-child', linkKind: 'birth', points: points.map(([x, y]) => ({ x, y })) });
const layout = (nodes: LayoutNode[], edges: LayoutEdge[]): LayoutResult => ({ nodes, edges, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, rootNodeId: nodes[0]?.id ?? '' });

describe('visibleIn', () => {
  const l = layout(
    [node('in', 10, 10), node('edge', 95, 95), node('out', 200, 200), node('touch', 100, 0), node('big', -50, -50, 300, 300)],
    [
      edge('a', 'b', [[10, 10], [20, 10]]), // fully inside
      edge('a', 'c', [[-50, 50], [150, 50]]), // crosses, no point inside
      edge('a', 'd', [[150, -10], [150, 300]]), // outside
      edge('a', 'e', [[-10, -10], [-10, 50], [50, 50]]), // second segment enters
      edge('a', 'f', [[-20, 120], [120, -20]]), // diagonal crossing (defensive)
    ],
  );

  it('returns nodes intersecting the viewport, boundaries included', () => {
    const v = visibleIn(l, { x: 0, y: 0, width: 100, height: 100 });
    expect(v.nodes.map((n) => n.id)).toEqual(['in', 'edge', 'touch', 'big']);
  });

  it('returns edges with a point or a segment inside the viewport', () => {
    const v = visibleIn(l, { x: 0, y: 0, width: 100, height: 100 });
    expect(v.edges.map((e) => e.to)).toEqual(['b', 'c', 'e', 'f']);
  });

  it('normalises negative sizes and rejects non-finite viewports', () => {
    expect(visibleIn(l, { x: 100, y: 100, width: -100, height: -100 })).toEqual(visibleIn(l, { x: 0, y: 0, width: 100, height: 100 }));
    expect(visibleIn(l, { x: Number.NaN, y: 0, width: 1, height: 1 })).toEqual({ nodes: [], edges: [] });
  });

  it('returns everything for a viewport covering the bounds, nothing far away', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'a').child('u', 'b').union('ua', 'a', 'x').child('ua', 'aa');
    const real = layoutDescendants(t.state, 'r');
    const b = real.bounds;
    const all = visibleIn(real, { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY });
    expect(all.nodes).toHaveLength(real.nodes.length);
    expect(all.edges).toHaveLength(real.edges.length);
    expect(visibleIn(real, { x: b.maxX + 1000, y: 0, width: 10, height: 10 })).toEqual({ nodes: [], edges: [] });
  });

  it('agrees with a brute-force sampling check for random viewports', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'a').child('u', 'b').child('u', 'c').union('ub', 'b', 'x').child('ub', 'bb');
    const real = layoutDescendants(t.state, 'r');
    fc.assert(
      fc.property(fc.integer({ min: -400, max: 800 }), fc.integer({ min: -100, max: 400 }), fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 300 }), (x, y, w, h) => {
        const v = visibleIn(real, { x, y, width: w, height: h });
        for (const n of real.nodes) {
          const hit = n.x <= x + w && n.x + n.width >= x && n.y <= y + h && n.y + n.height >= y;
          expect(v.nodes.includes(n)).toBe(hit);
        }
        for (const e of real.edges) {
          // Orthogonal segments: a segment hits when its bounding box meets the viewport.
          let hit = false;
          for (let i = 1; i < e.points.length; i++) {
            const a = e.points[i - 1]!;
            const b = e.points[i]!;
            if (Math.min(a.x, b.x) <= x + w && Math.max(a.x, b.x) >= x && Math.min(a.y, b.y) <= y + h && Math.max(a.y, b.y) >= y) hit = true;
          }
          expect(v.edges.includes(e)).toBe(hit);
        }
      }),
      { numRuns: 300 },
    );
  });
});
