/**
 * Copy-on-write working copy of a TreeState used while applying ops.
 *
 * The input state is never mutated: a collection is shallow-copied the first
 * time it is written, and records are always replaced, never edited in place.
 * Untouched collections are shared with the input (structural sharing).
 * Secondary indexes are built lazily on first lookup and kept up to date on
 * every write, so long batches stay roughly linear.
 */
import type { TreeSettings, TreeState } from '../model';
import { ALL_COLLECTIONS, hasOwn, strings, type CollKey, type Rec } from './collections';
import { isObj } from './guards';

type KeyFn = (r: Record<string, unknown>) => Array<string | undefined>;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const onlyIds = (v: unknown): string[] => (isObj(v) && Array.isArray(v.only) ? strings(v.only) : []);

const INDEXES = {
  linkChild: { coll: 'parentLinks', keys: (r) => [str(r.childId)] },
  linkParent: { coll: 'parentLinks', keys: (r) => [str(r.parentId)] },
  linkUnion: { coll: 'parentLinks', keys: (r) => [str(r.unionId)] },
  nameP: { coll: 'names', keys: (r) => [str(r.personId)] },
  nameVariant: { coll: 'names', keys: (r) => [str(r.variantOf)] },
  attrP: { coll: 'attributes', keys: (r) => [str(r.personId)] },
  eventP: { coll: 'events', keys: (r) => [str(r.personId)] },
  eventU: { coll: 'events', keys: (r) => [str(r.unionId)] },
  eventPlace: { coll: 'events', keys: (r) => [str(r.placeId)] },
  unionPartner: { coll: 'unions', keys: (r) => strings(r.partners) },
  tieP: { coll: 'ties', keys: (r) => [str(r.fromId), str(r.toId)] },
  noteP: { coll: 'notes', keys: (r) => [str(r.personId)] },
  noteOnly: { coll: 'notes', keys: (r) => onlyIds(r.audience) },
  mediaP: { coll: 'media', keys: (r) => strings(r.personIds) },
  mediaOnly: { coll: 'media', keys: (r) => onlyIds(r.audience) },
  personGuardian: { coll: 'persons', keys: (r) => strings(r.managedBy) },
  personClaim: { coll: 'persons', keys: (r) => [str(r.claimedBy)] },
  personOnly: {
    coll: 'persons',
    keys: (r) => (isObj(r.privacy) ? Object.values(r.privacy).flatMap(onlyIds) : []),
  },
  /** What users call one person. Not a reference to keep whole: a deleted person's word waits for them to be restored. */
  termP: { coll: 'termOverrides', keys: (r) => [str(r.personId)] },
  claimP: { coll: 'claims', keys: (r) => [str(r.personId)] },
  claimU: { coll: 'claims', keys: (r) => [str(r.userId)] },
  memberP: { coll: 'members', keys: (r) => [str(r.personId)] },
} satisfies Record<string, { coll: CollKey; keys: KeyFn }>;

export type IndexName = keyof typeof INDEXES;
const INDEX_ENTRIES = Object.entries(INDEXES) as Array<[IndexName, { coll: CollKey; keys: KeyFn }]>;

function keysOf(fn: KeyFn, rec: unknown): string[] {
  if (!isObj(rec)) return [];
  return [...new Set(fn(rec).filter((k): k is string => k !== undefined))];
}

export class Draft {
  private readonly base: TreeState;
  private readonly copies: Partial<Record<CollKey, Record<string, unknown>>> = {};
  private settingsValue: TreeSettings;
  private readonly indexes = new Map<IndexName, Map<string, Set<string>>>();
  /** Records written since the last validation pass (entity/governance collections). */
  touched: Array<{ coll: CollKey; id: string }> = [];
  /** The version of each touched record before its first write since the last validation pass. */
  private readonly prev = new Map<string, unknown>();
  settingsTouched = false;
  private changed = false;

  constructor(base: TreeState) {
    this.base = base;
    this.settingsValue = base.settings;
  }

  get settings(): TreeSettings {
    return this.settingsValue;
  }

  setSettings(s: TreeSettings): void {
    this.settingsValue = s;
    this.settingsTouched = true;
    this.changed = true;
  }

  private raw(c: CollKey): Record<string, unknown> {
    return this.copies[c] ?? ((this.base[c] as Record<string, unknown> | undefined) ?? {});
  }

  /** The current collection (read-only by convention). */
  coll<C extends CollKey>(c: C): TreeState[C] {
    return this.raw(c) as TreeState[C];
  }

  /** The record, or undefined when absent or not an object (corrupt input is treated as missing). */
  get<C extends CollKey>(c: C, id: string): Rec<C> | undefined {
    const col = this.raw(c);
    const r = hasOwn(col, id) ? col[id] : undefined;
    return isObj(r) ? (r as unknown as Rec<C>) : undefined;
  }

  /** Untyped read for handlers that dispatch on a runtime entity kind. */
  getRaw(c: CollKey, id: string): Record<string, unknown> | undefined {
    const col = this.raw(c);
    const r = hasOwn(col, id) ? col[id] : undefined;
    return isObj(r) ? r : undefined;
  }

  set<C extends CollKey>(c: C, id: string, rec: Rec<C>): void {
    this.setRaw(c, id, rec);
  }

  /** Untyped write; the record is validated by the caller's invariant pass. */
  setRaw(c: CollKey, id: string, rec: unknown): void {
    let col = this.copies[c];
    if (!col) {
      col = { ...this.raw(c) };
      this.copies[c] = col;
    }
    const old = hasOwn(col, id) ? col[id] : undefined;
    this.reindex(c, id, old, rec);
    const key = `${c}\u0000${id}`;
    if (!this.prev.has(key)) this.prev.set(key, old);
    col[id] = rec;
    this.touched.push({ coll: c, id });
    this.changed = true;
  }

  /** Removes a record outright (no tombstone). Not recorded as touched: there is nothing left to check. */
  remove(c: CollKey, id: string): void {
    const cur = this.raw(c);
    if (!hasOwn(cur, id)) return;
    let col = this.copies[c];
    if (!col) {
      col = { ...cur };
      this.copies[c] = col;
    }
    this.reindex(c, id, col[id], undefined);
    delete col[id];
    this.changed = true;
  }

  /** The record as it was before the writes since the last validation pass (undefined when new). */
  previous(c: CollKey, id: string): unknown {
    const key = `${c}\u0000${id}`;
    return this.prev.has(key) ? this.prev.get(key) : this.getRaw(c, id);
  }

  /** Starts a new validation pass. */
  clearTouched(): void {
    this.touched = [];
    this.prev.clear();
    this.settingsTouched = false;
  }

  private reindex(c: CollKey, id: string, old: unknown, rec: unknown): void {
    for (const [name, def] of INDEX_ENTRIES) {
      if (def.coll !== c) continue;
      const idx = this.indexes.get(name);
      if (!idx) continue;
      for (const k of keysOf(def.keys, old)) idx.get(k)?.delete(id);
      for (const k of keysOf(def.keys, rec)) {
        let s = idx.get(k);
        if (!s) idx.set(k, (s = new Set()));
        s.add(id);
      }
    }
  }

  private index(name: IndexName): Map<string, Set<string>> {
    let idx = this.indexes.get(name);
    if (idx) return idx;
    idx = new Map();
    const def = INDEXES[name] as { coll: CollKey; keys: KeyFn };
    for (const [id, rec] of Object.entries(this.raw(def.coll))) {
      for (const k of keysOf(def.keys, rec)) {
        let s = idx.get(k);
        if (!s) idx.set(k, (s = new Set()));
        s.add(id);
      }
    }
    this.indexes.set(name, idx);
    return idx;
  }

  /** Ids of records (deleted ones included) whose indexed field(s) contain `key`, sorted. */
  lookup(name: IndexName, key: string): string[] {
    const s = this.index(name).get(key);
    return s ? [...s].sort() : [];
  }

  /** Records for `lookup`, in id order. */
  records<C extends CollKey>(name: IndexName & keyof typeof INDEXES, c: C, key: string): Array<Rec<C>> {
    const out: Array<Rec<C>> = [];
    for (const id of this.lookup(name, key)) {
      const r = this.get(c, id);
      if (r !== undefined) out.push(r);
    }
    return out;
  }

  finish(): TreeState {
    if (!this.changed) return this.base;
    const next: Record<string, unknown> = { ...this.base, settings: this.settingsValue };
    for (const c of ALL_COLLECTIONS) {
      const col = this.copies[c];
      if (col) next[c] = col;
    }
    return next as unknown as TreeState;
  }
}
