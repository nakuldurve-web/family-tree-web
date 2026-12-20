import type { SeqOp, TreeState, UserId } from '@ft/core';
import type { CommitInput, CommitRecord, OutcomeRecord, Today, TreeEngineOptions, TreeLoaderPort, TreeStorePort } from './types';
import { COLLECTIONS, KIND_COLLECTION, type CollKey } from './internal/changes';

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * An in-memory TreeStorePort and TreeLoaderPort that keeps what a real host
 * would persist, as JSON copies (never the engine's own objects): every record
 * by collection and id (updated from each commit's changes), the settings, every
 * commit record from the history floor on, the floor, and every outcome (rejections
 * capped per actor through pruneRejections). It is what the reference server runs
 * on, and a model for a Durable Object's SQLite schema: `engineOptions()` shows what
 * a host loads to rebuild an engine after eviction.
 */
export class MemoryTreeStore implements TreeStorePort, TreeLoaderPort {
  private readonly records = new Map<CollKey, Map<string, unknown>>();
  private settings: TreeState['settings'];
  private readonly commitLog: CommitRecord[] = [];
  /** Every outcome stored, by opId (JSON copies). */
  readonly outcomes = new Map<string, OutcomeRecord>();
  private head: number;
  private headDayValue: Today | undefined;
  private floor = 0;
  /** opIds of each actor's stored rejections, oldest first. */
  private readonly rejectionOrder = new Map<UserId, string[]>();

  /** `initial` is the state at `seq` (0 for a new tree); commits must continue from there. */
  constructor(initial: TreeState, seq = 0, headDay?: Today) {
    const state = copy(initial);
    for (const [coll] of COLLECTIONS) this.records.set(coll, new Map(Object.entries(state[coll] as Record<string, unknown>)));
    this.settings = state.settings;
    this.head = seq;
    this.headDayValue = headDay;
  }

  // ───────────── TreeStorePort ─────────────

  commit(c: CommitInput): void {
    if (c.entry.seq !== this.head + 1) throw new Error(`commit ${c.entry.seq} does not follow ${this.head}`);
    const record: CommitRecord = copy({ entry: c.entry, inverse: c.inverse, changes: c.changes, day: c.day, ...(c.settings ? { settings: c.settings } : {}) });
    for (const ch of record.changes) {
      const coll = this.records.get(KIND_COLLECTION[ch.entity]);
      if (!coll) throw new Error(`unknown record kind ${ch.entity}`);
      if (ch.value === null) coll.delete(ch.id);
      else coll.set(ch.id, ch.value);
    }
    if (record.settings) this.settings = record.settings.value;
    this.commitLog.push(record);
    for (const o of c.outcomes) this.outcomes.set(o.opId, copy(o.record));
    this.head = c.entry.seq;
    this.headDayValue = c.day;
  }

  recordOutcome(opId: string, record: OutcomeRecord): void {
    const prev = this.outcomes.get(opId);
    if (prev && prev.actor !== null && prev.outcome.kind === 'rejected') this.unlist(prev.actor, opId);
    this.outcomes.delete(opId);
    this.outcomes.set(opId, copy(record));
    if (record.actor !== null && record.outcome.kind === 'rejected') {
      const ids = this.rejectionOrder.get(record.actor) ?? [];
      ids.push(opId);
      this.rejectionOrder.set(record.actor, ids);
    }
  }

  /** Deletes `actor`'s stored rejections except the `keep` most recently recorded. */
  pruneRejections(actor: UserId, keep: number): void {
    const ids = this.rejectionOrder.get(actor);
    if (!ids) return;
    while (ids.length > keep) {
      const old = ids.shift() as string;
      const r = this.outcomes.get(old);
      if (r && r.actor === actor && r.outcome.kind === 'rejected') this.outcomes.delete(old);
    }
    if (ids.length === 0) this.rejectionOrder.delete(actor);
  }

  /** Drops the commit records below `floor` (keeping the one at it) and remembers the floor. */
  pruneHistory(floor: number): void {
    if (!Number.isSafeInteger(floor) || floor < 0 || floor > this.head) throw new RangeError(`history floor ${floor} is outside 0..${this.head}`);
    if (floor <= this.floor) return;
    const drop = this.commitLog.findIndex((c) => c.entry.seq >= floor);
    this.commitLog.splice(0, drop < 0 ? this.commitLog.length : drop);
    this.floor = floor;
  }

  private unlist(actor: UserId, opId: string): void {
    const ids = this.rejectionOrder.get(actor);
    const i = ids ? ids.indexOf(opId) : -1;
    if (ids && i >= 0) ids.splice(i, 1);
  }

  // ───────────── TreeLoaderPort ─────────────

  outcome(opId: string): OutcomeRecord | undefined {
    const r = this.outcomes.get(opId);
    return r && copy(r);
  }

  commits(afterSeq: number, toSeq: number): CommitRecord[] | undefined {
    const first = this.commitLog[0]?.entry.seq ?? this.head + 1;
    if (afterSeq + 1 < first || toSeq > this.head || afterSeq > toSeq) return undefined;
    return this.commitLog.slice(afterSeq + 1 - first, toSeq + 1 - first).map(copy);
  }

  // ───────────── inspection / rebuild ─────────────

  get seq(): number {
    return this.head;
  }

  /** The history floor last passed to pruneHistory (0 before). */
  get historyFloor(): number {
    return this.floor;
  }

  /** The stored state, rebuilt from the records alone (a fresh copy). */
  state(): TreeState {
    const out: Record<string, unknown> = { settings: copy(this.settings) };
    for (const [coll] of COLLECTIONS) out[coll] = copy(Object.fromEntries(this.records.get(coll) ?? []));
    return out as unknown as TreeState;
  }

  /** Every log entry stored (from the history floor on), in seq order (copies). */
  log(): SeqOp[] {
    return this.commitLog.map((c) => copy(c.entry));
  }

  /**
   * What a host passes to `new TreeEngine` after eviction: the state, the head,
   * every outcome (in the order recorded), the last `window` commit records and
   * the history floor (add `loader: store` for lazy access to older commits and outcomes).
   */
  engineOptions(window = 1000): Pick<TreeEngineOptions, 'state' | 'seq' | 'outcomes' | 'history' | 'headDay' | 'historyFloor'> {
    return {
      state: this.state(),
      seq: this.head,
      outcomes: [...this.outcomes].map(([id, r]) => [id, copy(r)] as const),
      history: window > 0 ? this.commitLog.slice(-window).map(copy) : [],
      ...(this.headDayValue ? { headDay: { ...this.headDayValue } } : {}),
      ...(this.floor > 0 ? { historyFloor: this.floor } : {}),
    };
  }
}
