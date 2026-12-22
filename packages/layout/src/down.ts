/**
 * Descendant family units, laid out as a tidy tree of vertical strips.
 *
 * A unit is one line person, their partner boxes beside them and one union
 * node per partner, with child units hanging below. Each unit's subtree owns
 * a strip as wide as max(head row, children row); child strips sit side by
 * side, and the head is centred over its children's span. Strips never
 * overlap, so boxes never overlap. Each person is expanded at most once and
 * each union is drawn at most once, so cyclic-looking data terminates.
 *
 * A partner the line person married more than once gets one box and one
 * couple node standing for all those unions (the node carries the first
 * union's id), so a remarriage is never drawn as a second, duplicate partner.
 *
 * In neighbourhood mode (`partnerFamilies`) each partner also brings their
 * own other families: their other partners stand beside them on the side away
 * from the line person, and their children from those unions (or with no
 * co-parent drawn here) hang below, so step-children and a partner's former
 * partners are drawn. This goes one level deep: the other partners' own
 * further families are not added.
 *
 * With `repeat` (LayoutOptions.repeatFamilies, forests) "once" holds within one
 * unit only: a marriage inside the family is drawn under both partners' own
 * parents, with its children and everyone below them, and people reached again
 * are expanded again, up to MAX_REPEATS. What earlier trees of the forest drew is
 * still not drawn again. A person is never expanded below themself, so broken,
 * cyclic data still terminates.
 */
import type { Id, ParentLink, ParentLinkKind } from '@ft/core';
import { combineKinds, implicitPairable, type Family } from './family';
import type { Resolved } from './options';
import type { SBox, SUnion, Scene } from './scene';

/** Most people expanded a second time (or more) in one forest, see LayoutOptions.repeatFamilies. */
export const MAX_REPEATS = 1000;

/** What the current tree has drawn, when families are repeated within a tree. */
export interface Repeats {
  expanded: Set<Id>;
  drawn: Set<string>;
  placed: Set<string>;
  /** How many more people may be expanded again. */
  left: number;
}

export interface DownCtx {
  fam: Family;
  o: Resolved;
  scene: Scene;
  inScope: (id: Id) => boolean;
  /** Persons already expanded downwards. */
  expanded: Set<Id>;
  /** Union ids and implicit couple keys already drawn by a down unit. */
  drawn: Set<string>;
  /**
   * `<couple key>\0<child id>` for every child hung from a couple node. A union
   * drawn by another unit only means a child was drawn there if it was placed
   * under it: that unit may have hung the child from another couple, or stopped
   * (collapsed, maxDown) before placing any children.
   */
  placed: Set<string>;
  /** Also draw each partner's other partners and children (neighbourhood layouts only). */
  partnerFamilies?: boolean;
  /** Repeat families within this tree; `expanded`, `drawn` and `placed` then hold the earlier trees only. */
  repeat?: Repeats;
}

interface DChild {
  unit: DUnit;
  linkKind: ParentLinkKind;
  rank: number | undefined;
}

interface DPartner {
  /** The box this partner is joined to: the unit's line person, or (partner families) another partner. */
  owner: SBox;
  box: SBox;
  union: SUnion;
  /** First union id, or a key for a couple who share children without a union record. */
  key: string;
  /** Unions this couple node stands for (several when the two remarried); empty for an implicit couple. */
  unionIds: Id[];
  children: DChild[];
  kept: boolean;
  keptChildren: DChild[];
  /** Partner families: this partner's other partners, outwards from the line person. */
  outer: DPartner[];
  /** Partner families: this partner's children with no co-parent drawn in the unit. */
  single: DChild[];
}

interface DGroup {
  partner: DPartner | undefined;
  /** Box the children of a single-parent group hang from. */
  parent: SBox;
  children: DChild[];
}

export interface DUnit {
  box: SBox;
  /** The unit this one hangs below. */
  above: DUnit | undefined;
  gen: number;
  /** Always kept (the root's unit). */
  anchor: boolean;
  /** Reached again after being expanded elsewhere: a plain box. */
  dup: boolean;
  partners: DPartner[];
  single: DChild[];
  kept: boolean;
  // measured
  head: SBox[];
  lineIndex: number;
  groups: DGroup[];
  width: number;
  headLeft: number;
  childLeft: number;
}

export interface DownTree {
  /** Units in creation (pre-)order: parents before children. */
  order: DUnit[];
}

export function newDUnit(box: SBox, anchor = false, above?: DUnit): DUnit {
  box.own = true;
  return {
    box,
    above,
    gen: box.gen,
    anchor,
    dup: false,
    partners: [],
    single: [],
    kept: false,
    head: [box],
    lineIndex: 0,
    groups: [],
    width: 0,
    headLeft: 0,
    childLeft: 0,
  };
}

/** Keys in DownCtx.drawn: namespaced so a union id can never equal a couple key. */
const unionKey = (unionId: Id): string => `u\u0000${unionId}`;
const pairKey = (a: Id, b: Id): string => (a < b ? `c\u0000${a}\u0000${b}` : `c\u0000${b}\u0000${a}`);

/** Expands the given units (and everything below them) depth-first, left to right. */
export function buildDown(ctx: DownCtx, roots: DUnit[]): DownTree {
  const order: DUnit[] = [];
  const stack = [...roots].reverse();
  while (stack.length) {
    const unit = stack.pop() as DUnit;
    order.push(unit);
    const kids = expand(ctx, unit);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i] as DUnit);
  }
  return { order };
}

/** A child waiting for its box: boxes are created only after every head box, so creation order stays head row first. */
interface Pending {
  into: DChild[];
  childId: Id;
  kind: ParentLinkKind;
  rank: number | undefined;
}

/** Is this unit's person also somewhere above it (only possible in cyclic data)? */
function isBelowSelf(unit: DUnit): boolean {
  for (let u = unit.above; u; u = u.above) if (u.box.personId === unit.box.personId) return true;
  return false;
}

function expand(ctx: DownCtx, unit: DUnit): DUnit[] {
  const { fam, o, scene, inScope } = ctx;
  const P = unit.box.personId;
  const rep = ctx.repeat;
  const again = rep?.expanded.has(P) === true;
  if (ctx.expanded.has(P) || (rep && again && (rep.left <= 0 || isBelowSelf(unit)))) {
    unit.dup = true;
    return [];
  }
  if (rep && again) rep.left--;
  (rep ?? ctx).expanded.add(P);
  // Repeating: what another unit of this tree drew does not count, only what this unit has.
  const drawnHere = new Set<string>();
  const placedHere = new Set<string>();
  const isDrawn = (key: string): boolean => ctx.drawn.has(key) || drawnHere.has(key);
  const setDrawn = (key: string): void => {
    drawnHere.add(key);
    (rep ?? ctx).drawn.add(key);
  };
  const setPlaced = (key: string, c: Id): void => {
    placedHere.add(`${key}\u0000${c}`);
    (rep ?? ctx).placed.add(`${key}\u0000${c}`);
  };
  const gen = unit.gen;

  const newPartner = (owner: SBox, Q: Id, key: string, unionId: Id | undefined): DPartner => {
    setDrawn(key);
    return {
      owner,
      box: scene.box(Q, gen),
      union: scene.union(unionId, gen),
      key,
      unionIds: unionId === undefined ? [] : [unionId],
      children: [],
      kept: false,
      keptChildren: [],
      outer: [],
      single: [],
    };
  };
  /**
   * Adds X's not-yet-drawn unions with in-scope partners (other than `exclude`)
   * to `list`, one entry per partner person. Returns the unions skipped because
   * another unit already drew them.
   */
  const addUnions = (owner: SBox, X: Id, list: DPartner[], exclude: Id | undefined): Set<Id> => {
    const skipped = new Set<Id>();
    for (const u of fam.unions(X)) {
      const Q = fam.partnerIn(u, X);
      if (Q === exclude || !inScope(Q)) continue;
      const key = unionKey(u.id);
      if (isDrawn(key)) {
        skipped.add(u.id);
        continue;
      }
      const same = list.find((p) => p.unionIds.length > 0 && p.box.personId === Q);
      if (same) {
        same.unionIds.push(u.id);
        setDrawn(key);
      } else list.push(newPartner(owner, Q, key, u.id));
    }
    return skipped;
  };
  const placedUnder = (keys: readonly string[], c: Id): boolean => keys.some((k) => ctx.placed.has(`${k}\u0000${c}`) || placedHere.has(`${k}\u0000${c}`));
  const coupleKeys = (p: DPartner): string[] => (p.unionIds.length > 0 ? p.unionIds.map(unionKey) : [p.key]);
  /**
   * The couple of X's (an entry of `list`) that child c, reached by link `l`,
   * hangs from; undefined to hang from X alone; 'skip' when another unit
   * already hung c from the couple it belongs to. With `implicitOwner`, a
   * co-parent X has no union with becomes an implicit couple when the two may
   * form one (see implicitPairable).
   */
  const coupleOf = (X: Id, l: ParentLink, list: DPartner[], skipped: ReadonlySet<Id>, implicitOwner?: SBox): DPartner | undefined | 'skip' => {
    const c = l.childId;
    if (l.unionId !== undefined) {
      const uid = l.unionId;
      const t = list.find((p) => p.unionIds.includes(uid));
      if (t) return t;
      if (skipped.has(uid)) return placedUnder([unionKey(uid)], c) ? 'skip' : undefined;
    }
    const others = fam.parentLinks(c).filter((x) => x.parentId !== X && inScope(x.parentId));
    for (const ol of others) {
      const t = list.find((p) => p.unionIds.length > 0 && p.box.personId === ol.parentId);
      if (t) return t;
      const elsewhere = skipped.size > 0 ? fam.unions(X).filter((u) => skipped.has(u.id) && fam.partnerIn(u, X) === ol.parentId) : [];
      if (elsewhere.length > 0) return placedUnder(elsewhere.map((u) => unionKey(u.id)), c) ? 'skip' : undefined;
    }
    if (!implicitOwner) return undefined;
    const co = others.find((ol) => implicitPairable(l.kind, ol.kind));
    if (!co) return undefined;
    const key = pairKey(X, co.parentId);
    const existing = list.find((p) => p.key === key);
    if (existing) return existing;
    if (isDrawn(key)) return placedUnder([key], c) ? 'skip' : undefined;
    const t = newPartner(implicitOwner, co.parentId, key, undefined);
    list.push(t);
    return t;
  };

  const partners: DPartner[] = [];
  const skippedP = addUnions(unit.box, P, partners, undefined);

  if (o.collapsed.has(P) || gen >= o.maxDown) {
    // Expansion stops here; partners (and, in a neighbourhood, their other partners) are still shown.
    if (ctx.partnerFamilies) for (const p of partners) addUnions(p.box, p.box.personId, p.outer, P);
    const visibleKid = (X: Id): boolean => fam.childLinks(X).some((l) => !o.hidden(l.childId));
    unit.box.collapsedBranch = visibleKid(P) || (ctx.partnerFamilies === true && partners.some((p) => visibleKid(p.box.personId)));
    unit.partners = partners;
    return [];
  }

  const seen = new Set<Id>();
  const pending: Pending[] = [];
  const assign = (l: ParentLink, into: DChild[], target: DPartner | undefined): void => {
    const c = l.childId;
    const partnerLink = target ? fam.linkTo(c, target.box.personId) : undefined;
    if (target) for (const k of coupleKeys(target)) setPlaced(k, c);
    pending.push({ into, childId: c, kind: combineKinds([l.kind, partnerLink?.kind]), rank: l.siblingRank ?? partnerLink?.siblingRank });
  };
  /** X's children not yet placed in this unit: each hangs from one of X's couples in `list`, else from X (`single`). */
  const placeChildren = (X: Id, xBox: SBox, list: DPartner[], skipped: ReadonlySet<Id>, single: DChild[]): void => {
    for (const l of fam.childLinks(X)) {
      const c = l.childId;
      if (seen.has(c)) continue;
      if (!inScope(c)) {
        if (!o.hidden(c)) xBox.collapsedBranch = true;
        continue;
      }
      seen.add(c);
      const target = coupleOf(X, l, list, skipped, xBox);
      if (target === 'skip') continue;
      assign(l, target ? target.children : single, target);
    }
  };
  /** Children a partner brought into one of the couple's unions (linked to that partner with the union id only). */
  const broughtIn = (p: DPartner): void => {
    if (p.unionIds.length === 0) return;
    for (const l of fam.childLinks(p.box.personId)) {
      if (l.unionId === undefined || !p.unionIds.includes(l.unionId) || seen.has(l.childId) || !inScope(l.childId)) continue;
      seen.add(l.childId);
      for (const k of coupleKeys(p)) setPlaced(k, l.childId);
      pending.push({ into: p.children, childId: l.childId, kind: l.kind, rank: l.siblingRank });
    }
  };

  placeChildren(P, unit.box, partners, skippedP, unit.single);
  for (const p of partners) broughtIn(p);
  if (ctx.partnerFamilies) {
    // Only the partners P has so far: a partner's own implicit co-parents join p.outer, never `partners`.
    for (const p of [...partners]) {
      const Q = p.box.personId;
      const skippedQ = addUnions(p.box, Q, p.outer, P);
      // A child tagged with one of P and Q's unions drawn elsewhere belongs to that couple, not to Q alone.
      for (const u of fam.unions(P)) if (skippedP.has(u.id) && fam.partnerIn(u, P) === Q) skippedQ.add(u.id);
      placeChildren(Q, p.box, p.outer, skippedQ, p.single);
      for (const r of p.outer) broughtIn(r);
    }
  }

  for (const it of pending) it.into.push({ unit: newDUnit(scene.box(it.childId, gen + 1), false, unit), linkKind: it.kind, rank: it.rank });
  const lists: DChild[][] = [...partners.map((p) => p.children), unit.single, ...partners.flatMap((p) => [p.single, ...p.outer.map((r) => r.children)])];
  for (const list of lists) list.splice(0, list.length, ...fam.sortChildren(list, (c) => ({ id: c.unit.box.personId, rank: c.rank })));
  unit.partners = partners;
  // The line person's own children first, so they own their subtrees when the data joins branches.
  return lists.flat().map((c) => c.unit);
}

/** Bottom-up privacy pruning: hidden persons stay only as connectors to visible ones. */
export function pruneDown(tree: DownTree): void {
  const keep = (cs: DChild[]): DChild[] => cs.filter((c) => c.unit.kept);
  for (let i = tree.order.length - 1; i >= 0; i--) {
    const unit = tree.order[i] as DUnit;
    let anyChild = false;
    for (const p of unit.partners) {
      p.keptChildren = keep(p.children);
      p.single = keep(p.single);
      for (const r of p.outer) r.keptChildren = keep(r.children);
      const kids = p.keptChildren.length > 0 || p.single.length > 0 || p.outer.some((r) => r.keptChildren.length > 0);
      p.kept = kids || !p.box.hidden;
      // A visible other partner of p is shown only when p is drawn anyway.
      for (const r of p.outer) r.kept = r.keptChildren.length > 0 || (!r.box.hidden && p.kept);
      if (kids) anyChild = true;
    }
    unit.single = keep(unit.single);
    if (unit.single.length > 0) anyChild = true;
    unit.kept = unit.anchor || !unit.box.hidden || anyChild;
  }
}

/** Bottom-up widths and relative offsets (kept units only). */
export function measureDown(tree: DownTree, o: Resolved): void {
  for (let i = tree.order.length - 1; i >= 0; i--) {
    const unit = tree.order[i] as DUnit;
    if (!unit.kept) continue;
    const kp = unit.partners.filter((p) => p.kept);
    const groupOf = (p: DPartner): DGroup => ({ partner: p, parent: p.owner, children: p.keptChildren });
    const outer = (p: DPartner): DPartner[] => p.outer.filter((r) => r.kept);
    // A partner's side of the row, read outwards from the line person: the partner, then their other partners.
    const sideBoxes = (p: DPartner): SBox[] => [p.box, ...outer(p).map((r) => r.box)];
    const sideGroups = (p: DPartner): DGroup[] => [groupOf(p), { partner: undefined, parent: p.box, children: p.single }, ...outer(p).map(groupOf)];
    const single: DGroup = { partner: undefined, parent: unit.box, children: unit.single };
    // Two partners: the person in the middle. Otherwise all partners to the right, in union order.
    if (kp.length === 2) {
      const [a, b] = kp as [DPartner, DPartner];
      const left = sideBoxes(a).reverse();
      unit.head = [...left, unit.box, ...sideBoxes(b)];
      unit.lineIndex = left.length;
      unit.groups = [...sideGroups(a).reverse(), single, ...sideGroups(b)];
    } else {
      unit.head = [unit.box, ...kp.flatMap(sideBoxes)];
      unit.lineIndex = 0;
      unit.groups = [single, ...kp.flatMap(sideGroups)];
    }
    const headWidth = unit.head.length * o.nw + (unit.head.length - 1) * o.pg;
    let childWidth = 0;
    let n = 0;
    for (const g of unit.groups) {
      for (const c of g.children) {
        childWidth += c.unit.width + (n > 0 ? o.hGap : 0);
        n++;
      }
    }
    unit.width = Math.max(headWidth, childWidth);
    unit.headLeft = (unit.width - headWidth) / 2;
    unit.childLeft = (unit.width - childWidth) / 2;
  }
}

/** Places each kept unit's subtree in the strip starting at x0 (top-down). */
export function placeDown(root: DUnit, x0: number, o: Resolved): void {
  const stack: Array<[DUnit, number]> = [[root, x0]];
  while (stack.length) {
    const [unit, left] = stack.pop() as [DUnit, number];
    unit.head.forEach((b, i) => {
      b.x = left + unit.headLeft + i * (o.nw + o.pg);
    });
    let cx = left + unit.childLeft;
    for (const g of unit.groups) {
      for (const c of g.children) {
        stack.push([c.unit, cx]);
        cx += c.unit.width + o.hGap;
      }
    }
  }
}

/** Emits boxes, union nodes and edges of a placed subtree (pre-order). */
export function emitDown(root: DUnit, scene: Scene, o: Resolved): void {
  const stack: DUnit[] = [root];
  while (stack.length) {
    const unit = stack.pop() as DUnit;
    for (const b of unit.head) scene.emit(b);
    const li = unit.lineIndex;
    const leftCount = li;
    const rightCount = unit.head.length - 1 - li;
    let nextLevel = 0;
    for (const g of unit.groups) {
      const p = g.partner;
      const level = g.children.length > 0 ? nextLevel++ : 0;
      if (!p) {
        for (const c of g.children) scene.edge({ kind: 'parent-child', from: g.parent, to: c.unit.box, linkKind: c.linkKind, level });
        continue;
      }
      // The union node sits in the gap next to the partner, on the side of the box it joins.
      // Every partner box has exactly one union node, so each gap holds at most one; the
      // node's stagger slot is that gap's distance from the line person.
      const i = unit.head.indexOf(p.owner);
      const j = unit.head.indexOf(p.box);
      const gap = j > i ? j - 1 : j;
      p.union.cx = (unit.head[0] as SBox).x + (gap + 1) * (o.nw + o.pg) - o.pg / 2;
      p.union.cy = gap >= li ? scene.unionY(unit.gen, gap - li, rightCount) : scene.unionY(unit.gen, li - 1 - gap, leftCount);
      p.union.anonymous = p.owner.hidden || p.box.hidden;
      scene.emit(p.union);
      scene.edge({ kind: 'partner', from: p.owner, to: p.union });
      scene.edge({ kind: 'partner', from: p.box, to: p.union });
      for (const c of g.children) scene.edge({ kind: 'union-child', from: p.union, to: c.unit.box, linkKind: c.linkKind, level });
    }
    const kids = unit.groups.flatMap((g) => g.children);
    for (let i = kids.length - 1; i >= 0; i--) stack.push((kids[i] as DChild).unit);
  }
}

/** Sequentially laid-out units on one row (the root's row of a neighbourhood). */
export function placeForest(units: DUnit[], o: Resolved): void {
  let x = 0;
  for (const u of units) {
    placeDown(u, x, o);
    x += u.width + o.hGap;
  }
}
