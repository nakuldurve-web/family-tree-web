/**
 * Read access to the tree for layouts: active records only (via core's
 * TreeGraph), link kinds filtered by `includeNonBirth`, and the ordering
 * rules every layout shares.
 */
import { createGraph, type Id, type ParentLink, type ParentLinkKind, type TreeGraph, type TreeState, type Union } from '@ft/core';

/**
 * Kinds kept when non-birth links are excluded. 'unknown' stays: an
 * unclassified link is most often a birth link that was never typed.
 */
const BIRTH_LIKE: readonly ParentLinkKind[] = ['birth', 'unknown'];

export const isBirthLike = (k: ParentLinkKind): boolean => BIRTH_LIKE.includes(k);

/**
 * May two co-parents with no union record be drawn as an implicit couple?
 * Two birth(-like) parents, or two parents of the same adoptive/foster kind,
 * usually are one. A step-parent never is: by definition they are the partner
 * of one of the child's birth parents, so pairing them with the other birth
 * parent or with another step-parent would draw a couple that does not exist.
 */
export const implicitPairable = (a: ParentLinkKind, b: ParentLinkKind): boolean =>
  (isBirthLike(a) && isBirthLike(b)) || (a === b && a !== 'step');

export const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Edge link kind for a child drawn under several parents: the first non-birth kind, else 'birth'. */
export function combineKinds(kinds: readonly (ParentLinkKind | undefined)[]): ParentLinkKind {
  for (const k of kinds) if (k !== undefined && k !== 'birth') return k;
  return 'birth';
}

const SEX_ORDER: Record<string, number> = { male: 0, female: 1, other: 2, unknown: 3 };

export class Family {
  readonly g: TreeGraph;
  private readonly kinds: readonly ParentLinkKind[] | undefined;
  private readonly upCache = new Map<Id, ParentLink[]>();
  private readonly downCache = new Map<Id, ParentLink[]>();

  constructor(state: TreeState, includeNonBirth: boolean) {
    this.g = createGraph(state);
    this.kinds = includeNonBirth ? undefined : BIRTH_LIKE;
  }

  isPerson(id: Id): boolean {
    return this.g.isPerson(id);
  }

  /** Links to this person's parents (allowed kinds), one per parent, most birth-like first. */
  parentLinks(id: Id): ParentLink[] {
    let out = this.upCache.get(id);
    if (!out) {
      const seen = new Set<Id>();
      out = [];
      for (const { link } of this.g.parentsOf(id, this.kinds)) {
        if (seen.has(link.parentId)) continue;
        seen.add(link.parentId);
        out.push(link);
      }
      this.upCache.set(id, out);
    }
    return out;
  }

  /** Links to this person's children (allowed kinds), one per child, in birth order. */
  childLinks(id: Id): ParentLink[] {
    let out = this.downCache.get(id);
    if (!out) {
      const seen = new Set<Id>();
      out = [];
      for (const { link } of this.g.childrenOf(id, this.kinds)) {
        if (seen.has(link.childId)) continue;
        seen.add(link.childId);
        out.push(link);
      }
      this.downCache.set(id, out);
    }
    return out;
  }

  linkTo(childId: Id, parentId: Id): ParentLink | undefined {
    return this.parentLinks(childId).find((l) => l.parentId === parentId);
  }

  /** Active unions of a person in union order (Union.order, then start date, then id). */
  unions(id: Id): Union[] {
    return this.g.unionsOf(id);
  }

  partnerIn(u: Union, id: Id): Id {
    return u.partners[0] === id ? u.partners[1] : u.partners[0];
  }

  /** A union between a and b: the preferred id when it joins them, else the first in a's union order. */
  unionBetween(a: Id, b: Id, preferId?: Id): Union | undefined {
    const us = this.unions(a).filter((u) => this.partnerIn(u, a) === b);
    return us.find((u) => u.id === preferId) ?? us[0];
  }

  birthLo(id: Id): number {
    return this.g.birthInterval(id)?.lo ?? Infinity;
  }

  /** Sibling order: siblingRank, then approximate birth date, then id. */
  compareChildren(a: { id: Id; rank: number | undefined }, b: { id: Id; rank: number | undefined }): number {
    const ra = a.rank ?? Infinity;
    const rb = b.rank ?? Infinity;
    if (ra !== rb) return ra < rb ? -1 : 1;
    const ba = this.birthLo(a.id);
    const bb = this.birthLo(b.id);
    if (ba !== bb) return ba < bb ? -1 : 1;
    return cmpStr(a.id, b.id);
  }

  /** Lowest siblingRank among the child's links to any of the given parents. */
  rankAmong(childId: Id, parentIds: readonly Id[]): number | undefined {
    let best: number | undefined;
    for (const l of this.parentLinks(childId)) {
      if (l.siblingRank === undefined || !parentIds.includes(l.parentId)) continue;
      if (best === undefined || l.siblingRank < best) best = l.siblingRank;
    }
    return best;
  }

  /** Couple order for pedigrees: male, female, other, unknown, then id. */
  compareCouple(a: Id, b: Id): number {
    const sa = SEX_ORDER[this.g.person(a)?.sex ?? 'unknown'] ?? 3;
    const sb = SEX_ORDER[this.g.person(b)?.sex ?? 'unknown'] ?? 3;
    return sa - sb || cmpStr(a, b);
  }
}
