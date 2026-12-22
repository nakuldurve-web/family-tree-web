/** The four layouts, composed from descendant units (down.ts) and ancestor units (up.ts). */
import type { Id, TreeState } from '@ft/core';
import { buildDown, emitDown, MAX_REPEATS, measureDown, newDUnit, placeDown, placeForest, pruneDown, type DownCtx, type DUnit } from './down';
import { Family } from './family';
import { resolveOptions, type Resolved } from './options';
import { Scene, type SBox } from './scene';
import type { LayoutOptions, LayoutResult } from './types';
import {
  anchorSiblings,
  buildUp,
  emitUp,
  measureUp,
  newAUnit,
  placeUp,
  pruneUp,
  rootLocalX,
  sibshipOf,
  upExtents,
  type UpCtx,
  type UpTree,
} from './up';

interface Setup {
  o: Resolved;
  fam: Family;
  scene: Scene;
  rootBox: SBox;
}

function setup(state: TreeState, rootId: Id, opts: LayoutOptions | undefined): Setup {
  const o = resolveOptions(opts);
  const fam = new Family(state, o.includeNonBirth);
  if (typeof rootId !== 'string' || !fam.isPerson(rootId)) throw new Error(`@ft/layout: root person "${String(rootId)}" not found`);
  const scene = new Scene(o);
  return { o, fam, scene, rootBox: scene.box(rootId, 0) };
}

const everyone = (): boolean => true;

function downCtx(s: Setup, inScope: (id: Id) => boolean, partnerFamilies = false): DownCtx {
  return { fam: s.fam, o: s.o, scene: s.scene, inScope, expanded: new Set(), drawn: new Set(), placed: new Set(), partnerFamilies };
}

function upCtx(s: Setup, inScope: (id: Id) => boolean, relatives: boolean, expanded = new Set<Id>(), drawn = new Set<string>()): UpCtx {
  return { fam: s.fam, o: s.o, scene: s.scene, inScope, expanded, drawn, relatives };
}

function downPart(s: Setup, inScope: (id: Id) => boolean): DUnit {
  const unit = newDUnit(s.rootBox, true);
  const tree = buildDown(downCtx(s, inScope), [unit]);
  pruneDown(tree);
  measureDown(tree, s.o);
  return unit;
}

function upPart(s: Setup, ctx: UpCtx): UpTree {
  const tree = buildUp(ctx, newAUnit(s.rootBox, 'center', undefined, true));
  anchorSiblings(tree);
  pruneUp(tree);
  measureUp(tree, s.o);
  return tree;
}

/** Root and their descendants: couples side by side, children under their union. */
export function layoutDescendants(state: TreeState, rootId: Id, opts?: LayoutOptions): LayoutResult {
  const s = setup(state, rootId, opts);
  const unit = downPart(s, everyone);
  placeDown(unit, 0, s.o);
  emitDown(unit, s.scene, s.o);
  return s.scene.finalize(s.rootBox);
}

/** Root and their ancestors (pedigree), both parents per person. */
export function layoutAncestors(state: TreeState, rootId: Id, opts?: LayoutOptions): LayoutResult {
  const s = setup(state, rootId, opts);
  const tree = upPart(s, upCtx(s, everyone, false));
  placeUp(tree, 0, true);
  emitUp(tree, s.scene, s.o);
  return s.scene.finalize(s.rootBox);
}

/** Ancestors above and descendants below the root, sharing the root box. */
export function layoutHourglass(state: TreeState, rootId: Id, opts?: LayoutOptions): LayoutResult {
  const s = setup(state, rootId, opts);
  const tree = upPart(s, upCtx(s, everyone, false));
  const unit = downPart(s, everyone);
  placeDown(unit, 0, s.o);
  placeUp(tree, s.rootBox.x - rootLocalX(tree), false);
  emitUp(tree, s.scene, s.o);
  emitDown(unit, s.scene, s.o);
  return s.scene.finalize(s.rootBox);
}

/**
 * Persons within `steps` relationship steps of the root, where a step is
 * parent, child or spouse (union partner); siblings are two steps (via a parent).
 */
export function withinSteps(fam: Family, rootId: Id, steps: number): Map<Id, number> {
  const max = typeof steps === 'number' && !Number.isNaN(steps) ? Math.max(0, Math.floor(steps)) : 0;
  const dist = new Map<Id, number>([[rootId, 0]]);
  let frontier = [rootId];
  for (let d = 1; d <= max && frontier.length > 0; d++) {
    const next: Id[] = [];
    const visit = (y: Id): void => {
      if (dist.has(y)) return;
      dist.set(y, d);
      next.push(y);
    };
    for (const x of frontier) {
      for (const l of fam.parentLinks(x)) visit(l.parentId);
      for (const l of fam.childLinks(x)) visit(l.childId);
      for (const u of fam.unions(x)) visit(fam.partnerIn(u, x));
    }
    frontier = next;
  }
  return dist;
}

/**
 * Everyone within `steps` relationship steps, as an hourglass whose root row
 * also holds the root's siblings (each with their own descendants), whose
 * ancestor rows hold each ancestor's other partners and siblings, and with the
 * ancestries of the root row's partners (in-laws) placed beside the root's own.
 * Every partner in a descendant family also brings their other partners and
 * their children by them (step-children), see down.ts.
 *
 * With `steps` ≤ 2 and no maxUp/maxDown/collapse/hidden limits this draws
 * everyone in range, except a co-parent of a drawn child who has no union with
 * anyone drawn and may not form an implicit couple (e.g. a step-parent with no
 * recorded union). From 3 steps on these are also not drawn, because they have
 * no place in this structure: partners and descendants of ancestors' siblings
 * (cousins), siblings of partners, the ancestries of partners below the root
 * row, the other partners' further families, and step-parents' other children.
 * Hidden people are kept only as anonymous connectors, as in the other views.
 */
export function layoutNeighborhood(state: TreeState, rootId: Id, steps: number, opts?: LayoutOptions): LayoutResult {
  const s = setup(state, rootId, opts);
  const { o, fam, scene, rootBox } = s;
  const dist = withinSteps(fam, rootId, steps);
  const inScope = (id: Id): boolean => dist.has(id);
  const upExpanded = new Set<Id>();
  const upDrawn = new Set<string>();

  const upTree = buildUp(upCtx(s, inScope, true, upExpanded, upDrawn), newAUnit(rootBox, 'center', undefined, true));
  const rootA = upTree.root;
  const parentIds = rootA.groups.flatMap((g) => g.members.map((m) => m.box.personId));
  const sibship = parentIds.length > 0 ? sibshipOf(fam, rootId, parentIds, inScope) : [];
  const rootUnit = newDUnit(rootBox, true);
  const rowUnits: DUnit[] = sibship.length > 0 ? sibship.map((x) => (x.id === rootId ? rootUnit : newDUnit(scene.box(x.id, 0)))) : [rootUnit];
  // The root expands first so it owns its descendants when the data joins branches.
  const down = buildDown(downCtx(s, inScope, true), [rootUnit, ...rowUnits.filter((u) => u !== rootUnit)]);
  pruneDown(down);
  sibship.forEach((x, i) => {
    const unit = rowUnits[i] as DUnit;
    if (unit === rootUnit) return;
    rootA.sibs.push({ box: unit.box, parentKinds: x.parentKinds, external: true, isKept: () => unit.kept });
  });
  anchorSiblings(upTree);
  pruneUp(upTree);
  measureUp(upTree, o);
  measureDown(down, o);

  const row = rowUnits.filter((u) => u.kept);
  placeForest(row, o);
  placeUp(upTree, rootBox.x - rootLocalX(upTree), false);

  // In-laws: the ancestries of partners standing in the root row.
  const placed = upExtents(upTree, o);
  const inLaws: UpTree[] = [];
  for (const unit of row) {
    for (const b of unit.head) {
      if (b === unit.box) continue;
      const t = buildUp(upCtx(s, inScope, false, upExpanded, upDrawn), newAUnit(b, 'center'));
      anchorSiblings(t);
      pruneUp(t);
      measureUp(t, o);
      if (t.root.kept && t.root.keptGroups.length > 0) inLaws.push(t);
    }
  }
  const rightSide = inLaws.filter((t) => t.root.box.x >= rootBox.x).sort((a, b) => a.root.box.x - b.root.box.x);
  const leftSide = inLaws.filter((t) => t.root.box.x < rootBox.x).sort((a, b) => b.root.box.x - a.root.box.x);
  const fit = (t: UpTree, toRight: boolean): void => {
    let shift = t.root.box.x - rootLocalX(t);
    placeUp(t, 0, false);
    const ext = upExtents(t, o);
    for (const [g, [lo, hi]] of ext) {
      const p = placed.get(g);
      if (!p) continue;
      shift = toRight ? Math.max(shift, p[1] + o.hGap - lo) : Math.min(shift, p[0] - o.hGap - hi);
    }
    placeUp(t, shift, false);
    for (const [g, [lo, hi]] of ext) {
      const p = placed.get(g);
      if (!p) placed.set(g, [lo + shift, hi + shift]);
      else {
        p[0] = Math.min(p[0], lo + shift);
        p[1] = Math.max(p[1], hi + shift);
      }
    }
  };
  for (const t of rightSide) fit(t, true);
  for (const t of leftSide) fit(t, false);

  // In-law edges into the root row get bus levels above the root's own, so their lines stay apart.
  let level = emitUp(upTree, scene, o);
  for (const unit of row) emitDown(unit, scene, o);
  for (const t of inLaws) level += emitUp(t, scene, o, level);
  return scene.finalize(rootBox);
}

/**
 * Several descendant trees side by side (a "whole family" view): one tree per
 * root, in the given order, each as in layoutDescendants, separated by
 * `treeGap`. All roots stand in generation 0.
 *
 * The trees share one drawing context, so a person is expanded only once: a
 * root already drawn as a descendant of an earlier root is skipped, a union
 * already drawn in an earlier tree is not drawn again (its children stay
 * there), and a person standing in two trees (for example a married-in spouse
 * in one and a child in their own parents' tree) gets a primary box in the
 * earlier tree and a duplicate with a same-person edge in the later one.
 * With `repeatFamilies` that sharing holds between trees only: within a tree, a
 * marriage inside the family is drawn in full in both branches (see LayoutOptions).
 * Duplicate root ids are ignored; the first root's box is `rootNodeId`.
 */
export function layoutForest(state: TreeState, rootIds: readonly Id[], opts?: LayoutOptions): LayoutResult {
  const ids = Array.isArray(rootIds) ? [...new Set(rootIds)] : [];
  if (ids.length === 0) throw new Error('@ft/layout: layoutForest needs at least one root');
  const s = setup(state, ids[0] as Id, opts);
  const { o, fam, scene } = s;
  for (const id of ids) if (typeof id !== 'string' || !fam.isPerson(id)) throw new Error(`@ft/layout: root person "${String(id)}" not found`);
  const ctx = downCtx(s, everyone);
  const units: DUnit[] = [];
  let repeated = 0;
  ids.forEach((id, i) => {
    if (i > 0 && ctx.expanded.has(id)) return;
    scene.tree = i;
    if (o.repeatFamilies) ctx.repeat = { expanded: new Set(), drawn: new Set(), placed: new Set(), left: Math.max(0, MAX_REPEATS - repeated) };
    // Boxes are created tree by tree, so a person's primary box is in the earliest tree that draws them.
    const unit = newDUnit(i === 0 ? s.rootBox : scene.box(id, 0), true);
    const tree = buildDown(ctx, [unit]);
    pruneDown(tree);
    measureDown(tree, o);
    units.push(unit);
    if (ctx.repeat) {
      repeated = MAX_REPEATS - ctx.repeat.left;
      for (const x of ctx.repeat.expanded) ctx.expanded.add(x);
      for (const x of ctx.repeat.drawn) ctx.drawn.add(x);
      for (const x of ctx.repeat.placed) ctx.placed.add(x);
    }
  });
  let x = 0;
  for (const unit of units) {
    placeDown(unit, x, o);
    x += unit.width + o.treeGap;
  }
  for (const unit of units) emitDown(unit, scene, o);
  return scene.finalize(s.rootBox);
}
