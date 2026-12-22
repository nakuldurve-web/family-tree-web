/**
 * Changing the order of brothers and sisters (left to right in the tree) by hand. A family is
 * the children who share exactly the same recorded parents; its order is kept as the sibling
 * ranks of every one of those parents, so it holds in every branch the family is drawn in.
 */
import { createGraph, sortByBirthOrder, type Id, type OpBody, type ParentLink, type TreeGraph, type TreeState } from '@ft/core';

export interface SiblingFamily {
  key: string;
  parentIds: Id[];
  /** In the order the tree draws them. */
  childIds: Id[];
  /** 1 for the children of the oldest known couple, and so on down. */
  generation: number;
}

const live = <T extends { deletedAt?: number }>(r: T | undefined): r is T => r !== undefined && r.deletedAt === undefined;

function linksByChild(state: TreeState): Map<Id, ParentLink[]> {
  const out = new Map<Id, ParentLink[]>();
  for (const l of Object.values(state.parentLinks)) {
    if (!live(l) || !live(state.persons[l.childId]) || !live(state.persons[l.parentId])) continue;
    const cur = out.get(l.childId);
    if (cur) cur.push(l);
    else out.set(l.childId, [l]);
  }
  return out;
}

/** Eldest first as the tree sorts them: the lowest rank under these parents, else the birth date. */
function inTreeOrder(graph: TreeGraph, links: Map<Id, ParentLink[]>, parentIds: readonly Id[], childIds: readonly Id[]): Id[] {
  return sortByBirthOrder(childIds, (id) => {
    const ranks = (links.get(id) ?? []).filter((l) => parentIds.includes(l.parentId) && l.siblingRank !== undefined).map((l) => l.siblingRank as number);
    return { id, rank: ranks.length ? Math.min(...ranks) : undefined, birth: graph.birthInterval(id)?.lo };
  });
}

/** Every family with at least two children, oldest generation first. */
export function siblingFamilies(state: TreeState): SiblingFamily[] {
  const links = linksByChild(state);
  const groups = new Map<string, { parentIds: Id[]; childIds: Id[] }>();
  for (const [childId, ls] of links) {
    const parentIds = [...new Set(ls.map((l) => l.parentId))].sort();
    const key = parentIds.join(' ');
    const g = groups.get(key);
    if (g) g.childIds.push(childId);
    else groups.set(key, { parentIds, childIds: [childId] });
  }
  // How many generations of ancestors are recorded above a person (a loop in bad data counts as none).
  const depths = new Map<Id, number>();
  const depth = (id: Id): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    depths.set(id, 0);
    const d = Math.max(0, ...(links.get(id) ?? []).map((l) => 1 + depth(l.parentId)));
    depths.set(id, d);
    return d;
  };
  const graph = createGraph(state);
  return [...groups]
    .filter(([, g]) => g.childIds.length > 1)
    .map(([key, g]) => ({ key, parentIds: g.parentIds, childIds: inTreeOrder(graph, links, g.parentIds, g.childIds), generation: depth(g.childIds[0] as Id) }))
    .sort((a, b) => a.generation - b.generation || (a.key < b.key ? -1 : 1));
}

/** The family a person grew up in, when they have brothers or sisters there. */
export function familyOf(state: TreeState, personId: Id): SiblingFamily | null {
  return siblingFamilies(state).find((f) => f.childIds.includes(personId)) ?? null;
}

/**
 * Puts a family's children in `order`, under every parent they share. Children a parent has
 * with someone else keep their place among them. Null when it is their order already.
 */
export function siblingOrderOp(state: TreeState, family: SiblingFamily, order: readonly Id[]): OpBody | null {
  const links = linksByChild(state);
  const wanted = order.filter((id) => family.parentIds.every((p) => links.get(id)?.some((l) => l.parentId === p)));
  if (wanted.length < 2) return null;
  const graph = createGraph(state);
  const now = inTreeOrder(graph, links, family.parentIds, wanted);
  if (now.every((id, i) => id === wanted[i])) return null;
  const ops = family.parentIds.map((parentId): OpBody => {
    // Half brothers and sisters without a rank stay without: nobody said where they belong.
    const all = [...links].filter(([id, ls]) => ls.some((l) => l.parentId === parentId && (l.siblingRank !== undefined || wanted.includes(id)))).map(([id]) => id);
    const queue = [...wanted];
    const childIds = inTreeOrder(graph, links, [parentId], all).map((id) => (wanted.includes(id) ? (queue.shift() as Id) : id));
    return { type: 'siblings.reorder', parentId, childIds };
  });
  return ops.length === 1 ? (ops[0] as OpBody) : { type: 'batch', ops };
}
