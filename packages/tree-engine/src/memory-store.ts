import type { SeqOp, TreeState } from '@ft/core';
import type { CommitInput, CommitRecord, OutcomeRecord, Today, TreeEngineOptions, TreeLoaderPort, TreeStorePort } from './types';
import { COLLECTIONS, KIND_COLLECTION, type CollKey } from './internal/changes';

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * An in-memory TreeStorePort and TreeLoaderPort that keeps what a real host
 * would persist, as JSON copies (never the engine's own objects): every record
 * by collection and id (updated from each commit's changes), the settings, every
 * commit record and every outcome. It is what the reference server runs on, and
 * a model for a Durable Object's SQLite schema: `engineOptions()` shows what a
 * host loads to rebuild an engine after eviction.
 */
export class MemoryTreeStore implements TreeStorePort, TreeLoaderPort {
  private readonly records = new Map<CollKey, Map<string, unknown>>();
  private settings: TreeState['settings'];
  private readonly commitLog: CommitRecord[] = [];
  /** Every outcome stored, by opId (JSON copies). */
  readonly outcomes = new Map<string, OutcomeRecord>();
  private head: number;
  private headDayValue: Today | undefined;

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
    this.outcomes.set(opId, copy(record));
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

  /** The stored state, rebuilt from the records alone (a fresh copy). */
  state(): TreeState {
    const out: Record<string, unknown> = { settings: copy(this.settings) };
    for (const [coll] of COLLECTIONS) out[coll] = copy(Object.fromEntries(this.records.get(coll) ?? []));
    return out as unknown as TreeState;
  }

  /** Every log entry stored, in seq order (copies). */
  log(): SeqOp[] {
    return this.commitLog.map((c) => copy(c.entry));
  }

  /**
   * What a host passes to `new TreeEngine` after eviction: the state, the head,
   * every outcome and the last `window` commit records (add `loader: store` for
   * lazy access to older commits and outcomes).
   */
  engineOptions(window = 1000): Pick<TreeEngineOptions, 'state' | 'seq' | 'outcomes' | 'history' | 'headDay'> {
    return {
      state: this.state(),
      seq: this.head,
      outcomes: [...this.outcomes].map(([id, r]) => [id, copy(r)] as const),
      history: window > 0 ? this.commitLog.slice(-window).map(copy) : [],
      ...(this.headDayValue ? { headDay: { ...this.headDayValue } } : {}),
    };
  }
}
