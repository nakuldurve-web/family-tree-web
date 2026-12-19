import type { TreeSettings, TreeState } from '@ft/core';
import type { CommitRecord, RecordChange, RecordKind, Today, TreeRecord } from '../types';

export type CollKey = Exclude<keyof TreeState, 'settings'>;

/** Every keyed collection of a TreeState with the record kind it holds. */
export const COLLECTIONS: ReadonlyArray<readonly [CollKey, RecordKind]> = [
  ['persons', 'person'],
  ['names', 'name'],
  ['parentLinks', 'parentLink'],
  ['unions', 'union'],
  ['ties', 'tie'],
  ['events', 'event'],
  ['attributes', 'attribute'],
  ['places', 'place'],
  ['media', 'media'],
  ['notes', 'note'],
  ['termOverrides', 'termOverride'],
  ['members', 'member'],
  ['claims', 'claim'],
  ['suggestions', 'suggestion'],
];

export const KIND_COLLECTION: Readonly<Record<RecordKind, CollKey>> = Object.fromEntries(COLLECTIONS.map(([c, k]) => [k, c])) as Record<RecordKind, CollKey>;

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

export interface StateDiff {
  changes: RecordChange[];
  settings?: { value: TreeSettings; previous: TreeSettings };
}

/**
 * The records that differ between two states, by identity: core's applyOp
 * replaces every record it writes and shares the rest (and whole collections it
 * did not touch), so only replaced records are reported, without deep compares.
 */
export function diffStates(before: TreeState, after: TreeState): StateDiff {
  const changes: RecordChange[] = [];
  if (before === after) return { changes };
  for (const [coll, entity] of COLLECTIONS) {
    const b = before[coll] as Record<string, TreeRecord>;
    const a = after[coll] as Record<string, TreeRecord>;
    if (a === b) continue;
    for (const id of Object.keys(a)) {
      const prev = hasOwn(b, id) ? b[id] : undefined;
      const next = a[id];
      if (next !== prev) changes.push({ entity, id, value: next ?? null, previous: prev ?? null });
    }
    for (const id of Object.keys(b)) {
      if (!hasOwn(a, id)) changes.push({ entity, id, value: null, previous: b[id] ?? null });
    }
  }
  const out: StateDiff = { changes };
  if (before.settings !== after.settings) out.settings = { value: after.settings, previous: before.settings };
  return out;
}

/**
 * The state with the commit's records set to one side of each change: 'previous'
 * rewinds the commit (state at seq → state at seq − 1), 'value' replays it.
 * Collections the commit did not touch are shared.
 */
export function applyImages(state: TreeState, commit: Pick<CommitRecord, 'changes' | 'settings'>, side: 'previous' | 'value'): TreeState {
  if (commit.changes.length === 0 && !commit.settings) return state;
  const next: Record<string, unknown> = { ...state };
  const copied = new Set<CollKey>();
  for (const ch of commit.changes) {
    const coll = KIND_COLLECTION[ch.entity];
    if (!coll) continue;
    if (!copied.has(coll)) {
      next[coll] = { ...(state[coll] as Record<string, unknown>) };
      copied.add(coll);
    }
    const target = next[coll] as Record<string, unknown>;
    const image = ch[side];
    if (image === null) delete target[ch.id];
    else target[ch.id] = image;
  }
  if (commit.settings) next.settings = commit.settings[side];
  return next as unknown as TreeState;
}

/** Keys of the records (and settings) a commit changed, as used for undo conflicts. */
export function commitKeys(commit: Pick<CommitRecord, 'changes' | 'settings'>): Set<string> {
  const keys = new Set<string>();
  for (const ch of commit.changes) keys.add(`${ch.entity}\u0000${ch.id}`);
  if (commit.settings) keys.add('settings');
  return keys;
}

export function dayKey(d: Today): string {
  return `${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

export function parseDayKey(s: unknown): Today | undefined {
  if (typeof s !== 'string') return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return undefined;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

export const sameDay = (a: Today | undefined, b: Today | undefined): boolean =>
  a !== undefined && b !== undefined && a.year === b.year && a.month === b.month && a.day === b.day;
