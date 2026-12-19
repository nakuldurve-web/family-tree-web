/**
 * Read-only graph queries over active records. Every query ignores deleted
 * records and links whose endpoints are deleted. `createGraph(state)` builds
 * the indexes once for callers that run many queries on one state; the
 * standalone functions build a fresh graph per call.
 */
import type { GregorianDay } from '@ft/dates';
import type {
  Attribute,
  GraphPath,
  GraphStep,
  Id,
  LifeEvent,
  ParentLink,
  ParentLinkKind,
  Person,
  RelativeAge,
  SiblingInfo,
  TreeState,
  Union,
} from './model';
import { cmpStr, getOwn, isActive, valuesOf } from './internal/collections';
import { dateInterval, isPreciseDay, minAgeOn, type DayInterval } from './internal/dates';
import { PARENT_LINK_KINDS } from './internal/guards';

export interface FindPathsOptions {
  maxDepth?: number;
  maxPaths?: number;
  includeSpouses?: boolean;
  linkKinds?: ParentLinkKind[];
}

export interface AttributeResolution {
  value: string | number | boolean | null;
  sourcePersonId: Id;
  inherited: boolean;
  attributeId: Id;
}

const KIND_ORDER = new Map(PARENT_LINK_KINDS.map((k, i) => [k, i]));
const kindRank = (k: ParentLinkKind): number => KIND_ORDER.get(k) ?? 99;
const ADOPTIVE: ReadonlySet<ParentLinkKind> = new Set(['adoptive', 'dattak']);
/** Upper bound on DFS expansions in findPaths, so dense graphs cannot stall a request. */
const PATH_SEARCH_BUDGET = 200_000;

const push = <K, V>(m: Map<K, V[]>, k: K, v: V): void => {
  const arr = m.get(k);
  if (arr) arr.push(v);
  else m.set(k, [v]);
};

export class TreeGraph {
  private readonly linksUp = new Map<Id, ParentLink[]>();
  private readonly linksDown = new Map<Id, ParentLink[]>();
  private readonly unionsBy = new Map<Id, Union[]>();
  private readonly births = new Map<Id, LifeEvent[]>();
  private readonly intervalCache = new Map<Id, DayInterval | null>();

  constructor(readonly state: TreeState) {
    for (const e of valuesOf(state.events)) {
      if (isActive(e) && e.type === 'birth' && typeof e.personId === 'string') push(this.births, e.personId, e);
    }
    for (const l of valuesOf(state.parentLinks)) {
      if (!isActive(l) || l.childId === l.parentId) continue;
      if (!this.isPerson(l.childId) || !this.isPerson(l.parentId)) continue;
      push(this.linksUp, l.childId, l);
      push(this.linksDown, l.parentId, l);
    }
    for (const u of valuesOf(state.unions)) {
      if (!isActive(u) || !Array.isArray(u.partners)) continue;
      const [a, b] = u.partners;
      if (a === b || !this.isPerson(a) || !this.isPerson(b)) continue;
      push(this.unionsBy, a, u);
      push(this.unionsBy, b, u);
    }
    for (const links of this.linksUp.values()) {
      links.sort((x, y) => kindRank(x.kind) - kindRank(y.kind) || cmpStr(x.parentId, y.parentId) || cmpStr(x.id, y.id));
    }
    for (const links of this.linksDown.values()) {
      links.sort((x, y) => this.compareBirthOrder(x.childId, y.childId, x.siblingRank, y.siblingRank) || cmpStr(x.id, y.id));
    }
    for (const [pid, us] of this.unionsBy) {
      us.sort((x, y) => {
        const ox = x.order?.[pid] ?? Infinity;
        const oy = y.order?.[pid] ?? Infinity;
        if (ox !== oy) return ox < oy ? -1 : 1;
        const sx = dateInterval(x.start)?.lo ?? Infinity;
        const sy = dateInterval(y.start)?.lo ?? Infinity;
        if (sx !== sy) return sx < sy ? -1 : 1;
        return cmpStr(x.id, y.id);
      });
    }
  }

  isPerson(id: Id): boolean {
    return isActive(getOwn(this.state.persons, id));
  }

  person(id: Id): Person | undefined {
    const p = getOwn(this.state.persons, id);
    return isActive(p) ? p : undefined;
  }

  private compareBirthOrder(a: Id, b: Id, ra: number | undefined, rb: number | undefined): number {
    const x = ra ?? Infinity;
    const y = rb ?? Infinity;
    if (x !== y) return x < y ? -1 : 1;
    const ia = this.birthInterval(a)?.lo ?? Infinity;
    const ib = this.birthInterval(b)?.lo ?? Infinity;
    if (ia !== ib) return ia < ib ? -1 : 1;
    return cmpStr(a, b);
  }

  /** Possible birth days from the first dated active birth event (by id). */
  birthInterval(id: Id): DayInterval | null {
    if (this.intervalCache.has(id)) return this.intervalCache.get(id) ?? null;
    const evs = [...(this.births.get(id) ?? [])].sort((x, y) => cmpStr(x.id, y.id));
    let found: DayInterval | null = null;
    for (const e of evs) {
      const i = dateInterval(e.date);
      if (i) {
        found = i;
        break;
      }
    }
    this.intervalCache.set(id, found);
    return found;
  }

  birthEvents(id: Id): LifeEvent[] {
    return this.births.get(id) ?? [];
  }

  parentsOf(id: Id, kinds?: readonly ParentLinkKind[]): Array<{ personId: Id; link: ParentLink }> {
    return (this.linksUp.get(id) ?? []).filter((l) => !kinds || kinds.includes(l.kind)).map((link) => ({ personId: link.parentId, link }));
  }

  childrenOf(id: Id, kinds?: readonly ParentLinkKind[]): Array<{ personId: Id; link: ParentLink }> {
    return (this.linksDown.get(id) ?? []).filter((l) => !kinds || kinds.includes(l.kind)).map((link) => ({ personId: link.childId, link }));
  }

  unionsOf(id: Id): Union[] {
    return [...(this.unionsBy.get(id) ?? [])];
  }

  spousesOf(id: Id, opts?: { currentOnly?: boolean }): Array<{ personId: Id; union: Union }> {
    return this.unionsOf(id)
      .filter((u) => !opts?.currentOnly || u.status === 'current')
      .map((union) => ({ personId: union.partners[0] === id ? union.partners[1] : union.partners[0], union }));
  }

  relativeAge(a: Id, b: Id): RelativeAge {
    if (a === b) return 'same';
    const ia = this.birthInterval(a);
    const ib = this.birthInterval(b);
    let sameDay = false;
    if (ia && ib) {
      if (ia.hi < ib.lo) return 'elder';
      if (ib.hi < ia.lo) return 'younger';
      sameDay = isPreciseDay(ia) && isPreciseDay(ib) && ia.lo === ib.lo;
    }
    // Dates could not separate them (unknown, too imprecise, or the same day): use sibling rank.
    const bLinks = this.linksUp.get(b) ?? [];
    for (const la of this.linksUp.get(a) ?? []) {
      const lb = bLinks.find((l) => l.parentId === la.parentId);
      if (!lb || la.siblingRank === undefined || lb.siblingRank === undefined) continue;
      if (la.siblingRank < lb.siblingRank) return 'elder';
      if (la.siblingRank > lb.siblingRank) return 'younger';
      return 'same';
    }
    return sameDay ? 'same' : 'unknown';
  }

  siblingsOf(id: Id): SiblingInfo[] {
    if (!this.isPerson(id)) return [];
    const mine = this.linksUp.get(id) ?? [];
    const myParents = new Set(mine.map((l) => l.parentId));
    const myBirth = new Set(mine.filter((l) => l.kind === 'birth').map((l) => l.parentId));
    const candidates = new Set<Id>();
    for (const l of mine) for (const c of this.linksDown.get(l.parentId) ?? []) if (c.childId !== id) candidates.add(c.childId);
    const out: Array<SiblingInfo & { sortKey: [number, number] }> = [];
    for (const s of candidates) {
      const all = this.linksUp.get(s) ?? [];
      const theirs = all.filter((l) => myParents.has(l.parentId));
      const shared = new Set(theirs.map((l) => l.parentId));
      const sharedBirth = theirs.filter((l) => l.kind === 'birth' && myBirth.has(l.parentId)).length;
      const theirBirth = new Set(all.filter((l) => l.kind === 'birth').map((l) => l.parentId));
      let relation: SiblingInfo['relation'];
      if (sharedBirth >= 2) relation = 'full';
      // One shared birth parent is only provably 'half' when a different second birth parent
      // is recorded for one of them (same rule as @ft/kinship's isHalfSibling).
      else if (sharedBirth === 1) relation = myBirth.size > 1 || theirBirth.size > 1 ? 'half' : 'full';
      else {
        const kinds = [...theirs, ...mine.filter((l) => shared.has(l.parentId))].map((l) => l.kind);
        relation = kinds.some((k) => ADOPTIVE.has(k)) ? 'adoptive' : kinds.includes('step') ? 'step' : 'other';
      }
      const ranks = theirs.map((l) => l.siblingRank).filter((r): r is number => r !== undefined);
      out.push({
        personId: s,
        relation,
        relativeAge: this.relativeAge(s, id),
        sortKey: [this.birthInterval(s)?.lo ?? Infinity, ranks.length ? Math.min(...ranks) : Infinity],
      });
    }
    out.sort((x, y) => {
      if (x.sortKey[0] !== y.sortKey[0]) return x.sortKey[0] < y.sortKey[0] ? -1 : 1;
      if (x.sortKey[1] !== y.sortKey[1]) return x.sortKey[1] < y.sortKey[1] ? -1 : 1;
      return cmpStr(x.personId, y.personId);
    });
    return out.map(({ personId, relation, relativeAge }) => ({ personId, relation, relativeAge }));
  }

  private walk(id: Id, maxDepth: number, up: boolean): Array<{ personId: Id; depth: number }> {
    if (!this.isPerson(id) || !(maxDepth >= 1)) return [];
    const seen = new Set<Id>([id]);
    const out: Array<{ personId: Id; depth: number }> = [];
    let frontier: Id[] = [id];
    for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
      const next: Id[] = [];
      for (const x of frontier) {
        for (const l of (up ? this.linksUp : this.linksDown).get(x) ?? []) {
          const y = up ? l.parentId : l.childId;
          if (seen.has(y)) continue;
          seen.add(y);
          out.push({ personId: y, depth });
          next.push(y);
        }
      }
      frontier = next;
    }
    return out;
  }

  ancestorsOf(id: Id, maxDepth = Infinity): Array<{ personId: Id; depth: number }> {
    return this.walk(id, maxDepth, true);
  }

  descendantsOf(id: Id, maxDepth = Infinity): Array<{ personId: Id; depth: number }> {
    return this.walk(id, maxDepth, false);
  }

  /** Steps from `id` in a fixed order: parents, then children, then spouses. */
  private steps(id: Id, opts: FindPathsOptions): GraphStep[] {
    const kinds = opts.linkKinds;
    const out: GraphStep[] = [];
    for (const l of this.linksUp.get(id) ?? []) {
      if (!kinds || kinds.includes(l.kind)) out.push({ kind: 'parent', personId: l.parentId, linkKind: l.kind });
    }
    for (const l of this.linksDown.get(id) ?? []) {
      if (!kinds || kinds.includes(l.kind)) out.push({ kind: 'child', personId: l.childId, linkKind: l.kind });
    }
    if (opts.includeSpouses !== false) {
      for (const s of this.spousesOf(id)) out.push({ kind: 'spouse', personId: s.personId, unionId: s.union.id });
    }
    return out;
  }

  /**
   * Simple paths from `from` to `to`, shortest first, at most `maxPaths`.
   * Paths of each length are enumerated depth-first in step order, pruned by
   * the BFS distance to `to`, so the result is deterministic.
   */
  findPaths(from: Id, to: Id, opts: FindPathsOptions = {}): GraphPath[] {
    const maxDepth = opts.maxDepth ?? 10;
    const maxPaths = opts.maxPaths ?? 8;
    if (!this.isPerson(from) || !this.isPerson(to) || maxPaths <= 0) return [];
    if (from === to) return [{ from, to, steps: [] }];
    const stepCache = new Map<Id, GraphStep[]>();
    const stepsOf = (id: Id): GraphStep[] => {
      let s = stepCache.get(id);
      if (!s) stepCache.set(id, (s = this.steps(id, opts)));
      return s;
    };
    // Edges are symmetric (parent↔child, spouse↔spouse), so BFS from `to` gives distance-to-target.
    const dist = new Map<Id, number>([[to, 0]]);
    let frontier = [to];
    for (let k = 1; k <= maxDepth && frontier.length; k++) {
      const next: Id[] = [];
      for (const x of frontier) {
        for (const s of stepsOf(x)) {
          if (!dist.has(s.personId)) {
            dist.set(s.personId, k);
            next.push(s.personId);
          }
        }
      }
      frontier = next;
    }
    const shortest = dist.get(from);
    if (shortest === undefined) return [];
    const results: GraphPath[] = [];
    let budget = PATH_SEARCH_BUDGET;
    const path: GraphStep[] = [];
    const visited = new Set<Id>([from]);
    const dfs = (v: Id, remaining: number): void => {
      if (results.length >= maxPaths || budget-- <= 0) return;
      if (v === to) {
        if (remaining === 0) results.push({ from, to, steps: path.map((s) => ({ ...s })) });
        return;
      }
      if (remaining === 0) return;
      for (const s of stepsOf(v)) {
        const dw = dist.get(s.personId);
        if (visited.has(s.personId) || dw === undefined || dw > remaining - 1) continue;
        visited.add(s.personId);
        path.push(s);
        dfs(s.personId, remaining - 1);
        path.pop();
        visited.delete(s.personId);
        if (results.length >= maxPaths) return;
      }
    };
    for (let len = shortest; len <= maxDepth && results.length < maxPaths && budget > 0; len++) dfs(from, len);
    return results;
  }

  generationOf(id: Id, founderId?: Id): number | null {
    const founders = (founderId !== undefined ? [founderId] : (this.state.settings.founderIds ?? [])).filter((f) => this.isPerson(f));
    if (!this.isPerson(id) || founders.length === 0) return null;
    const depthFrom = founders.map((f) => {
      const m = new Map<Id, number>([[f, 1]]);
      for (const { personId, depth } of this.descendantsOf(f)) m.set(personId, depth + 1);
      return m;
    });
    const genOf = (x: Id): number | null => {
      let best: number | null = null;
      for (const m of depthFrom) {
        const g = m.get(x);
        if (g !== undefined && (best === null || g < best)) best = g;
      }
      return best;
    };
    const own = genOf(id);
    if (own !== null) return own;
    // Married into the line: take the generation of a descendant spouse.
    let best: number | null = null;
    for (const s of this.spousesOf(id)) {
      const g = genOf(s.personId);
      if (g !== null && (best === null || g < best)) best = g;
    }
    return best;
  }
}

export function createGraph(state: TreeState): TreeGraph {
  return new TreeGraph(state);
}

export function parentsOf(state: TreeState, id: Id, kinds?: ParentLinkKind[]): Array<{ personId: Id; link: ParentLink }> {
  return createGraph(state).parentsOf(id, kinds);
}
export function childrenOf(state: TreeState, id: Id, kinds?: ParentLinkKind[]): Array<{ personId: Id; link: ParentLink }> {
  return createGraph(state).childrenOf(id, kinds);
}
export function siblingsOf(state: TreeState, id: Id): SiblingInfo[] {
  return createGraph(state).siblingsOf(id);
}
export function unionsOf(state: TreeState, id: Id): Union[] {
  return createGraph(state).unionsOf(id);
}
export function spousesOf(state: TreeState, id: Id, opts?: { currentOnly?: boolean }): Array<{ personId: Id; union: Union }> {
  return createGraph(state).spousesOf(id, opts);
}
/** Age of `a` relative to `b` (e.g. 'elder' = a is older than b). Uses birth dates, then sibling rank. */
export function relativeAge(state: TreeState, a: Id, b: Id): RelativeAge {
  return createGraph(state).relativeAge(a, b);
}
export function ancestorsOf(state: TreeState, id: Id, maxDepth?: number): Array<{ personId: Id; depth: number }> {
  return createGraph(state).ancestorsOf(id, maxDepth);
}
export function descendantsOf(state: TreeState, id: Id, maxDepth?: number): Array<{ personId: Id; depth: number }> {
  return createGraph(state).descendantsOf(id, maxDepth);
}
export function findPaths(state: TreeState, from: Id, to: Id, opts?: FindPathsOptions): GraphPath[] {
  return createGraph(state).findPaths(from, to, opts);
}
/** Generation number counting the founder as 1, or null if not descended (nor married to a descendant). */
export function generationOf(state: TreeState, id: Id, founderId?: Id): number | null {
  return createGraph(state).generationOf(id, founderId);
}

/**
 * Minor = not deceased and either guardian-managed or possibly younger than
 * settings.minorAge. Uncertain birth dates are read conservatively (latest
 * possible birth day), because minor status hides data.
 */
export function isMinor(state: TreeState, personId: Id, today: GregorianDay): boolean {
  const births = valuesOf(state.events).filter((e) => e?.type === 'birth' && e.personId === personId);
  return isMinorGiven(state, personId, today, births);
}

/** Birth events (deleted ones included) grouped by person, for callers that test many people. */
export function birthEventsByPerson(state: TreeState): Map<Id, LifeEvent[]> {
  const out = new Map<Id, LifeEvent[]>();
  for (const e of valuesOf(state.events)) if (e?.type === 'birth' && typeof e.personId === 'string') push(out, e.personId, e);
  return out;
}

/**
 * `isMinor` with the person's birth events supplied (any deletion state). A deleted person's
 * birth events were usually soft-deleted by the same cascade, so for a deleted person deleted
 * birth events still count: otherwise deleting a minor would expose their remaining records to
 * editors under adult defaults.
 */
export function isMinorGiven(state: TreeState, personId: Id, today: GregorianDay, births: readonly LifeEvent[]): boolean {
  const p = getOwn(state.persons, personId);
  if (!p || p.living === 'deceased') return false;
  if (Array.isArray(p.managedBy) && p.managedBy.length > 0) return true;
  const minorAge = typeof state.settings?.minorAge === 'number' ? state.settings.minorAge : 18;
  const personDeleted = p.deletedAt !== undefined;
  for (const e of births) {
    if (e.type !== 'birth' || e.personId !== personId || (!personDeleted && !isActive(e))) continue;
    const age = minAgeOn(e.date, today);
    if (age !== null && age < minorAge) return true;
  }
  return false;
}

/** Own value, else value inherited down the line given by `inherit`. */
export function resolveAttribute(
  state: TreeState,
  personId: Id,
  key: string,
  rule: { inherit: 'patrilineal' | 'matrilineal' | 'none'; keepOnMarriage: boolean },
): AttributeResolution | null {
  const g = createGraph(state);
  const own = new Map<Id, Attribute>();
  for (const a of valuesOf(state.attributes)) {
    if (!isActive(a) || a.key !== key) continue;
    const prev = own.get(a.personId);
    if (!prev || cmpStr(a.id, prev.id) < 0) own.set(a.personId, a);
  }
  const lineSex = rule.inherit === 'patrilineal' ? 'male' : 'female';
  const marriedSex = rule.inherit === 'patrilineal' ? 'female' : 'male';
  const seen = new Set<Id>();
  const resolve = (pid: Id): AttributeResolution | null => {
    if (seen.has(pid) || !g.isPerson(pid)) return null;
    seen.add(pid);
    const a = own.get(pid);
    if (a) return { value: a.value, sourcePersonId: pid, inherited: pid !== personId, attributeId: a.id };
    if (rule.inherit === 'none') return null;
    const p = g.person(pid) as Person;
    if (!rule.keepOnMarriage && p.sex === marriedSex) {
      const spouse = g
        .spousesOf(pid, { currentOnly: true })
        .find((s) => (s.union.kind === 'marriage' || s.union.kind === 'unknown') && g.person(s.personId)?.sex === lineSex);
      if (spouse) return resolve(spouse.personId);
    }
    const parent = g.parentsOf(pid, ['birth']).find((x) => g.person(x.personId)?.sex === lineSex);
    return parent ? resolve(parent.personId) : null;
  };
  return resolve(personId);
}
