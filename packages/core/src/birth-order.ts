/**
 * The order brothers and sisters are listed and drawn in, eldest first.
 *
 * Children with a sibling rank keep the family's own order. A child without one (added
 * later, say) goes by birth date: before the first sibling known to be born later. With
 * neither a rank nor a date a child comes last. Ties go by id, so the order is stable.
 */
import type { Id } from './model';

export interface SiblingKey {
  id: Id;
  /** ParentLink.siblingRank. */
  rank: number | undefined;
  /** Earliest possible birth day (any increasing number), undefined when unknown. */
  birth: number | undefined;
}

export function sortByBirthOrder<T>(items: readonly T[], key: (item: T) => SiblingKey): T[] {
  const all = items.map((item) => ({ item, ...key(item) }));
  const byBirth = (a: SiblingKey, b: SiblingKey): number => {
    const x = a.birth ?? Infinity;
    const y = b.birth ?? Infinity;
    return x !== y ? (x < y ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  const out = all.filter((x) => x.rank !== undefined).sort((a, b) => (a.rank as number) - (b.rank as number) || byBirth(a, b));
  for (const x of all.filter((y) => y.rank === undefined).sort(byBirth)) {
    const { birth } = x;
    const at = birth === undefined ? -1 : out.findIndex((y) => y.birth !== undefined && y.birth > birth);
    if (at < 0) out.push(x);
    else out.splice(at, 0, x);
  }
  return out.map((x) => x.item);
}
