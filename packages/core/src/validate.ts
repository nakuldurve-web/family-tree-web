import type { Id, TreeState } from './model';
import { ALL_COLLECTIONS, ENTITY_COLLECTION, ENTITY_KINDS, isActive, valuesOf } from './internal/collections';
import {
  claimChecks,
  memberChecks,
  ownerChecks,
  personClaimChecks,
  recordChecks,
  settingsChecks,
  suggestionChecks,
  uniquenessChecks,
  type Violation,
} from './internal/checks';
import { Draft } from './internal/draft';
import { isObj } from './internal/guards';

export interface StateIssue {
  code: string;
  message: string;
  ids: Id[];
}

/**
 * Full integrity check: every invariant applyOp enforces, plus dangling
 * references in deleted records, orphan names/events and governance mirrors
 * (claims ↔ Person.claimedBy ↔ Member.personId). Never throws.
 */
export function validateState(state: TreeState): StateIssue[] {
  if (!isObj(state)) return [{ code: 'invalid-state', message: 'state must be an object', ids: [] }];
  const issues: StateIssue[] = [];
  const seen = new Set<string>();
  const add = (v: Violation): void => {
    const key = `${v.issue}|${v.ids.join(',')}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ code: v.issue, message: v.message, ids: v.ids });
  };
  for (const c of ALL_COLLECTIONS) {
    if (!isObj((state as unknown as Record<string, unknown>)[c])) {
      issues.push({ code: 'invalid-state', message: `state.${c} must be an object`, ids: [] });
    }
  }
  const d = new Draft(state);

  for (const kind of ENTITY_KINDS) {
    for (const [key, rec] of Object.entries(d.coll(ENTITY_COLLECTION[kind]))) {
      const vs = recordChecks(d, kind, key, rec);
      vs.forEach(add);
      if (vs.length === 0 && isObj(rec) && rec.deletedAt === undefined) {
        uniquenessChecks(d, kind, rec, { cycles: false }).forEach(add);
      }
    }
  }
  findCycles(d).forEach(add);

  const claimedPersons = new Set<Id>();
  for (const [key, m] of Object.entries(d.coll('members'))) {
    memberChecks(d, key, m).forEach(add);
    if (isObj(m) && typeof m.personId === 'string') claimedPersons.add(m.personId);
  }
  if (isObj(state.members)) ownerChecks(d).forEach(add);
  for (const p of valuesOf(d.coll('persons'))) {
    if (isObj(p) && typeof p.claimedBy === 'string' && typeof p.id === 'string') claimedPersons.add(p.id);
  }
  for (const pid of claimedPersons) personClaimChecks(d, pid).forEach(add);

  const pending = new Map<string, Id[]>();
  const approvedByUser = new Map<string, Id[]>();
  for (const [key, c] of Object.entries(d.coll('claims'))) {
    const vs = claimChecks(d, key, c);
    vs.forEach(add);
    if (!isObj(c) || vs.some((v) => v.issue === 'invalid-record')) continue;
    if (c.status === 'pending') {
      const k = `${String(c.personId)}\u0000${String(c.userId)}`;
      pending.set(k, [...(pending.get(k) ?? []), key]);
    } else if (c.status === 'approved') {
      const k = String(c.userId);
      approvedByUser.set(k, [...(approvedByUser.get(k) ?? []), key]);
    }
  }
  for (const ids of pending.values()) {
    if (ids.length > 1) add({ op: 'conflict', issue: 'duplicate-claim', message: 'more than one pending claim for the same person and user', ids: ids.sort() });
  }
  for (const [u, ids] of approvedByUser) {
    if (ids.length > 1) add({ op: 'conflict', issue: 'duplicate-claim', message: `user ${u} holds more than one approved claim`, ids: ids.sort() });
  }

  for (const [key, s] of Object.entries(d.coll('suggestions'))) suggestionChecks(key, s).forEach(add);
  settingsChecks(d).forEach(add);
  return issues;
}

/** Strongly connected components of the active child→parent graph (iterative Tarjan). */
function findCycles(d: Draft): Violation[] {
  const edges = new Map<Id, Id[]>();
  for (const l of valuesOf(d.coll('parentLinks'))) {
    if (!isObj(l) || !isActive(l) || typeof l.childId !== 'string' || typeof l.parentId !== 'string') continue;
    if (l.childId === l.parentId) continue;
    if (!isActive(d.get('persons', l.childId)) || !isActive(d.get('persons', l.parentId))) continue;
    edges.set(l.childId, [...(edges.get(l.childId) ?? []), l.parentId]);
  }
  const index = new Map<Id, number>();
  const low = new Map<Id, number>();
  const onStack = new Set<Id>();
  const stack: Id[] = [];
  const out: Violation[] = [];
  let counter = 0;
  for (const root of [...edges.keys()].sort()) {
    if (index.has(root)) continue;
    const work: Array<{ v: Id; i: number }> = [{ v: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1] as { v: Id; i: number };
      const next = edges.get(frame.v) ?? [];
      if (frame.i < next.length) {
        const w = next[frame.i++] as Id;
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter++);
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(frame.v, Math.min(low.get(frame.v) as number, index.get(w) as number));
        }
      } else {
        work.pop();
        const parent = work[work.length - 1];
        if (parent) low.set(parent.v, Math.min(low.get(parent.v) as number, low.get(frame.v) as number));
        if (low.get(frame.v) === index.get(frame.v)) {
          const comp: Id[] = [];
          let w: Id | undefined;
          do {
            w = stack.pop();
            if (w === undefined) break;
            onStack.delete(w);
            comp.push(w);
          } while (w !== frame.v);
          if (comp.length > 1) {
            comp.sort();
            out.push({ op: 'cycle', issue: 'cycle', message: `persons ${comp.join(', ')} are their own ancestors`, ids: comp });
          }
        }
      }
    }
  }
  return out;
}
