/**
 * Scene: the drawn elements of one layout before ids are assigned.
 *
 * Builders create boxes as they walk the tree (each gets a creation sequence
 * number), positions are filled in by placement, and only the elements that
 * survive privacy pruning are emitted. `finalize` then assigns node ids,
 * marks duplicates (the earliest-created box of a person is the primary; with
 * repeatFamilies, the one under their own parents in the earliest tree that
 * draws them), routes edges and computes bounds.
 *
 * Privacy: a hidden person's box is 'hidden' with an `h:<n>` id, is never
 * linked to their other boxes, and a union with a hidden partner gets an
 * anonymous `c:<n>` id without its union id.
 */
import type { Id, ParentLinkKind } from '@ft/core';
import type { Resolved } from './options';
import type { LayoutEdge, LayoutNode, LayoutResult } from './types';

export interface SBox {
  readonly type: 'box';
  readonly personId: Id;
  readonly hidden: boolean;
  readonly gen: number;
  readonly seq: number;
  /** Which tree of a forest the box belongs to. */
  readonly tree: number;
  /** The line person of a descendant unit (under their own parents, or a root), not somebody's partner. */
  own: boolean;
  x: number;
  collapsedBranch: boolean;
  emitted: boolean;
}

export interface SUnion {
  readonly type: 'union';
  readonly unionId: Id | undefined;
  /** Generation of the partners; the node sits in the band below their row. */
  readonly gen: number;
  readonly seq: number;
  cx: number;
  cy: number;
  /** A partner is hidden: the node gets an anonymous couple id and no union id. */
  anonymous: boolean;
  emitted: boolean;
}

export type SEdge =
  | { kind: 'partner'; from: SBox; to: SUnion }
  | { kind: 'union-child'; from: SUnion; to: SBox; linkKind: ParentLinkKind; level: number }
  | { kind: 'parent-child'; from: SBox; to: SBox; linkKind: ParentLinkKind; level: number };

type Pt = { x: number; y: number };

export class Scene {
  /** The tree of a forest being built (stamped on new boxes). */
  tree = 0;
  private seq = 0;
  private readonly nodes: Array<SBox | SUnion> = [];
  private readonly edges: SEdge[] = [];

  constructor(readonly o: Resolved) {}

  box(personId: Id, gen: number): SBox {
    return { type: 'box', personId, hidden: this.o.hidden(personId), gen, seq: this.seq++, tree: this.tree, own: false, x: 0, collapsedBranch: false, emitted: false };
  }

  union(unionId: Id | undefined, gen: number): SUnion {
    return { type: 'union', unionId, gen, seq: this.seq++, cx: 0, cy: 0, anonymous: false, emitted: false };
  }

  rowTop(gen: number): number {
    return gen * this.o.pitch;
  }

  /**
   * Centre y of a union node of partners in row `gen`, staggered down by `k`
   * of `slots` slots. Union nodes stay within the upper 45% of the gap below the row.
   */
  unionY(gen: number, k: number, slots: number): number {
    const { u, vGap, nh } = this.o;
    const avail = 0.45 * vGap - u;
    const step = slots > 1 ? Math.min(1.5 * u, avail / (slots - 1)) : 0;
    return this.rowTop(gen) + nh + u + k * step;
  }

  /**
   * y of the horizontal bus above the children's row `gen`. Edges from
   * different unions of one family get different bus levels (level 0 lowest)
   * so their buses never merge into one line; all levels stay below the
   * lowest possible union node.
   */
  busY(gen: number, level: number, maxLevel: number): number {
    const { u, vGap } = this.o;
    const region = 0.4 * vGap - 0.75 * u;
    const step = maxLevel > 0 ? Math.min(0.6 * u, region / maxLevel) : 0;
    return this.rowTop(gen) - 0.15 * vGap - level * step;
  }

  emit(el: SBox | SUnion): void {
    if (el.emitted) return;
    el.emitted = true;
    this.nodes.push(el);
  }

  edge(e: SEdge): void {
    this.edges.push(e);
  }

  /** Assigns ids, routes edges and translates everything so the root box's left edge is x = 0. */
  finalize(root: SBox): LayoutResult {
    const { nw, nh, u } = this.o;
    const dx = -root.x;
    for (const n of this.nodes) {
      if (n.type === 'box') n.x += dx;
      else n.cx += dx;
    }
    const used = new Set<string>();
    // Next suffix to try per base, so a person drawn k times costs O(k), not O(k²).
    const nextSuffix = new Map<string, number>();
    const alloc = (base: string): string => {
      if (!used.has(base)) {
        used.add(base);
        return base;
      }
      for (let k = nextSuffix.get(base) ?? 2; ; k++) {
        const id = `${base}#${k}`;
        if (!used.has(id)) {
          used.add(id);
          nextSuffix.set(base, k + 1);
          return id;
        }
      }
    };
    const ids = new Map<SBox | SUnion, string>();
    const primary = new Map<Id, SBox>();
    const boxes = this.nodes.filter((n): n is SBox => n.type === 'box');
    for (const b of boxes) {
      if (b.hidden) continue;
      const p = primary.get(b.personId);
      if (!p || this.before(b, p)) primary.set(b.personId, b);
    }
    // Primaries first so they get the plain ids; hidden boxes never reveal the person id.
    for (const b of boxes) if (!b.hidden && primary.get(b.personId) === b) ids.set(b, alloc(`p:${b.personId}`));
    let hiddenN = 0;
    for (const b of boxes) if (b.hidden) ids.set(b, alloc(`h:${++hiddenN}`));
    for (const b of boxes) if (!ids.has(b)) ids.set(b, alloc(`p:${b.personId}`));
    let coupleN = 0;
    for (const n of this.nodes) {
      if (n.type === 'union') ids.set(n, n.unionId !== undefined && !n.anonymous ? alloc(`u:${n.unionId}`) : alloc(`c:${++coupleN}`));
    }
    const idOf = (n: SBox | SUnion): string => ids.get(n) as string;

    const nodes: LayoutNode[] = this.nodes.map((n) => {
      if (n.type === 'union') {
        const node: LayoutNode = { id: idOf(n), kind: 'union', x: n.cx - u / 2, y: n.cy - u / 2, width: u, height: u, generation: n.gen };
        if (n.unionId !== undefined && !n.anonymous) node.unionId = n.unionId;
        return node;
      }
      const node: LayoutNode = { id: idOf(n), kind: n.hidden ? 'hidden' : 'person', x: n.x, y: this.rowTop(n.gen), width: nw, height: nh, generation: n.gen };
      if (!n.hidden) {
        node.personId = n.personId;
        const p = primary.get(n.personId);
        if (p && p !== n) node.duplicateOf = idOf(p);
      }
      if (n.collapsedBranch) node.collapsedBranch = true;
      return node;
    });

    const maxLevel = new Map<number, number>();
    for (const e of this.edges) if (e.kind !== 'partner') maxLevel.set(e.to.gen, Math.max(maxLevel.get(e.to.gen) ?? 0, e.level));
    const edges: LayoutEdge[] = this.edges.map((e) => {
      const out: LayoutEdge = { from: idOf(e.from), to: idOf(e.to), kind: e.kind, points: this.route(e, maxLevel.get(e.to.gen) ?? 0) };
      if (e.kind !== 'partner') out.linkKind = e.linkKind;
      return out;
    });
    for (const b of boxes) {
      const p = b.hidden ? undefined : primary.get(b.personId);
      if (p && p !== b && !(this.o.repeatFamilies && p.tree === b.tree)) edges.push({ from: idOf(b), to: idOf(p), kind: 'same-person', points: this.samePerson(b, p) });
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const grow = (x: number, y: number): void => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };
    for (const n of nodes) {
      grow(n.x, n.y);
      grow(n.x + n.width, n.y + n.height);
    }
    for (const e of edges) for (const p of e.points) grow(p.x, p.y);
    return { nodes, edges, bounds: { minX, minY, maxX, maxY }, rootNodeId: idOf(root) };
  }

  /** Is box `a` a better primary for its person than `b`? */
  private before(a: SBox, b: SBox): boolean {
    if (this.o.repeatFamilies) {
      if (a.tree !== b.tree) return a.tree < b.tree;
      if (a.own !== b.own) return a.own;
    }
    return a.seq < b.seq;
  }

  private route(e: SEdge, maxLevel: number): Pt[] {
    const { nw, nh, u } = this.o;
    if (e.kind === 'partner') {
      const px = e.from.x + nw / 2;
      const top = this.rowTop(e.from.gen) + nh;
      const { cx, cy } = e.to;
      if (Math.abs(px - cx) <= u / 2) return clean([{ x: px, y: top }, { x: px, y: cy - u / 2 }]);
      const side = px < cx ? cx - u / 2 : cx + u / 2;
      return clean([{ x: px, y: top }, { x: px, y: cy }, { x: side, y: cy }]);
    }
    const child = e.to;
    const ccx = child.x + nw / 2;
    const ctop = this.rowTop(child.gen);
    const bus = this.busY(child.gen, e.level, maxLevel);
    const start: Pt =
      e.kind === 'union-child' ? { x: e.from.cx, y: e.from.cy + u / 2 } : { x: e.from.x + nw / 2, y: this.rowTop(e.from.gen) + nh };
    return clean([start, { x: start.x, y: bus }, { x: ccx, y: bus }, { x: ccx, y: ctop }]);
  }

  /** L-shaped connector from a duplicate box to its primary, from border to border. */
  private samePerson(d: SBox, p: SBox): Pt[] {
    const { nw, nh } = this.o;
    const dTop = this.rowTop(d.gen);
    const pTop = this.rowTop(p.gen);
    const dcx = d.x + nw / 2;
    const pcx = p.x + nw / 2;
    if (d.gen === p.gen) {
      const y = dTop + nh / 2;
      return d.x < p.x ? [{ x: d.x + nw, y }, { x: p.x, y }] : [{ x: d.x, y }, { x: p.x + nw, y }];
    }
    const down = pTop > dTop;
    const startY = down ? dTop + nh : dTop;
    if (dcx >= p.x && dcx <= p.x + nw) return [{ x: dcx, y: startY }, { x: dcx, y: down ? pTop : pTop + nh }];
    const pcy = pTop + nh / 2;
    return [{ x: dcx, y: startY }, { x: dcx, y: pcy }, { x: dcx < pcx ? p.x : p.x + nw, y: pcy }];
  }
}

/** Drops repeated points and middle points of straight runs. */
function clean(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && last.x === p.x && last.y === p.y) continue;
    const prev = out[out.length - 2];
    if (prev && last && ((prev.x === last.x && last.x === p.x) || (prev.y === last.y && last.y === p.y))) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}
