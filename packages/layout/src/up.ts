/**
 * Ancestor (pedigree) units, laid out as an upward tidy tree of strips.
 *
 * A unit is one person box with its parent groups above: a couple (with a
 * union node, real or implicit) or a single parent. Each parent owns its own
 * strip, so a father's ancestry sits above the father and a mother's above the
 * mother; the child is centred under its parents' union node. In neighbourhood
 * layouts (`relatives`) a unit's row also holds the person's other partners
 * and siblings, on the side away from the co-parent.
 */
import type { Id, ParentLink, ParentLinkKind } from '@ft/core';
import { combineKinds, implicitPairable, isBirthLike, type Family } from './family';
import type { Resolved } from './options';
import type { SBox, SUnion, Scene } from './scene';

export interface UpCtx {
  fam: Family;
  o: Resolved;
  scene: Scene;
  inScope: (id: Id) => boolean;
  /** Persons already expanded upwards. */
  expanded: Set<Id>;
  /** Union ids already drawn by an up unit (couples and extra partners). */
  drawn: Set<string>;
  /** Add other partners and siblings beside each non-root person. */
  relatives: boolean;
}

type Side = 'left' | 'right' | 'center';

interface AGroup {
  members: AUnit[];
  union: SUnion | undefined;
  kinds: Map<Id, ParentLinkKind>;
  kept: AUnit[];
}

interface AExtra {
  box: SBox;
  union: SUnion;
  marked: boolean;
  kept: boolean;
}

type Anchor = { kind: 'group'; group: AGroup } | { kind: 'extra'; owner: AUnit; extra: AExtra } | { kind: 'parent'; member: AUnit };

export interface ASib {
  box: SBox;
  /** The sibling's parents (allowed kinds) and link kinds. */
  parentKinds: Map<Id, ParentLinkKind>;
  /** Drawn elsewhere (the root's row of a neighbourhood): not part of this unit's head. */
  external: boolean;
  isKept: () => boolean;
  anchor?: Anchor;
}

export interface AUnit {
  box: SBox;
  gen: number;
  side: Side;
  coParent: Id | undefined;
  anchor: boolean;
  dup: boolean;
  groups: AGroup[];
  extras: AExtra[];
  sibs: ASib[];
  marked: boolean;
  kept: boolean;
  // measured
  items: SBox[];
  itemX: number[];
  keptGroups: AGroup[];
  memberLefts: number[][];
  width: number;
  blockLeft: number;
  groupsShift: number;
  selfOffset: number;
}

export interface UpTree {
  root: AUnit;
  order: AUnit[];
}

export function newAUnit(box: SBox, side: Side, coParent?: Id, anchor = false): AUnit {
  return {
    box,
    gen: box.gen,
    side,
    coParent,
    anchor,
    dup: false,
    groups: [],
    extras: [],
    sibs: [],
    marked: false,
    kept: false,
    items: [box],
    itemX: [0],
    keptGroups: [],
    memberLefts: [],
    width: 0,
    blockLeft: 0,
    groupsShift: 0,
    selfOffset: 0,
  };
}

/**
 * Pairs a person's parents into groups: two parents of the same category
 * (birth-like or not) joined by a union, else two parents that may form an
 * implicit couple (see `implicitPairable`: never step-parents), else single parents.
 */
export function pairParents(fam: Family, links: readonly ParentLink[]): Array<{ ids: Id[]; unionId: Id | undefined; kinds: Map<Id, ParentLinkKind> }> {
  const used = new Set<number>();
  const out: Array<{ ids: Id[]; unionId: Id | undefined; kinds: Map<Id, ParentLinkKind> }> = [];
  links.forEach((a, i) => {
    if (used.has(i)) return;
    used.add(i);
    let mate: ParentLink | undefined;
    let unionId: Id | undefined;
    for (let j = i + 1; j < links.length && !mate; j++) {
      const b = links[j] as ParentLink;
      if (used.has(j) || isBirthLike(a.kind) !== isBirthLike(b.kind)) continue;
      const u = fam.unionBetween(a.parentId, b.parentId, a.unionId ?? b.unionId);
      if (u) {
        mate = b;
        unionId = u.id;
        used.add(j);
      }
    }
    for (let j = i + 1; j < links.length && !mate; j++) {
      const b = links[j] as ParentLink;
      if (used.has(j) || !implicitPairable(a.kind, b.kind)) continue;
      mate = b;
      used.add(j);
    }
    const kinds = new Map<Id, ParentLinkKind>([[a.parentId, a.kind]]);
    if (mate) kinds.set(mate.parentId, mate.kind);
    const ids = mate ? [a.parentId, mate.parentId].sort((x, y) => fam.compareCouple(x, y)) : [a.parentId];
    out.push({ ids, unionId, kinds });
  });
  return out;
}

/** Children of any of `parentIds` (allowed kinds, in scope), sorted in sibling order; includes `self`. */
export function sibshipOf(
  fam: Family,
  self: Id,
  parentIds: readonly Id[],
  inScope: (id: Id) => boolean,
): Array<{ id: Id; parentKinds: Map<Id, ParentLinkKind> }> {
  const seen = new Set<Id>([self]);
  const ids: Id[] = [self];
  for (const p of parentIds) {
    for (const l of fam.childLinks(p)) {
      if (seen.has(l.childId) || !inScope(l.childId)) continue;
      seen.add(l.childId);
      ids.push(l.childId);
    }
  }
  const keyed = ids.map((id) => ({ id, rank: fam.rankAmong(id, parentIds) }));
  keyed.sort((a, b) => fam.compareChildren(a, b));
  return keyed.map(({ id }) => ({ id, parentKinds: new Map(fam.parentLinks(id).map((l) => [l.parentId, l.kind])) }));
}

export function buildUp(ctx: UpCtx, root: AUnit): UpTree {
  const order: AUnit[] = [];
  const stack = [root];
  while (stack.length) {
    const unit = stack.pop() as AUnit;
    order.push(unit);
    const parents = expandUp(ctx, unit);
    for (let i = parents.length - 1; i >= 0; i--) stack.push(parents[i] as AUnit);
  }
  return { root, order };
}

function expandUp(ctx: UpCtx, unit: AUnit): AUnit[] {
  const { fam, o, scene, inScope } = ctx;
  const X = unit.box.personId;
  if (ctx.expanded.has(X)) {
    unit.dup = true;
    return [];
  }
  ctx.expanded.add(X);
  const gen = unit.gen;
  const withRelatives = ctx.relatives && unit.side !== 'center';
  if (withRelatives) {
    for (const u of fam.unions(X)) {
      const W = fam.partnerIn(u, X);
      if (W === unit.coParent || !inScope(W) || ctx.drawn.has(u.id)) continue;
      ctx.drawn.add(u.id);
      // Remarried to the same partner: one box and one couple node (the first union's) for all their unions.
      if (unit.extras.some((e) => e.box.personId === W)) continue;
      unit.extras.push({ box: scene.box(W, gen), union: scene.union(u.id, gen), marked: false, kept: false });
    }
  }
  const links = fam.parentLinks(X);
  if (o.collapsed.has(X) || -gen >= o.maxUp) {
    unit.box.collapsedBranch = links.some((l) => !o.hidden(l.parentId));
    return [];
  }
  const inLinks = links.filter((l) => inScope(l.parentId));
  if (links.some((l) => !inScope(l.parentId) && !o.hidden(l.parentId))) unit.box.collapsedBranch = true;
  const members: AUnit[] = [];
  for (const g of pairParents(fam, inLinks)) {
    const ms = g.ids.map((id, i) =>
      newAUnit(scene.box(id, gen - 1), g.ids.length === 2 ? (i === 0 ? 'left' : 'right') : 'right', g.ids.length === 2 ? g.ids[1 - i] : undefined),
    );
    const union = ms.length === 2 ? scene.union(g.unionId, gen - 1) : undefined;
    if (g.unionId !== undefined) ctx.drawn.add(g.unionId);
    unit.groups.push({ members: ms, union, kinds: g.kinds, kept: [] });
    members.push(...ms);
  }
  if (withRelatives && members.length > 0) {
    const ids = members.map((m) => m.box.personId);
    for (const s of sibshipOf(fam, X, ids, inScope)) {
      if (s.id === X) continue;
      unit.sibs.push({ box: scene.box(s.id, gen), parentKinds: s.parentKinds, external: false, isKept: () => !o.hidden(s.id) });
    }
  }
  return members;
}

/** Decides which drawn parent each sibling hangs from, and marks those parents as needed. */
export function anchorSiblings(tree: UpTree): void {
  for (const unit of tree.order) {
    for (const s of unit.sibs) {
      s.anchor = findAnchor(unit, s.parentKinds);
      if (!s.anchor || !s.isKept()) continue;
      const a = s.anchor;
      if (a.kind === 'group') for (const m of a.group.members) m.marked = true;
      else if (a.kind === 'extra') {
        a.owner.marked = true;
        a.extra.marked = true;
      } else a.member.marked = true;
    }
  }
}

function findAnchor(unit: AUnit, pk: Map<Id, ParentLinkKind>): Anchor | undefined {
  for (const group of unit.groups) {
    if (group.members.length === 2 && group.members.every((m) => pk.has(m.box.personId))) return { kind: 'group', group };
  }
  for (const g of unit.groups) {
    for (const m of g.members) {
      if (!pk.has(m.box.personId)) continue;
      const extra = m.extras.find((e) => pk.has(e.box.personId));
      if (extra) return { kind: 'extra', owner: m, extra };
    }
  }
  for (const g of unit.groups) for (const m of g.members) if (pk.has(m.box.personId)) return { kind: 'parent', member: m };
  return undefined;
}

/** Bottom-up (ancestors first) privacy pruning. */
export function pruneUp(tree: UpTree): void {
  for (let i = tree.order.length - 1; i >= 0; i--) {
    const unit = tree.order[i] as AUnit;
    const visible = !unit.box.hidden;
    if (unit.dup) {
      unit.kept = unit.anchor || visible || unit.marked;
      continue;
    }
    let anyParent = false;
    for (const g of unit.groups) {
      g.kept = g.members.filter((m) => m.kept);
      if (g.kept.length > 0) anyParent = true;
    }
    for (const e of unit.extras) e.kept = !e.box.hidden || e.marked;
    unit.kept = unit.anchor || visible || unit.marked || anyParent || unit.extras.some((e) => e.marked);
  }
}

export function measureUp(tree: UpTree, o: Resolved): void {
  for (let i = tree.order.length - 1; i >= 0; i--) {
    const unit = tree.order[i] as AUnit;
    if (!unit.kept) continue;
    const extras = unit.extras.filter((e) => e.kept).map((e) => e.box);
    const sibs = unit.sibs.filter((s) => !s.external && s.isKept()).map((s) => s.box);
    const isSib = new Set(sibs);
    unit.items = unit.side === 'left' ? [...sibs, ...[...extras].reverse(), unit.box] : [unit.box, ...extras, ...sibs];
    unit.itemX = [];
    let x = 0;
    unit.items.forEach((b, k) => {
      if (k > 0) {
        const prev = unit.items[k - 1] as SBox;
        x += o.nw + (isSib.has(prev) || isSib.has(b) ? o.hGap : o.pg);
      }
      unit.itemX.push(x);
    });
    const headWidth = x + o.nw;
    const selfInBlock = unit.itemX[unit.items.indexOf(unit.box)] ?? 0;

    unit.keptGroups = unit.groups.filter((g) => g.kept.length > 0);
    unit.memberLefts = [];
    const anchors: number[] = [];
    let gx = 0;
    unit.keptGroups.forEach((g, gi) => {
      if (gi > 0) gx += o.hGap;
      const lefts: number[] = [];
      g.kept.forEach((m, mi) => {
        if (mi > 0) gx += o.pg;
        lefts.push(gx);
        gx += m.width;
      });
      unit.memberLefts.push(lefts);
      const b0 = (lefts[0] ?? 0) + (g.kept[0] as AUnit).selfOffset;
      if (g.kept.length === 2) {
        const b1 = (lefts[1] ?? 0) + (g.kept[1] as AUnit).selfOffset;
        anchors.push((b0 + o.nw + b1) / 2);
      } else anchors.push(b0 + o.nw / 2);
    });
    const groupsWidth = gx;
    const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
    if (anchors.length === 0) {
      unit.width = headWidth;
      unit.blockLeft = 0;
      unit.groupsShift = 0;
    } else {
      const anchor = ((anchors[0] as number) + (anchors[anchors.length - 1] as number)) / 2;
      if (groupsWidth >= headWidth) {
        unit.width = groupsWidth;
        unit.groupsShift = 0;
        unit.blockLeft = clamp(anchor - selfInBlock - o.nw / 2, 0, groupsWidth - headWidth);
      } else {
        unit.width = headWidth;
        unit.blockLeft = 0;
        unit.groupsShift = clamp(selfInBlock + o.nw / 2 - anchor, 0, headWidth - groupsWidth);
      }
    }
    unit.selfOffset = unit.blockLeft + selfInBlock;
  }
}

/** Places the tree with its root strip starting at x0; the root box itself only when `writeRoot`. */
export function placeUp(tree: UpTree, x0: number, writeRoot: boolean): void {
  const stack: Array<[AUnit, number]> = [[tree.root, x0]];
  while (stack.length) {
    const [unit, left] = stack.pop() as [AUnit, number];
    unit.items.forEach((b, k) => {
      if (b === tree.root.box && !writeRoot) return;
      b.x = left + unit.blockLeft + (unit.itemX[k] ?? 0);
    });
    unit.keptGroups.forEach((g, gi) => {
      g.kept.forEach((m, mi) => stack.push([m, left + unit.groupsShift + (unit.memberLefts[gi]?.[mi] ?? 0)]));
    });
  }
}

/** Root box x the tree would give when placed at x0 = 0. */
export function rootLocalX(tree: UpTree): number {
  return tree.root.selfOffset;
}

/** Horizontal extent per generation of the tree's boxes, root box excluded. */
export function upExtents(tree: UpTree, o: Resolved): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  for (const unit of tree.order) {
    if (!unit.kept) continue;
    for (const b of unit.items) {
      if (b === tree.root.box) continue;
      const e = out.get(b.gen);
      if (!e) out.set(b.gen, [b.x, b.x + o.nw]);
      else {
        e[0] = Math.min(e[0], b.x);
        e[1] = Math.max(e[1], b.x + o.nw);
      }
    }
  }
  return out;
}

/**
 * Emits the placed tree. Edges into one unit's row get one bus level per
 * distinct source (couple, extra union or single parent); the root unit's
 * levels start at `rootLevelBase`. Returns the number of levels the root used.
 */
export function emitUp(tree: UpTree, scene: Scene, o: Resolved, rootLevelBase = 0): number {
  let rootLevels = 0;
  const stack: AUnit[] = [tree.root];
  while (stack.length) {
    const unit = stack.pop() as AUnit;
    const base = unit === tree.root ? rootLevelBase : 0;
    const levels = new Map<object, number>();
    const levelOf = (source: object): number => {
      let v = levels.get(source);
      if (v === undefined) levels.set(source, (v = base + levels.size));
      return v;
    };
    for (const b of unit.items) scene.emit(b);
    const extras = unit.extras.filter((e) => e.kept);
    extras.forEach((e, k) => {
      const idx = unit.items.indexOf(e.box);
      const nb = unit.items[unit.side === 'left' ? idx + 1 : idx - 1] as SBox;
      const [l, r] = nb.x < e.box.x ? [nb, e.box] : [e.box, nb];
      e.union.cx = (l.x + o.nw + r.x) / 2;
      e.union.cy = scene.unionY(unit.gen, k, extras.length);
      e.union.anonymous = unit.box.hidden || e.box.hidden;
      scene.emit(e.union);
      scene.edge({ kind: 'partner', from: unit.box, to: e.union });
      scene.edge({ kind: 'partner', from: e.box, to: e.union });
    });
    for (const g of unit.keptGroups) {
      if (g.kept.length === 2 && g.union) {
        const [a, b] = g.kept as [AUnit, AUnit];
        g.union.cx = (a.box.x + o.nw + b.box.x) / 2;
        g.union.cy = scene.unionY(unit.gen - 1, 0, 1);
        g.union.anonymous = a.box.hidden || b.box.hidden;
        scene.emit(g.union);
        scene.edge({ kind: 'partner', from: a.box, to: g.union });
        scene.edge({ kind: 'partner', from: b.box, to: g.union });
        const kinds = g.kept.map((m) => g.kinds.get(m.box.personId));
        scene.edge({ kind: 'union-child', from: g.union, to: unit.box, linkKind: combineKinds(kinds), level: levelOf(g) });
      } else {
        for (const m of g.kept) {
          scene.edge({ kind: 'parent-child', from: m.box, to: unit.box, linkKind: g.kinds.get(m.box.personId) ?? 'unknown', level: levelOf(m) });
        }
      }
    }
    for (const s of unit.sibs) {
      if (!s.isKept() || !s.anchor) continue;
      const a = s.anchor;
      const pk = s.parentKinds;
      if (a.kind === 'group' && a.group.union && a.group.kept.length === 2) {
        const kinds = a.group.kept.map((m) => pk.get(m.box.personId));
        scene.edge({ kind: 'union-child', from: a.group.union, to: s.box, linkKind: combineKinds(kinds), level: levelOf(a.group) });
      } else if (a.kind === 'extra' && a.owner.kept && a.extra.kept) {
        const linkKind = combineKinds([pk.get(a.owner.box.personId), pk.get(a.extra.box.personId)]);
        scene.edge({ kind: 'union-child', from: a.extra.union, to: s.box, linkKind, level: levelOf(a.extra) });
      } else {
        const m = a.kind === 'parent' ? a.member : a.kind === 'extra' ? a.owner : a.group.kept[0];
        if (m && m.kept) scene.edge({ kind: 'parent-child', from: m.box, to: s.box, linkKind: pk.get(m.box.personId) ?? 'unknown', level: levelOf(m) });
      }
    }
    if (unit === tree.root) rootLevels = levels.size;
    const members = unit.keptGroups.flatMap((g) => g.kept);
    for (let i = members.length - 1; i >= 0; i--) stack.push(members[i] as AUnit);
  }
  return rootLevels;
}
