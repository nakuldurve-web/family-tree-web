import { expect } from 'vitest';
import type { Id, TreeState } from '@ft/core';
import type { LayoutEdge, LayoutNode, LayoutResult } from '../src/index';

export { NOW, TreeBuilder } from './builder';

export const persons = (l: LayoutResult): LayoutNode[] => l.nodes.filter((n) => n.kind !== 'union');
export const unionsOfLayout = (l: LayoutResult): LayoutNode[] => l.nodes.filter((n) => n.kind === 'union');
export const boxesOf = (l: LayoutResult, personId: Id): LayoutNode[] => l.nodes.filter((n) => n.personId === personId);
export const primaryOf = (l: LayoutResult, personId: Id): LayoutNode | undefined => l.nodes.find((n) => n.personId === personId && !n.duplicateOf);
export const nodeById = (l: LayoutResult, id: string): LayoutNode => {
  const n = l.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`no node ${id}`);
  return n;
};
export const drawnPersonIds = (l: LayoutResult): Set<Id> => new Set(l.nodes.flatMap((n) => (n.personId !== undefined && n.kind === 'person' ? [n.personId] : [])));

/** Is some box of `parent` joined to some box of `child` (directly, or via a union node)? */
export function connected(l: LayoutResult, parent: Id, child: Id, linkKind?: LayoutEdge['linkKind']): boolean {
  const pIds = new Set(boxesOf(l, parent).map((n) => n.id));
  const cIds = new Set(boxesOf(l, child).map((n) => n.id));
  const ok = (e: LayoutEdge): boolean => linkKind === undefined || e.linkKind === linkKind;
  for (const e of l.edges) {
    if (e.kind === 'parent-child' && pIds.has(e.from) && cIds.has(e.to) && ok(e)) return true;
  }
  const unionsOfParent = new Set(l.edges.filter((e) => e.kind === 'partner' && pIds.has(e.from)).map((e) => e.to));
  return l.edges.some((e) => e.kind === 'union-child' && unionsOfParent.has(e.from) && cIds.has(e.to) && ok(e));
}

/** Are a and b partners of one drawn union node? */
export function partnered(l: LayoutResult, a: Id, b: Id): boolean {
  const aIds = new Set(boxesOf(l, a).map((n) => n.id));
  const bIds = new Set(boxesOf(l, b).map((n) => n.id));
  const ua = new Set(l.edges.filter((e) => e.kind === 'partner' && aIds.has(e.from)).map((e) => e.to));
  return l.edges.some((e) => e.kind === 'partner' && bIds.has(e.from) && ua.has(e.to));
}

const overlaps = (a: LayoutNode, b: LayoutNode, eps = 1e-6): boolean =>
  a.x < b.x + b.width - eps && b.x < a.x + a.width - eps && a.y < b.y + b.height - eps && b.y < a.y + a.height - eps;

/** Pairs of overlapping node rectangles (sweep over x). */
export function overlappingPairs(l: LayoutResult): Array<[string, string]> {
  const ns = [...l.nodes].sort((a, b) => a.x - b.x);
  const out: Array<[string, string]> = [];
  for (let i = 0; i < ns.length; i++) {
    const a = ns[i] as LayoutNode;
    for (let j = i + 1; j < ns.length; j++) {
      const b = ns[j] as LayoutNode;
      if (b.x >= a.x + a.width) break;
      if (overlaps(a, b)) out.push([a.id, b.id]);
    }
  }
  return out;
}

const onBorder = (n: LayoutNode, p: { x: number; y: number }, eps = 1e-6): boolean =>
  p.x >= n.x - eps &&
  p.x <= n.x + n.width + eps &&
  p.y >= n.y - eps &&
  p.y <= n.y + n.height + eps &&
  (Math.abs(p.x - n.x) < eps || Math.abs(p.x - n.x - n.width) < eps || Math.abs(p.y - n.y) < eps || Math.abs(p.y - n.y - n.height) < eps);

/**
 * Edges never claim a relationship the data does not hold: a parent-child edge
 * comes from a parent, a union-child edge from a couple with at least one parent
 * of the child, and a union node with a union id joins that union's partners.
 */
export function expectTruthful(l: LayoutResult, state: TreeState, includeNonBirth = true): void {
  const parents = new Map<Id, Set<Id>>();
  for (const pl of Object.values(state.parentLinks)) {
    if (pl.deletedAt !== undefined || (!includeNonBirth && pl.kind !== 'birth' && pl.kind !== 'unknown')) continue;
    if (!parents.has(pl.childId)) parents.set(pl.childId, new Set());
    parents.get(pl.childId)!.add(pl.parentId);
  }
  const byId = new Map(l.nodes.map((n) => [n.id, n]));
  const partnersOf = (unionNode: string): Array<Id | undefined> =>
    l.edges.filter((e) => e.kind === 'partner' && e.to === unionNode).map((e) => byId.get(e.from)?.personId);
  for (const n of unionsOfLayout(l)) {
    if (n.unionId === undefined) continue;
    const u = state.unions[n.unionId];
    expect(u?.deletedAt, `union ${n.unionId}`).toBeUndefined();
    for (const p of partnersOf(n.id)) if (p !== undefined) expect(u!.partners, `${n.id} joins ${p}`).toContain(p);
  }
  for (const e of l.edges) {
    const child = byId.get(e.to)?.personId;
    if (child === undefined) continue;
    const ps = parents.get(child) ?? new Set<Id>();
    if (e.kind === 'parent-child') {
      const p = byId.get(e.from)?.personId;
      if (p !== undefined) expect(ps.has(p), `${e.from} -> ${e.to}: not a parent`).toBe(true);
    } else if (e.kind === 'union-child') {
      expect(partnersOf(e.from).some((p) => p === undefined || ps.has(p)), `${e.from} -> ${e.to}: no partner is a parent`).toBe(true);
    }
  }
}

/** Invariants every layout must satisfy, whatever the input (`linked`: a duplicate has a line to its primary; not with repeatFamilies). */
export function expectWellFormed(l: LayoutResult, linked = true): void {
  const ids = new Set<string>();
  for (const n of l.nodes) {
    expect(ids.has(n.id), `duplicate node id ${n.id}`).toBe(false);
    ids.add(n.id);
    for (const v of [n.x, n.y, n.width, n.height]) expect(Number.isFinite(v)).toBe(true);
    if (n.kind === 'hidden') expect(n.personId).toBeUndefined();
    if (n.kind === 'person') expect(typeof n.personId).toBe('string');
    if (n.kind === 'union') expect(n.personId).toBeUndefined();
  }
  expect(ids.has(l.rootNodeId)).toBe(true);
  expect(overlappingPairs(l)).toEqual([]);

  // Rows: one y per generation for boxes, increasing with generation; union nodes inside the band below their row.
  const rowY = new Map<number, number>();
  for (const n of l.nodes) {
    if (n.kind === 'union') continue;
    const y = rowY.get(n.generation);
    if (y === undefined) rowY.set(n.generation, n.y);
    else expect(n.y).toBe(y);
  }
  const gens = [...rowY.keys()].sort((a, b) => a - b);
  for (let i = 1; i < gens.length; i++) expect(rowY.get(gens[i] as number)!).toBeGreaterThan(rowY.get(gens[i - 1] as number)!);
  const boxH = l.nodes.find((n) => n.kind !== 'union')?.height ?? 0;
  for (const n of unionsOfLayout(l)) {
    const top = rowY.get(n.generation);
    if (top === undefined) continue;
    expect(n.y).toBeGreaterThan(top + boxH);
    const below = rowY.get(n.generation + 1);
    if (below !== undefined) expect(n.y + n.height).toBeLessThan(below);
  }

  const byId = new Map(l.nodes.map((n) => [n.id, n]));
  for (const e of l.edges) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    expect(from, `edge from ${e.from}`).toBeDefined();
    expect(to, `edge to ${e.to}`).toBeDefined();
    expect(e.points.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < e.points.length; i++) {
      const a = e.points[i - 1]!;
      const b = e.points[i]!;
      expect(a.x === b.x || a.y === b.y, `edge ${e.from}->${e.to} is not orthogonal`).toBe(true);
    }
    if (e.kind === 'partner') {
      expect(from!.kind).not.toBe('union');
      expect(to!.kind).toBe('union');
      expect(to!.generation).toBe(from!.generation);
    } else if (e.kind === 'union-child') {
      expect(from!.kind).toBe('union');
      expect(to!.generation).toBe(from!.generation + 1);
    } else if (e.kind === 'parent-child') {
      expect(to!.generation).toBe(from!.generation + 1);
    } else {
      expect(from!.duplicateOf).toBe(to!.id);
    }
    if (e.kind !== 'partner' && e.kind !== 'same-person') expect(e.linkKind).toBeDefined();
    // Edges start on the border of their source node and end on the border of their target.
    expect(onBorder(from!, e.points[0]!), `edge ${e.from}->${e.to} starts off its node`).toBe(true);
    expect(onBorder(to!, e.points[e.points.length - 1]!), `edge ${e.from}->${e.to} ends off its node`).toBe(true);
  }
  // Every union node joins exactly two distinct boxes.
  for (const n of unionsOfLayout(l)) {
    const ps = l.edges.filter((e) => e.kind === 'partner' && e.to === n.id).map((e) => e.from);
    expect(ps.length, `union ${n.id} partners`).toBe(2);
    expect(new Set(ps).size).toBe(2);
  }
  for (const n of l.nodes) {
    if (!n.duplicateOf) continue;
    const p = byId.get(n.duplicateOf);
    expect(p?.personId).toBe(n.personId);
    expect(p?.duplicateOf).toBeUndefined();
    if (linked) expect(l.edges.some((e) => e.kind === 'same-person' && e.from === n.id && e.to === n.duplicateOf)).toBe(true);
  }
  // Each visible person has exactly one primary box.
  const primaries = new Map<Id, number>();
  for (const n of l.nodes) if (n.personId !== undefined && !n.duplicateOf) primaries.set(n.personId, (primaries.get(n.personId) ?? 0) + 1);
  for (const c of primaries.values()) expect(c).toBe(1);
  const b = l.bounds;
  for (const n of l.nodes) {
    expect(n.x).toBeGreaterThanOrEqual(b.minX);
    expect(n.y).toBeGreaterThanOrEqual(b.minY);
    expect(n.x + n.width).toBeLessThanOrEqual(b.maxX);
    expect(n.y + n.height).toBeLessThanOrEqual(b.maxY);
  }
}
