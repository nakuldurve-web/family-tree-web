/**
 * What the tree tab draws (pure, no React): the views ("Everyone", "My family",
 * "My branch", "Ancestors", "Descendants"), the people each one starts from, which
 * branches are open or closed, and the layout that results. The canvas (TreeView) only
 * draws a LayoutResult and the chips computed here.
 *
 * Depth limits are turned into a `collapsed` list (instead of the layouts' maxUp /
 * maxDown) so that one branch can be opened past the limit without opening the others.
 */
import { createGraph, type Id, type TreeGraph, type TreeState } from '@ft/core';
import { layoutAncestors, layoutForest, layoutHourglass, layoutNeighborhood, type LayoutNode, type LayoutOptions, type LayoutResult } from '@ft/layout';

export type ViewKind = 'everyone' | 'family' | 'branch' | 'ancestors' | 'descendants';
export const VIEW_KINDS: readonly ViewKind[] = ['everyone', 'family', 'branch', 'ancestors', 'descendants'];
/** Views drawn as side-by-side descendant trees, where any card can open another tree. */
export const FOREST_VIEWS: ReadonlySet<ViewKind> = new Set(['everyone', 'branch', 'descendants']);
export type Side = 'both' | 'father' | 'mother';
export type BranchUp = 1 | 2 | 3;
/** Views that can be re-rooted on any person ("Root on this person"). */
export type RootableView = 'everyone' | 'family' | 'ancestors' | 'descendants';

export interface Depth {
  /** Generations above the root (Infinity = all). */
  up: number;
  /** Generations below the root (Infinity = all). */
  down: number;
}

export interface ExpandState {
  /** Opened past the depth limit (the limit starts again below / above them). */
  open: Id[];
  /** Closed by the user. */
  closed: Id[];
  /** Forest views: more trees opened from cards (an in-law's family, a spouse's other children). */
  extraRoots: Id[];
}

export interface ViewPort {
  x: number;
  y: number;
  k: number;
  /** The view it was saved for (what it starts from and its filters): restored only for the same. */
  key?: string;
}

export interface ExplorerPrefs {
  view: ViewKind;
  /** Re-rooted views: the person they start from (null: the founders for Everyone, the viewer otherwise). */
  roots: Record<RootableView, Id | null>;
  branchUp: BranchUp;
  side: Side;
  /** "My line only": direct ancestors and descendants, no other relatives (family view). */
  lineOnly: boolean;
  depth: Record<ViewKind, Depth>;
  expand: Record<ViewKind, ExpandState>;
  /** Last zoom and position per view. */
  zoom: Partial<Record<ViewKind, ViewPort>>;
}

export const CARD_W = 176;
export const CARD_H = 118;
const LAYOUT_OPTS: LayoutOptions = { nodeWidth: CARD_W, nodeHeight: CARD_H, hGap: 20, partnerGap: 14, vGap: 56, treeGap: 120 };

/** Depths after "Expand all". */
const ALL: Depth = { up: Infinity, down: Infinity };
/** Depths after "Collapse": a compact view around the start. */
export const COMPACT: Record<ViewKind, Depth> = {
  everyone: { up: Infinity, down: 2 },
  family: { up: 2, down: 1 },
  branch: { up: Infinity, down: 2 },
  ancestors: { up: 2, down: Infinity },
  descendants: { up: Infinity, down: 2 },
};
export const MAX_STEP_DEPTH = 12;

const emptyExpand = (): ExpandState => ({ open: [], closed: [], extraRoots: [] });

/** Starting preferences: Everyone for a big tree, the family view for a small one. */
export function defaultPrefs(peopleCount: number): ExplorerPrefs {
  const depth = {} as Record<ViewKind, Depth>;
  const expand = {} as Record<ViewKind, ExpandState>;
  for (const v of VIEW_KINDS) {
    depth[v] = { ...ALL };
    expand[v] = emptyExpand();
  }
  return {
    view: peopleCount > 30 ? 'everyone' : 'family',
    roots: { everyone: null, family: null, ancestors: null, descendants: null },
    branchUp: 2,
    side: 'both',
    lineOnly: false,
    depth,
    expand,
    zoom: {},
  };
}

// ───────────────────────────── persistence ─────────────────────────────

const isId = (x: unknown): x is Id => typeof x === 'string' && x.length > 0 && x.length < 200;
const ids = (x: unknown, max = 500): Id[] => (Array.isArray(x) ? x.filter(isId).slice(0, max) : []);
const depthOf = (x: unknown, def: number): number => {
  if (x === null) return Infinity;
  if (typeof x !== 'number' || !Number.isFinite(x)) return def;
  return Math.max(0, Math.min(MAX_STEP_DEPTH, Math.floor(x)));
};

/** JSON for localStorage (Infinity is stored as null). */
export function serializePrefs(p: ExplorerPrefs): string {
  return JSON.stringify(p, (_k, v: unknown) => (v === Infinity ? null : v));
}

/** Reads stored preferences, keeping only well-formed parts; null when there are none. */
export function parsePrefs(raw: string | null | undefined, peopleCount: number): ExplorerPrefs | null {
  if (!raw) return null;
  let j: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    j = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const p = defaultPrefs(peopleCount);
  if (VIEW_KINDS.includes(j.view as ViewKind)) p.view = j.view as ViewKind;
  const roots = (j.roots ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(p.roots) as RootableView[]) p.roots[k] = isId(roots[k]) ? roots[k] : null;
  if (j.branchUp === 1 || j.branchUp === 2 || j.branchUp === 3) p.branchUp = j.branchUp;
  if (j.side === 'both' || j.side === 'father' || j.side === 'mother') p.side = j.side;
  p.lineOnly = j.lineOnly === true;
  const depth = (j.depth ?? {}) as Record<string, { up?: unknown; down?: unknown } | undefined>;
  const expand = (j.expand ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const zoom = (j.zoom ?? {}) as Record<string, Record<string, unknown> | undefined>;
  for (const v of VIEW_KINDS) {
    const d = depth[v];
    if (d) p.depth[v] = { up: depthOf(d.up, Infinity), down: depthOf(d.down, Infinity) };
    const e = expand[v];
    if (e) p.expand[v] = { open: ids(e.open), closed: ids(e.closed), extraRoots: ids(e.extraRoots, 50) };
    const z = zoom[v];
    if (z && [z.x, z.y, z.k].every((n) => typeof n === 'number' && Number.isFinite(n)) && (z.k as number) > 0) {
      p.zoom[v] = { x: z.x as number, y: z.y as number, k: z.k as number, ...(typeof z.key === 'string' ? { key: z.key } : {}) };
    }
  }
  return p;
}

// ───────────────────────────── graph helpers ─────────────────────────────

/** Everyone a descendants tree of `root` draws: the root, their descendants and all their partners. */
export function coverageOf(g: TreeGraph, root: Id): Set<Id> {
  const out = new Set<Id>([root]);
  for (const d of g.descendantsOf(root)) out.add(d.personId);
  for (const x of [...out]) for (const s of g.spousesOf(x)) out.add(s.personId);
  return out;
}

const isActive = (state: TreeState, id: Id | null | undefined): id is Id => !!id && !!state.persons[id] && state.persons[id].deletedAt === undefined;

/** Active people who are not placeholders (the ones counted and listed). */
export function realIds(state: TreeState): Id[] {
  return Object.values(state.persons)
    .filter((p) => p.deletedAt === undefined && !p.placeholder)
    .map((p) => p.id);
}

/**
 * The founding ancestors the whole tree is drawn from: settings.founderIds (those still in
 * the tree), then greedily the person without parents whose descendants tree (with
 * partners) adds the most people not yet shown, while a tree adds at least `minGain`
 * people (default 3, or 5% of the tree) and there are at most `maxRoots` trees. A tree
 * with people always gets at least one root.
 */
export function pickFounders(state: TreeState, g: TreeGraph = createGraph(state), opts: { minGain?: number; maxRoots?: number } = {}): Id[] {
  const real = new Set(realIds(state));
  const active = Object.values(state.persons).filter((p) => p.deletedAt === undefined);
  if (active.length === 0) return [];
  const minGain = opts.minGain ?? Math.max(3, Math.ceil(real.size * 0.05));
  const maxRoots = opts.maxRoots ?? 8;
  const roots: Id[] = [];
  const covered = new Set<Id>();
  const add = (id: Id, cov: Set<Id>): void => {
    roots.push(id);
    for (const x of cov) covered.add(x);
  };
  for (const f of state.settings.founderIds ?? []) {
    if (isActive(state, f) && !roots.includes(f) && !covered.has(f)) add(f, coverageOf(g, f));
  }
  const candidates = active
    .filter((p) => g.parentsOf(p.id).length === 0)
    .map((p) => p.id)
    .sort();
  const coverage = new Map<Id, Set<Id>>();
  const covOf = (id: Id): Set<Id> => {
    let c = coverage.get(id);
    if (!c) coverage.set(id, (c = coverageOf(g, id)));
    return c;
  };
  const gainOf = (id: Id): number => {
    let n = 0;
    for (const x of covOf(id)) if (real.has(x) && !covered.has(x)) n++;
    return n;
  };
  while (roots.length < maxRoots) {
    let best: Id | null = null;
    let bestGain = 0;
    for (const c of candidates) {
      if (roots.includes(c)) continue;
      const gain = gainOf(c);
      if (gain > bestGain) {
        best = c;
        bestGain = gain;
      }
    }
    if (!best || (bestGain < minGain && roots.length > 0)) break;
    add(best, covOf(best));
  }
  if (roots.length === 0) {
    // No one without parents (only possible in broken data): start from the oldest record.
    const first = [...active].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))[0];
    if (first) roots.push(first.id);
  }
  return roots;
}

/** The parent on one side: the father (a male parent) or the mother (a female parent). */
export function parentOnSide(g: TreeGraph, id: Id, side: 'father' | 'mother'): Id | null {
  const sex = side === 'father' ? 'male' : 'female';
  const ps = g.parentsOf(id);
  const pick = (kinds: readonly string[] | null) => ps.find((x) => (!kinds || kinds.includes(x.link.kind)) && g.person(x.personId)?.sex === sex)?.personId;
  return pick(['birth', 'unknown']) ?? pick(null) ?? null;
}

/**
 * The trees of "My branch": my ancestors `up` generations up (1 parents, 2 grandparents,
 * 3 great-grandparents), only through my father or my mother for one side; where a line
 * ends sooner, its topmost ancestor. One root per couple (a partner is drawn anyway),
 * father's side first.
 */
export function branchRoots(g: TreeGraph, me: Id, up: BranchUp, side: Side): Id[] {
  let frontier: Id[];
  if (side === 'both') frontier = [me];
  else {
    const p = parentOnSide(g, me, side);
    if (!p) return [];
    frontier = [p];
  }
  for (let level = side === 'both' ? 1 : 2; level <= up; level++) {
    const next: Id[] = [];
    for (const x of frontier) {
      const ps = g.parentsOf(x);
      const sorted = [...ps].sort((a, b) => sexRank(g, a.personId) - sexRank(g, b.personId));
      if (sorted.length === 0) next.push(x);
      for (const p of sorted) if (!next.includes(p.personId)) next.push(p.personId);
    }
    frontier = next;
  }
  const covered = new Set<Id>();
  const roots: Id[] = [];
  for (const c of frontier) {
    if (covered.has(c)) continue;
    roots.push(c);
    for (const x of coverageOf(g, c)) covered.add(x);
  }
  return roots;
}

const sexRank = (g: TreeGraph, id: Id): number => ({ male: 0, female: 1 })[g.person(id)?.sex as 'male' | 'female'] ?? 2;

/** The viewer's direct line: their ancestors, their descendants and themselves. */
export function directLine(g: TreeGraph, me: Id | null): Set<Id> {
  if (!me || !g.isPerson(me)) return new Set();
  const out = new Set<Id>([me]);
  for (const a of g.ancestorsOf(me)) out.add(a.personId);
  for (const d of g.descendantsOf(me)) out.add(d.personId);
  return out;
}

/** The ancestor without parents with the largest descendants tree (the person themself if they have no parents). */
export function topAncestor(g: TreeGraph, id: Id): Id {
  const tops = g.ancestorsOf(id).filter((a) => g.parentsOf(a.personId).length === 0);
  if (tops.length === 0) return id;
  let best = tops[0]!.personId;
  let size = -1;
  for (const t of tops) {
    const n = g.descendantsOf(t.personId).length;
    if (n > size || (n === size && t.personId < best)) {
      best = t.personId;
      size = n;
    }
  }
  return best;
}

/**
 * Who to collapse so that only `depth` generations show below the roots: walking down,
 * each person carries a budget of generations; a person in `open` starts a new budget, a
 * person in `closed` (or out of budget) is collapsed. Returns the collapsed people (with
 * children) and the line people reached (those whose children hang below them). People
 * in `exclude` are never collapsed (the start of a view: its depth 0 is maxUp/maxDown 0).
 */
export function walkCollapsed(
  g: TreeGraph,
  roots: readonly Id[],
  depth: number,
  ex: Pick<ExpandState, 'open' | 'closed'>,
  dir: 'down' | 'up',
  exclude: ReadonlySet<Id> = new Set(),
): { collapsed: Set<Id>; line: Set<Id> } {
  const open = new Set(ex.open);
  const closed = new Set(ex.closed);
  const next = (id: Id): Id[] => (dir === 'down' ? g.childrenOf(id).map((x) => x.personId) : g.parentsOf(id).map((x) => x.personId));
  const best = new Map<Id, number>();
  const collapsed = new Set<Id>();
  const line = new Set<Id>();
  const step = Math.max(1, depth);
  const queue: Array<[Id, number]> = roots.map((r) => [r, depth]);
  for (const r of roots) best.set(r, depth);
  // Budgets only grow when revisited, and are bounded, so this ends.
  for (let i = 0; i < queue.length; i++) {
    const [id, given] = queue[i]!;
    if ((best.get(id) ?? -1) > given) continue;
    line.add(id);
    const kids = next(id);
    if (kids.length === 0) continue;
    let b = given;
    if (closed.has(id) && !exclude.has(id)) {
      collapsed.add(id);
      continue;
    }
    if (open.has(id)) b = Math.max(b, step);
    if (b <= 0) {
      if (!exclude.has(id)) collapsed.add(id);
      continue;
    }
    collapsed.delete(id);
    for (const c of kids) {
      const nb = b - 1;
      if ((best.get(c) ?? -1) >= nb) continue;
      best.set(c, nb);
      queue.push([c, nb]);
    }
  }
  return { collapsed, line };
}

// ───────────────────────────── computing a view ─────────────────────────────

export interface ExplorerContext {
  state: TreeState;
  graph: TreeGraph;
  viewerId: Id | null;
  /** Start of the person views when there is no viewer (the selected or first person). */
  fallbackId: Id | null;
  founders: Id[];
}

export function createContext(state: TreeState, viewerId: Id | null, fallbackId: Id | null): ExplorerContext {
  const graph = createGraph(state);
  return { state, graph, viewerId: isActive(state, viewerId) ? viewerId : null, fallbackId: isActive(state, fallbackId) ? fallbackId : null, founders: pickFounders(state, graph) };
}

/**
 * open / close: a branch past the depth limit, or closed by the user; depth: the view's
 * limit is 0 here; tree: draw this person's own descendants tree (a spouse's children by
 * another union); parents: add the tree of this person's parent (an in-law's family);
 * higher: start the view one generation up; remove: take away a tree added from a card.
 */
export type ChipAction = 'open' | 'close' | 'tree' | 'parents' | 'higher' | 'depth' | 'remove';
export interface Chip {
  action: ChipAction;
  /** Hidden people this chip shows (expand chips). */
  count: number;
}
export interface Chips {
  up?: Chip;
  down?: Chip;
}

export interface ComputedView {
  kind: ViewKind;
  /** Why the view is empty or uses a stand-in start: no claimed person, or no parent on the chosen side. */
  missing: 'viewer' | 'side' | null;
  layout: LayoutResult | null;
  /** The person the view centres on by default. */
  focusId: Id | null;
  roots: Id[];
  drawn: Set<Id>;
  /** Everyone view: people who are in no tree (open a list to show them). */
  notShown: Id[];
  /** Expand / collapse chips by person id (primary boxes only). */
  chips: Map<Id, Chips>;
  /** Deepest generation available below / above the start (for the steppers). */
  maxDown: number;
  maxUp: number;
}

/** The person a person view starts from. */
export function startOf(ctx: ExplorerContext, prefs: ExplorerPrefs, view: RootableView): Id | null {
  const r = prefs.roots[view];
  if (isActive(ctx.state, r)) return r;
  return ctx.viewerId ?? ctx.fallbackId;
}

function maxDepth(g: TreeGraph, roots: readonly Id[], dir: 'down' | 'up'): number {
  let m = 0;
  for (const r of roots) for (const x of dir === 'down' ? g.descendantsOf(r) : g.ancestorsOf(r)) if (x.depth > m) m = x.depth;
  return m;
}

/** Lays out one view of the tree from the preferences. */
export function computeView(ctx: ExplorerContext, prefs: ExplorerPrefs, kind: ViewKind = prefs.view): ComputedView {
  const { state, graph: g } = ctx;
  const depth = prefs.depth[kind];
  const ex = prefs.expand[kind];
  const empty = (missing: ComputedView['missing']): ComputedView => ({
    kind,
    missing,
    layout: null,
    focusId: null,
    roots: [],
    drawn: new Set(),
    notShown: [],
    chips: new Map(),
    maxDown: 0,
    maxUp: 0,
  });
  let missing: ComputedView['missing'] = null;
  let layout: LayoutResult;
  let roots: Id[];
  let focusId: Id | null;
  const upCollapsed = new Set<Id>();
  const downCollapsed = new Set<Id>();
  const downLine = new Set<Id>();
  const upLine = new Set<Id>();
  let mainRoots: Id[] = [];

  if (FOREST_VIEWS.has(kind)) {
    if (kind === 'everyone') {
      const r = prefs.roots.everyone;
      mainRoots = isActive(state, r) ? [r] : ctx.founders;
    } else if (kind === 'branch') {
      if (!ctx.viewerId) return empty('viewer');
      mainRoots = branchRoots(g, ctx.viewerId, prefs.branchUp, prefs.side);
      if (mainRoots.length === 0) return { ...empty('side'), focusId: ctx.viewerId };
    } else {
      const s = startOf(ctx, prefs, 'descendants');
      if (!s) return empty(null);
      mainRoots = [s];
      if (!prefs.roots.descendants && !ctx.viewerId) missing = 'viewer';
    }
    if (mainRoots.length === 0) return empty(null);
    roots = [...mainRoots, ...ex.extraRoots.filter((x) => isActive(state, x) && !mainRoots.includes(x))];
    const walk = walkCollapsed(g, roots, depth.down, ex, 'down', new Set(roots));
    for (const x of walk.collapsed) downCollapsed.add(x);
    for (const x of walk.line) downLine.add(x);
    layout = layoutForest(state, roots, { ...LAYOUT_OPTS, repeatFamilies: true, collapsed: [...downCollapsed], ...(depth.down === 0 ? { maxDown: 0 } : {}) });
    focusId = kind === 'branch' ? ctx.viewerId : mainRoots[0]!;
  } else {
    const view = kind as 'family' | 'ancestors';
    const s = startOf(ctx, prefs, view);
    if (!s) return empty(null);
    if (!prefs.roots[view] && !ctx.viewerId && view === 'family') missing = 'viewer';
    roots = [s];
    mainRoots = [s];
    focusId = s;
    const rootSet = new Set([s]);
    const up = walkCollapsed(g, [s], depth.up, ex, 'up', rootSet);
    for (const x of up.collapsed) upCollapsed.add(x);
    for (const x of up.line) upLine.add(x);
    const limits = { ...(depth.up === 0 ? { maxUp: 0 } : {}), ...(depth.down === 0 ? { maxDown: 0 } : {}) };
    if (view === 'ancestors') {
      layout = layoutAncestors(state, s, { ...LAYOUT_OPTS, collapsed: [...upCollapsed], ...limits });
    } else {
      // The root's row: the root and their siblings, each with their descendants.
      const row = prefs.lineOnly ? [s] : [s, ...g.siblingsOf(s).map((x) => x.personId)];
      const down = walkCollapsed(g, row, depth.down, ex, 'down', new Set(view === 'family' && depth.down === 0 ? row : [s]));
      for (const x of down.collapsed) downCollapsed.add(x);
      for (const x of down.line) downLine.add(x);
      const opts: LayoutOptions = { ...LAYOUT_OPTS, collapsed: [...upCollapsed, ...downCollapsed], ...limits };
      layout = prefs.lineOnly ? layoutHourglass(state, s, opts) : layoutNeighborhood(state, s, 1_000_000, opts);
    }
  }

  const drawn = new Set<Id>();
  for (const n of layout.nodes) if (n.kind === 'person' && n.personId) drawn.add(n.personId);
  const notShown = kind === 'everyone' && !isActive(state, prefs.roots.everyone) ? realIds(state).filter((id) => !drawn.has(id) && !hiddenByCollapse(g, id, downCollapsed, roots)) : [];
  const chips = computeChips(ctx, kind, layout, drawn, { roots, mainRoots, extraRoots: roots.filter((r) => !mainRoots.includes(r)), upCollapsed, downCollapsed, upLine, downLine, depth, branchUp: prefs.branchUp });
  const maxDownN = kind === 'ancestors' ? 0 : maxDepth(g, kind === 'family' ? roots : roots, 'down');
  const maxUpN = kind === 'family' || kind === 'ancestors' ? maxDepth(g, roots, 'up') : 0;
  return { kind, missing, layout, focusId, roots, drawn, notShown, chips, maxDown: maxDownN, maxUp: maxUpN };
}

/** Is this person below a collapsed branch of the trees (as a descendant or a descendant's partner)? */
function hiddenByCollapse(g: TreeGraph, id: Id, collapsed: ReadonlySet<Id>, roots: readonly Id[]): boolean {
  if (collapsed.size === 0) return false;
  const viaPartner = [id, ...g.spousesOf(id).map((s) => s.personId)];
  for (const x of viaPartner) for (const a of g.ancestorsOf(x)) if (collapsed.has(a.personId) && !roots.includes(x)) return true;
  return false;
}

interface ChipInput {
  roots: Id[];
  mainRoots: Id[];
  extraRoots: Id[];
  upCollapsed: Set<Id>;
  downCollapsed: Set<Id>;
  upLine: Set<Id>;
  downLine: Set<Id>;
  depth: Depth;
  branchUp: BranchUp;
}

function computeChips(ctx: ExplorerContext, kind: ViewKind, layout: LayoutResult, drawn: Set<Id>, c: ChipInput): Map<Id, Chips> {
  const g = ctx.graph;
  const forest = FOREST_VIEWS.has(kind);
  const out = new Map<Id, Chips>();
  // People with children / parents drawn, from the edges.
  const byId = new Map<string, LayoutNode>(layout.nodes.map((n) => [n.id, n]));
  const unionPartners = new Map<string, string[]>();
  for (const e of layout.edges) if (e.kind === 'partner') unionPartners.set(e.to, [...(unionPartners.get(e.to) ?? []), e.from]);
  const kidsDrawn = new Set<Id>();
  /** Boxes with children under them (a couple married within the family has two sets of boxes). */
  const boxesWithKids = new Set<string>();
  for (const e of layout.edges) {
    const fromIds = e.kind === 'union-child' ? (unionPartners.get(e.from) ?? []) : e.kind === 'parent-child' ? [e.from] : [];
    for (const f of fromIds) {
      boxesWithKids.add(f);
      const p = byId.get(f)?.personId;
      if (p) kidsDrawn.add(p);
    }
  }
  const isRoot = (id: Id): boolean => c.roots.includes(id);
  for (const n of layout.nodes) {
    if (n.kind !== 'person' || !n.personId || n.duplicateOf) continue;
    const id = n.personId;
    const chips: Chips = {};
    const hiddenKids = g.childrenOf(id).filter((x) => !drawn.has(x.personId));
    const hiddenParents = g.parentsOf(id).filter((x) => !drawn.has(x.personId));
    // ── down ──
    if (forest && c.downCollapsed.has(id) && !boxesWithKids.has(n.id) && g.childrenOf(id).length > 0) {
      // Closed here; the children may still be drawn in the partner's own branch.
      chips.down = { action: 'open', count: countHidden(g, id, drawn, 'down') || countHidden(g, id, new Set(), 'down') };
    } else if (hiddenKids.length > 0) {
      const count = countHidden(g, id, drawn, 'down');
      if (c.downCollapsed.has(id)) chips.down = { action: 'open', count };
      else if (c.depth.down === 0 && (forest || c.downLine.has(id) || isRoot(id))) chips.down = { action: 'depth', count };
      else if (forest) {
        // Children who appear when a closed partner is opened are that partner's chip, not this one.
        const own = hiddenKids.filter((k) => !g.parentsOf(k.personId).some((pp) => pp.personId !== id && c.downCollapsed.has(pp.personId)));
        if (own.length > 0) chips.down = { action: 'tree', count: countHiddenFrom(g, own.map((k) => k.personId), drawn) };
      }
    } else if (kidsDrawn.has(id) && c.downLine.has(id) && !isRoot(id) && (forest || kind === 'family')) {
      chips.down = { action: 'close', count: 0 };
    }
    // ── up ──
    if (hiddenParents.length > 0) {
      const count = countHidden(g, id, drawn, 'up');
      if (c.upCollapsed.has(id)) chips.up = { action: 'open', count };
      else if (isRoot(id) && !forest && c.depth.up === 0) chips.up = { action: 'depth', count };
      else if (forest && c.mainRoots.includes(id)) {
        // The start of the view: start one generation higher instead (branch: up to great-grandparents).
        if (kind !== 'branch' || c.branchUp < 3) chips.up = { action: 'higher', count };
      } else if (forest) chips.up = { action: 'parents', count };
    } else if (!forest && c.upLine.has(id) && !isRoot(id) && g.parentsOf(id).length > 0) {
      chips.up = { action: 'close', count: 0 };
    }
    if (forest && c.extraRoots.includes(id) && !chips.up) chips.up = { action: 'remove', count: 0 };
    if (chips.up || chips.down) out.set(id, chips);
  }
  return out;
}

/** Not-drawn people among these and their descendants. */
function countHiddenFrom(g: TreeGraph, ids: readonly Id[], drawn: Set<Id>): number {
  const seen = new Set<Id>();
  for (const id of ids) {
    seen.add(id);
    for (const d of g.descendantsOf(id)) seen.add(d.personId);
  }
  let n = 0;
  for (const x of seen) if (!drawn.has(x) && !g.person(x)?.placeholder) n++;
  return n;
}

/** Hidden people beyond this card: not-drawn descendants (down) or ancestors (up). */
function countHidden(g: TreeGraph, id: Id, drawn: Set<Id>, dir: 'down' | 'up'): number {
  let n = 0;
  for (const x of dir === 'down' ? g.descendantsOf(id) : g.ancestorsOf(id)) if (!drawn.has(x.personId) && !g.person(x.personId)?.placeholder) n++;
  return n;
}

// ───────────────────────────── changing the preferences ─────────────────────────────

const without = (xs: readonly Id[], x: Id): Id[] => xs.filter((y) => y !== x);
const withId = (xs: readonly Id[], x: Id): Id[] => (xs.includes(x) ? [...xs] : [...xs, x]);

function patchExpand(p: ExplorerPrefs, kind: ViewKind, f: (e: ExpandState) => ExpandState): ExplorerPrefs {
  return { ...p, expand: { ...p.expand, [kind]: f(p.expand[kind]) } };
}

/** What tapping a chip does. */
export function applyChip(ctx: ExplorerContext, p: ExplorerPrefs, view: ComputedView, personId: Id, dir: 'up' | 'down', chip: Chip): ExplorerPrefs {
  const kind = view.kind;
  const g = ctx.graph;
  switch (chip.action) {
    case 'open':
      return patchExpand(p, kind, (e) => ({ ...e, closed: without(e.closed, personId), open: withId(e.open, personId) }));
    case 'close':
      return patchExpand(p, kind, (e) => ({ ...e, open: without(e.open, personId), closed: withId(e.closed, personId) }));
    case 'depth': {
      const d = p.depth[kind];
      return { ...p, depth: { ...p.depth, [kind]: dir === 'up' ? { ...d, up: Math.max(1, d.up === Infinity ? 1 : d.up) } : { ...d, down: Math.max(1, d.down === Infinity ? 1 : d.down) } } };
    }
    case 'tree':
      // A spouse's children from another union (or anyone's hidden children): their own tree.
      return patchExpand(p, kind, (e) => ({ ...e, extraRoots: withId(e.extraRoots, personId), closed: without(e.closed, personId) }));
    case 'parents': {
      const parent = parentOnSide(g, personId, 'father') ?? parentOnSide(g, personId, 'mother') ?? g.parentsOf(personId)[0]?.personId;
      if (!parent) return p;
      // The new tree replaces trees it contains (a branch opened from a card further down).
      const below = new Set(g.descendantsOf(parent).map((x) => x.personId));
      return patchExpand(p, kind, (e) => ({ ...e, extraRoots: withId(e.extraRoots.filter((r) => !below.has(r)), parent) }));
    }
    case 'remove':
      return patchExpand(p, kind, (e) => ({ ...e, extraRoots: without(e.extraRoots, personId) }));
    case 'higher': {
      if (kind === 'branch') return { ...p, branchUp: Math.min(3, p.branchUp + 1) as BranchUp, expand: { ...p.expand, branch: emptyExpand() } };
      const parent = parentOnSide(g, personId, 'father') ?? parentOnSide(g, personId, 'mother') ?? g.parentsOf(personId)[0]?.personId;
      if (!parent || (kind !== 'everyone' && kind !== 'descendants')) return p;
      const roots = view.roots.filter((r) => r !== personId);
      // Everyone started from the founders: keep the other founders' trees beside the new one.
      if (kind === 'everyone' && !p.roots.everyone) {
        return patchExpand(p, kind, (e) => ({ ...e, extraRoots: withId(e.extraRoots, parent) }));
      }
      return { ...p, roots: { ...p.roots, [kind]: parent }, expand: { ...p.expand, [kind]: { ...p.expand[kind], extraRoots: p.expand[kind].extraRoots.filter((r) => roots.includes(r)) } } };
    }
  }
}

/** "Expand all": no depth limits, nothing closed. */
export function expandAll(p: ExplorerPrefs, kind: ViewKind = p.view): ExplorerPrefs {
  return { ...p, depth: { ...p.depth, [kind]: { ...ALL } }, expand: { ...p.expand, [kind]: { ...p.expand[kind], open: [], closed: [] } } };
}

/** "Collapse": back to a compact view around the start (and no extra trees). */
export function collapseAll(p: ExplorerPrefs, kind: ViewKind = p.view): ExplorerPrefs {
  return { ...p, depth: { ...p.depth, [kind]: { ...COMPACT[kind] } }, expand: { ...p.expand, [kind]: emptyExpand() } };
}

/** Generation stepper: one more (+1) or one fewer (−1); past MAX_STEP_DEPTH or the deepest available is "all". */
export function stepDepth(p: ExplorerPrefs, kind: ViewKind, dir: 'up' | 'down', delta: 1 | -1, available: number): ExplorerPrefs {
  const d = p.depth[kind];
  const cur = d[dir];
  let next: number;
  if (delta > 0) next = cur === Infinity ? Infinity : cur + 1 >= Math.min(MAX_STEP_DEPTH, Math.max(1, available)) ? Infinity : cur + 1;
  else next = cur === Infinity ? Math.max(0, Math.min(MAX_STEP_DEPTH, available) - 1) : Math.max(0, cur - 1);
  return { ...p, depth: { ...p.depth, [kind]: { ...d, [dir]: next } }, expand: { ...p.expand, [kind]: { ...p.expand[kind], open: [], closed: [] } } };
}

/** "Root on this person": the view starts from them (the branch view switches to their descendants). */
export function rootOn(p: ExplorerPrefs, personId: Id, kind: ViewKind = p.view): ExplorerPrefs {
  const view: RootableView = kind === 'branch' ? 'descendants' : kind;
  return { ...p, view, roots: { ...p.roots, [view]: personId }, expand: { ...p.expand, [view]: emptyExpand() }, zoom: { ...p.zoom, [view]: undefined } };
}

/** Back to the default start (founders / the viewer). */
export function resetRoot(p: ExplorerPrefs, view: RootableView): ExplorerPrefs {
  return { ...p, roots: { ...p.roots, [view]: null }, expand: { ...p.expand, [view]: emptyExpand() }, zoom: { ...p.zoom, [view]: undefined } };
}

/**
 * Preferences under which `target` is drawn, changing as little as possible: the current
 * view as it is; with the branches on the way to them opened; with everything opened;
 * then Everyone (opened the same way, then with the target's family added as a tree).
 * Null if they cannot be drawn at all.
 */
export function planReveal(ctx: ExplorerContext, p: ExplorerPrefs, target: Id, current?: ComputedView): { prefs: ExplorerPrefs; view: ComputedView } | null {
  const g = ctx.graph;
  if (!g.isPerson(target)) return null;
  const check = (q: ExplorerPrefs): { prefs: ExplorerPrefs; view: ComputedView } | null => {
    const v = computeView(ctx, q);
    return v.drawn.has(target) ? { prefs: q, view: v } : null;
  };
  if (current && current.kind === p.view && current.drawn.has(target)) return { prefs: p, view: current };
  const partners = g.spousesOf(target).map((s) => s.personId);
  const upPath = new Set<Id>();
  for (const x of [target, ...partners]) for (const a of g.ancestorsOf(x)) upPath.add(a.personId);
  const withPath = (q: ExplorerPrefs, kind: ViewKind): ExplorerPrefs => {
    const start = q.view === kind && !FOREST_VIEWS.has(kind) ? startOf(ctx, q, kind as RootableView) : null;
    const startUp = start ? new Set(g.ancestorsOf(start).map((a) => a.personId)) : new Set<Id>();
    const path = new Set(upPath);
    for (const d of g.descendantsOf(target)) if (startUp.has(d.personId)) path.add(d.personId);
    path.add(target);
    return patchExpand(q, kind, (e) => ({
      ...e,
      open: [...new Set([...e.open, ...[...path].filter((x) => !e.open.includes(x))])],
      closed: e.closed.filter((x) => !path.has(x)),
    }));
  };
  const kind = p.view;
  const tries: ExplorerPrefs[] = [p, withPath(p, kind), withPath(expandAll(p, kind), kind)];
  const everyone: ExplorerPrefs = { ...p, view: 'everyone' };
  tries.push(withPath(everyone, 'everyone'));
  const top = topAncestor(g, target);
  tries.push(withPath(patchExpand(everyone, 'everyone', (e) => ({ ...e, extraRoots: withId(e.extraRoots, top) })), 'everyone'));
  for (const q of tries) {
    const r = check(q);
    if (r) return r;
  }
  return null;
}

/** Adds the family of a person who is in no tree of Everyone (from the "not shown" list). */
export function showInEveryone(ctx: ExplorerContext, p: ExplorerPrefs, target: Id): ExplorerPrefs {
  return planReveal(ctx, { ...p, view: 'everyone' }, target)?.prefs ?? p;
}
