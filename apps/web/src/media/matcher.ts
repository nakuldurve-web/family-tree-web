/**
 * Finding, in a tree that was imported earlier, the people the old family
 * site's photos belong to. The spreadsheet is read again and converted with
 * the same importer, which makes new ids; each photo's person there is
 * compared with the people of the tree by
 * - names: given names must agree (in any script both have), and the other
 *   name words count too (surnames and fathers' names are shared by siblings,
 *   so they only help);
 * - parents' and spouses' names, the same way;
 * - sex: when both are known and differ, never the same person.
 * A best candidate that is clearly ahead, and that no other photo's person also
 * picks, is a confident match; everything else goes to a review list with the
 * likely candidates first. Pure: names never leave the device.
 */
import type { Id, TreeState } from '@ft/core';

export interface Candidate {
  personId: Id;
  /** 0..1. */
  score: number;
}

export type MatchStatus = 'matched' | 'ambiguous' | 'missing';

export interface PersonMatch {
  /** The person in the re-read spreadsheet. */
  legacyId: Id;
  status: MatchStatus;
  /** The chosen person in the tree, for a confident match. */
  personId?: Id;
  /** Likely people in the tree, best first (at most MAX_CANDIDATES). */
  candidates: Candidate[];
}

export const MATCH_SCORE = 0.8;
export const MATCH_MARGIN = 0.15;
export const MAX_CANDIDATES = 5;

/** Words of a name for comparing: Unicode-normalised, lower case, without punctuation. */
export function nameWords(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

interface Sig {
  given: Set<string>;
  all: Set<string>;
  sex: string;
}

function signature(state: TreeState, pid: Id, names: Map<Id, Array<{ type: string; value: string }[]>>): Sig {
  const given = new Set<string>();
  const all = new Set<string>();
  for (const parts of names.get(pid) ?? []) {
    for (const part of parts) {
      for (const w of nameWords(part.value)) {
        all.add(w);
        if (part.type === 'given' || part.type === 'nickname') given.add(w);
      }
    }
  }
  return { given, all, sex: state.persons[pid]?.sex ?? 'unknown' };
}

function namesByPerson(state: TreeState): Map<Id, Array<{ type: string; value: string }[]>> {
  const out = new Map<Id, Array<{ type: string; value: string }[]>>();
  for (const n of Object.values(state.names)) {
    if (n.deletedAt !== undefined) continue;
    const list = out.get(n.personId);
    if (list) list.push(n.parts);
    else out.set(n.personId, [n.parts]);
  }
  return out;
}

const overlap = (a: Set<string>, b: Set<string>): number => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
};

/** How alike two people's names are, 0..1: given names first, other words after. */
export function nameScore(a: Sig, b: Sig): number {
  if (a.all.size === 0 || b.all.size === 0) return 0;
  const givenMatch = a.given.size > 0 && b.given.size > 0 ? (overlap(a.given, b.given) > 0 ? 1 : 0) : overlap(a.all, b.all) > 0 ? 0.5 : 0;
  const union = a.all.size + b.all.size - overlap(a.all, b.all);
  const jaccard = union === 0 ? 0 : overlap(a.all, b.all) / union;
  return 0.6 * givenMatch + 0.4 * jaccard;
}

interface Side {
  state: TreeState;
  sigs: Map<Id, Sig>;
  parents: Map<Id, Id[]>;
  spouses: Map<Id, Id[]>;
}

function side(state: TreeState): Side {
  const names = namesByPerson(state);
  const sigs = new Map<Id, Sig>();
  for (const p of Object.values(state.persons)) if (p.deletedAt === undefined && !p.placeholder) sigs.set(p.id, signature(state, p.id, names));
  const parents = new Map<Id, Id[]>();
  for (const l of Object.values(state.parentLinks)) {
    if (l.deletedAt !== undefined) continue;
    parents.set(l.childId, [...(parents.get(l.childId) ?? []), l.parentId]);
  }
  const spouses = new Map<Id, Id[]>();
  for (const u of Object.values(state.unions)) {
    if (u.deletedAt !== undefined) continue;
    const [a, b] = u.partners;
    spouses.set(a, [...(spouses.get(a) ?? []), b]);
    spouses.set(b, [...(spouses.get(b) ?? []), a]);
  }
  return { state, sigs, parents, spouses };
}

/** How well relatives agree: each of A's relatives against B's best; null when neither has any. */
function relativesScore(a: Side, aIds: Id[], b: Side, bIds: Id[]): number | null {
  const as = aIds.map((id) => a.sigs.get(id)).filter((s): s is Sig => !!s);
  const bs = bIds.map((id) => b.sigs.get(id)).filter((s): s is Sig => !!s);
  if (as.length === 0 && bs.length === 0) return null;
  if (as.length === 0 || bs.length === 0) return 0.4;
  let total = 0;
  for (const x of as) total += Math.max(...bs.map((y) => nameScore(x, y)));
  return total / as.length;
}

function score(l: Side, lid: Id, c: Side, cid: Id): number {
  const ls = l.sigs.get(lid);
  const cs = c.sigs.get(cid);
  if (!ls || !cs) return 0;
  if (ls.sex !== 'unknown' && cs.sex !== 'unknown' && ls.sex !== cs.sex) return 0;
  const name = nameScore(ls, cs);
  const parts: Array<[number | null, number]> = [
    [name, 0.6],
    [relativesScore(l, l.parents.get(lid) ?? [], c, c.parents.get(cid) ?? []), 0.25],
    [relativesScore(l, l.spouses.get(lid) ?? [], c, c.spouses.get(cid) ?? []), 0.15],
  ];
  let sum = 0;
  let weight = 0;
  for (const [v, w] of parts) {
    if (v === null) continue;
    sum += v * w;
    weight += w;
  }
  return weight === 0 ? 0 : sum / weight;
}

/**
 * Matches each of `legacyIds` (people of the re-read spreadsheet `legacy`) to a
 * person of `tree` (see the module doc).
 */
export function matchPeople(legacy: TreeState, tree: TreeState, legacyIds: readonly Id[]): PersonMatch[] {
  const l = side(legacy);
  const c = side(tree);
  const treeIds = [...c.sigs.keys()];
  const results: PersonMatch[] = [];
  for (const lid of [...new Set(legacyIds)]) {
    const ls = l.sigs.get(lid);
    if (!ls) {
      results.push({ legacyId: lid, status: 'missing', candidates: [] });
      continue;
    }
    const scored: Candidate[] = [];
    for (const cid of treeIds) {
      const cs = c.sigs.get(cid) as Sig;
      // Cheap filter first: some name word in common.
      if (overlap(ls.all, cs.all) === 0) continue;
      const s = score(l, lid, c, cid);
      if (s >= 0.35) scored.push({ personId: cid, score: Math.round(s * 1000) / 1000 });
    }
    scored.sort((a, b) => b.score - a.score || (a.personId < b.personId ? -1 : 1));
    const best = scored[0];
    const second = scored[1];
    const confident = !!best && best.score >= MATCH_SCORE && (!second || best.score - second.score >= MATCH_MARGIN);
    results.push({
      legacyId: lid,
      status: confident ? 'matched' : scored.length > 0 ? 'ambiguous' : 'missing',
      ...(confident && best ? { personId: best.personId } : {}),
      candidates: scored.slice(0, MAX_CANDIDATES),
    });
  }
  // One to one: two photos' people confidently matched to the same person need a look.
  const taken = new Map<Id, PersonMatch[]>();
  for (const r of results) if (r.personId) taken.set(r.personId, [...(taken.get(r.personId) ?? []), r]);
  for (const list of taken.values()) {
    if (list.length < 2) continue;
    for (const r of list) {
      r.status = 'ambiguous';
      delete r.personId;
    }
  }
  return results;
}

/** A person's name as the spreadsheet had it (for the review list): their first name record's words. */
export function legacyLabel(legacy: TreeState, legacyId: Id): string {
  const names = Object.values(legacy.names).filter((n) => n.personId === legacyId && n.deletedAt === undefined);
  names.sort((a, b) => Number(b.primary) - Number(a.primary) || (a.script === 'Latn' ? -1 : 1));
  return names[0]?.parts.map((p) => p.value).join(' ') ?? '';
}
