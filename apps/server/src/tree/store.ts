/**
 * The TreeDO's SQLite storage: the engine's TreeStorePort and TreeLoaderPort.
 *
 * Tables (all in the Durable Object's own SQLite database):
 * - meta: one row (id = 1): tree id, head seq and its projection day, the
 *   settings, the plan limits, the daily alarm time and the status
 *   ('active', or 'deleting' while a deletion is being finished);
 * - records: every record of the state, one row per (kind, id), as JSON. A
 *   record over MAX_RECORD_BYTES is refused (Durable Object rows are limited to
 *   2 MB), with a clear error;
 * - commits: every commit record (entry, inverse, changes, settings, day) by
 *   seq, with its op id (unique), actor and source. One larger than
 *   COMMIT_PART_CHARS is split across commit_parts rows;
 * - outcomes: the outcome stored under each op id (applied, suggested,
 *   rejected), with its actor, whether it is a rejection and when it was
 *   stored, so rejections can be capped per actor (pruneRejections);
 * - outbox: D1 mirror writes still to be made (see mirror.ts), written in the
 *   same transaction as the commit that caused them;
 * - media_uploads, media_purged, media_deletions: media upload bookkeeping
 *   (see media-store.ts), updated in the transaction of the commit that
 *   creates, deletes, restores or removes a record;
 * - member_removals: when (server clock) each member who is currently
 *   removed was removed, written in the commit's transaction; an invite made
 *   before that time cannot bring them back (TreeDO.acceptInvite);
 * - departed_users: accounts that were deleted (TreeDO.removeUser). Their
 *   member records and claims are frozen: only the server may change them
 *   (tree/policy.ts), so no undo or client op can bring back what the
 *   deletion erased.
 *
 * History: commits below the history floor (meta.history_floor, moved by
 * TreeEngine.pruneHistory: the free plan keeps 30 days) are deleted; their
 * outcomes stay, so resends still get their answers.
 *
 * Every write of a commit happens in one transactionSync: either all of it is
 * stored or none (and the engine then keeps its previous state).
 */
import type { ParentLink, TreeSettings, TreeState } from '@ft/core';
import type {
  CommitInput,
  CommitRecord,
  CommitSource,
  OutcomeRecord,
  RecordKind,
  Today,
  TreeLoaderPort,
  TreeStorePort,
} from '@ft/tree-engine';
import type { BackupServerRecords } from './backup';
import { allUploads, insertUpload, MEDIA_SCHEMA, mediaCommitHook } from './media-store';
import { mirrorPayloadOf, type MirrorPayload } from './mirror';
import type { PlanLimits } from './types';

/** Durable Object SQLite: largest row (bytes). */
const MAX_ROW_BYTES = 2_000_000;

/** Largest record JSON stored (UTF-8 bytes): a row also holds the kind and the id. */
export const MAX_RECORD_BYTES = MAX_ROW_BYTES - 1024;

/**
 * Commit JSON longer than this many UTF-16 code units is split across rows. A
 * code unit is at most 3 UTF-8 bytes, so a part stays well under the row limit.
 */
export const COMMIT_PART_CHARS = 500_000;

/** Commit records a rebuilt engine gets in memory; older ones are read on demand. */
export const WAKE_HISTORY = 32;

/**
 * Most commit JSON (code units) one loader read returns. A longer range is
 * reported unavailable, so the engine falls back to a snapshot instead of
 * holding hundreds of megabytes of history in memory.
 */
export const LOADER_BUDGET_CHARS = 24_000_000;

/** Every keyed collection of a TreeState, by the record kind it holds. */
const KIND_COLLECTION = {
  person: 'persons',
  name: 'names',
  parentLink: 'parentLinks',
  union: 'unions',
  tie: 'ties',
  event: 'events',
  attribute: 'attributes',
  place: 'places',
  media: 'media',
  note: 'notes',
  termOverride: 'termOverrides',
  member: 'members',
  claim: 'claims',
  suggestion: 'suggestions',
} as const satisfies Record<RecordKind, Exclude<keyof TreeState, 'settings'>>;

type Collection = (typeof KIND_COLLECTION)[RecordKind];
// Compile-time check that every collection of a TreeState has a kind.
type MissingCollection = Exclude<Exclude<keyof TreeState, 'settings'>, Collection>;
const _everyCollection: [MissingCollection] extends [never] ? true : MissingCollection = true;
void _everyCollection;

const isActiveMember = (m: unknown): boolean => typeof m === 'object' && m !== null && (m as { removedAt?: unknown }).removedAt === undefined;

const isKind = (k: string): k is RecordKind => Object.prototype.hasOwnProperty.call(KIND_COLLECTION, k);

const encoder = new TextEncoder();

/** UTF-8 length of a string (exact; only computed when it could matter). */
function utf8Bytes(s: string, limit: number): number {
  if (s.length * 3 <= limit) return s.length; // cannot exceed the limit: no need to count
  return encoder.encode(s).length;
}

/** Encodings of records already measured (records are immutable once in a state). */
const encoded = new WeakMap<object, string>();

/**
 * A record's JSON, refusing one over MAX_RECORD_BYTES with an error naming it.
 * Results are cached per record object (the policy hook and the store both ask).
 */
export function encodeRecord(kind: string, id: string, value: unknown): string {
  const cached = typeof value === 'object' && value !== null ? encoded.get(value) : undefined;
  if (cached !== undefined) return cached;
  const json = JSON.stringify(value);
  const bytes = utf8Bytes(json, MAX_RECORD_BYTES);
  if (bytes > MAX_RECORD_BYTES) {
    throw new RangeError(`${kind} ${id} is ${encoder.encode(json).length} bytes; the limit is ${MAX_RECORD_BYTES} bytes`);
  }
  if (typeof value === 'object' && value !== null) encoded.set(value, json);
  return json;
}

/** Splits text into pieces of at most `size` code units, never inside a surrogate pair. */
export function splitText(s: string, size: number): string[] {
  if (!Number.isInteger(size) || size < 1) throw new RangeError('size must be a positive integer');
  if (s.length <= size) return [s];
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(i + size, s.length);
    if (end < s.length && end > i) {
      const c = s.charCodeAt(end - 1);
      // A high surrogate at the end would be split from its low half: stop before it (or after the pair when size is 1).
      if (c >= 0xd800 && c <= 0xdbff) end = end - 1 > i ? end - 1 : end + 1;
    }
    out.push(s.slice(i, end));
    i = end;
  }
  return out;
}

export function dayKey(d: Today): string {
  return `${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

export function parseDayKey(s: string | null | undefined): Today | undefined {
  if (!s) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) } : undefined;
}

export type TreeStatus = 'active' | 'deleting';

export interface TreeMeta {
  treeId: string;
  seq: number;
  headDay: Today | undefined;
  settings: TreeSettings;
  plan: PlanLimits;
  createdAt: number;
  nextDailyAt: number;
  status: TreeStatus;
  /** Commits below this seq were pruned (TreeEngineOptions.historyFloor). */
  historyFloor: number;
}

interface MetaRow extends Record<string, SqlStorageValue> {
  tree_id: string;
  seq: number;
  head_day: string | null;
  settings: string;
  plan: string;
  created_at: number;
  next_daily_at: number;
  status: string;
  history_floor: number;
}

export interface OutboxRow {
  id: number;
  kind: string;
  payload: MirrorPayload;
  attempts: number;
  nextAttemptAt: number;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    tree_id TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK (seq >= 0),
    head_day TEXT,
    settings TEXT NOT NULL,
    plan TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    next_daily_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleting'))
  )`,
  `CREATE TABLE IF NOT EXISTS records (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (kind, id)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS commits (
    seq INTEGER PRIMARY KEY,
    op_id TEXT NOT NULL UNIQUE,
    actor TEXT,
    source TEXT NOT NULL,
    parts INTEGER NOT NULL DEFAULT 0 CHECK (parts >= 0),
    json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS commit_parts (
    seq INTEGER NOT NULL,
    part INTEGER NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (seq, part)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS outcomes (
    op_id TEXT PRIMARY KEY,
    json TEXT NOT NULL
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at INTEGER NOT NULL DEFAULT 0
  )`,
];

/** Whether a table has a column. */
function hasColumn(sql: SqlStorage, table: string, column: string): boolean {
  return sql.exec<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`).toArray().some((r) => r.name === column);
}

/**
 * Columns added after the first schema, added on open (trees made by older code lack them):
 * meta.history_floor, and outcomes.actor / rejected / at (backfilled from the stored JSON).
 */
function upgradeColumns(storage: DurableObjectStorage): void {
  const sql = storage.sql;
  if (!hasColumn(sql, 'meta', 'history_floor')) sql.exec('ALTER TABLE meta ADD COLUMN history_floor INTEGER NOT NULL DEFAULT 0');
  if (!hasColumn(sql, 'outcomes', 'actor')) {
    storage.transactionSync(() => {
      sql.exec('ALTER TABLE outcomes ADD COLUMN actor TEXT');
      sql.exec('ALTER TABLE outcomes ADD COLUMN rejected INTEGER NOT NULL DEFAULT 0');
      sql.exec('ALTER TABLE outcomes ADD COLUMN at INTEGER NOT NULL DEFAULT 0');
      sql.exec("UPDATE outcomes SET actor = json_extract(json, '$.actor'), rejected = (json_extract(json, '$.outcome.kind') = 'rejected')");
    });
  }
  sql.exec('CREATE INDEX IF NOT EXISTS outcomes_rejections ON outcomes (actor, at) WHERE rejected = 1');
}

/** Tables added after the first schema (created on open, so older trees get them too). */
const LATER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS member_removals (
    user_id TEXT PRIMARY KEY,
    removed_at INTEGER NOT NULL
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS departed_users (
    user_id TEXT PRIMARY KEY,
    departed_at INTEGER NOT NULL
  ) WITHOUT ROWID`,
];

export interface InitialTree {
  treeId: string;
  state: TreeState;
  plan: PlanLimits;
  /** Projection day of the head; unknown for a restored tree (clients then get a snapshot). */
  headDay?: Today;
  createdAt: number;
  nextDailyAt: number;
  /** Mirror rows for the initial members. */
  outbox: MirrorPayload[];
  /** Head seq (default 0; a restored tree continues from its backup's). */
  seq?: number;
  /** The server's own records, when restoring a backup. */
  server?: Omit<BackupServerRecords, 'plan'>;
}

/** SqlTreeStore over a Durable Object's storage. Construct only once `exists()` (or after `create`). */
export class SqlTreeStore implements TreeStorePort, TreeLoaderPort {
  private readonly sql: SqlStorage;
  private head: number;
  /** Commit records read through the engine's loader (diagnostics, tests). */
  loaderReads = 0;

  private constructor(
    private readonly storage: DurableObjectStorage,
    head: number,
  ) {
    this.sql = storage.sql;
    this.head = head;
  }

  /** True when the tree's tables exist (init ran and no deletion has finished). */
  static exists(storage: DurableObjectStorage): boolean {
    return storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'meta'").one().n > 0;
  }

  /** Opens the store of an initialised tree (adding tables and columns that trees made by older code lack). */
  static open(storage: DurableObjectStorage): SqlTreeStore {
    for (const s of [...MEDIA_SCHEMA, ...LATER_SCHEMA]) storage.sql.exec(s);
    upgradeColumns(storage);
    const store = new SqlTreeStore(storage, 0);
    store.head = store.meta().seq;
    return store;
  }

  /** Creates the tables and stores a new tree at seq 0, in one transaction. */
  static create(storage: DurableObjectStorage, t: InitialTree): SqlTreeStore {
    storage.transactionSync(() => {
      for (const s of [...SCHEMA, ...MEDIA_SCHEMA, ...LATER_SCHEMA]) storage.sql.exec(s);
      const { settings, ...collections } = t.state;
      storage.sql.exec(
        'INSERT INTO meta (id, tree_id, seq, head_day, settings, plan, created_at, next_daily_at, status) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)',
        t.treeId,
        t.seq ?? 0,
        t.headDay ? dayKey(t.headDay) : null,
        JSON.stringify(settings),
        JSON.stringify(t.plan),
        t.createdAt,
        t.nextDailyAt,
        'active',
      );
      for (const [kind, coll] of Object.entries(KIND_COLLECTION) as Array<[RecordKind, Collection]>) {
        for (const [id, value] of Object.entries(collections[coll] as Record<string, unknown>)) {
          storage.sql.exec('INSERT INTO records (kind, id, json) VALUES (?, ?, ?)', kind, id, encodeRecord(kind, id, value));
        }
      }
      for (const p of t.outbox) storage.sql.exec("INSERT INTO outbox (kind, payload) VALUES ('mirror', ?)", JSON.stringify(p));
      const server = t.server;
      if (server) {
        for (const d of server.departedUsers) storage.sql.exec('INSERT INTO departed_users (user_id, departed_at) VALUES (?, ?)', d.userId, d.at);
        for (const r of server.memberRemovals) storage.sql.exec('INSERT INTO member_removals (user_id, removed_at) VALUES (?, ?)', r.userId, r.at);
        for (const m of server.mediaPurged) storage.sql.exec('INSERT INTO media_purged (media_id, purged_at) VALUES (?, ?)', m.mediaId, m.at);
        for (const m of server.mediaDeletions) storage.sql.exec('INSERT INTO media_deletions (media_id, deleted_at) VALUES (?, ?)', m.mediaId, m.at);
        for (const u of server.mediaUploads) insertUpload(storage.sql, u);
      }
    });
    return SqlTreeStore.open(storage);
  }

  /** The server's own records a backup carries (see tree/backup.ts). */
  serverRecords(plan: PlanLimits): BackupServerRecords {
    const timed = <K extends string>(q: string, key: K) =>
      this.sql
        .exec<{ id: string; at: number }>(q)
        .toArray()
        .map((r) => ({ [key]: r.id, at: r.at }) as { [P in K]: string } & { at: number });
    return {
      plan,
      departedUsers: timed('SELECT user_id AS id, departed_at AS at FROM departed_users ORDER BY user_id', 'userId'),
      memberRemovals: timed('SELECT user_id AS id, removed_at AS at FROM member_removals ORDER BY user_id', 'userId'),
      mediaPurged: timed('SELECT media_id AS id, purged_at AS at FROM media_purged ORDER BY media_id', 'mediaId'),
      mediaDeletions: timed('SELECT media_id AS id, deleted_at AS at FROM media_deletions ORDER BY media_id', 'mediaId'),
      mediaUploads: allUploads(this.sql),
    };
  }

  // ───────────── meta ─────────────

  meta(): TreeMeta {
    const r = this.sql.exec<MetaRow>('SELECT tree_id, seq, head_day, settings, plan, created_at, next_daily_at, status, history_floor FROM meta WHERE id = 1').one();
    return {
      treeId: r.tree_id,
      seq: r.seq,
      headDay: parseDayKey(r.head_day),
      settings: JSON.parse(r.settings) as TreeSettings,
      plan: JSON.parse(r.plan) as PlanLimits,
      createdAt: r.created_at,
      nextDailyAt: r.next_daily_at,
      status: r.status === 'deleting' ? 'deleting' : 'active',
      historyFloor: r.history_floor,
    };
  }

  setPlan(plan: PlanLimits): void {
    this.sql.exec('UPDATE meta SET plan = ? WHERE id = 1', JSON.stringify(plan));
  }

  setNextDailyAt(at: number): void {
    this.sql.exec('UPDATE meta SET next_daily_at = ? WHERE id = 1', at);
  }

  setStatus(status: TreeStatus): void {
    this.sql.exec('UPDATE meta SET status = ? WHERE id = 1', status);
  }

  // ───────────── deleted accounts ─────────────

  /** Records that `userId`'s account was deleted (idempotent). */
  markDeparted(userId: string, at: number): void {
    this.sql.exec('INSERT OR IGNORE INTO departed_users (user_id, departed_at) VALUES (?, ?)', userId, at);
  }

  /** When (server clock) `userId` was removed from the tree, if they are a removed member and the removal was recorded. */
  removedAt(userId: string): number | undefined {
    return this.sql.exec<{ removed_at: number }>('SELECT removed_at FROM member_removals WHERE user_id = ?', userId).toArray()[0]?.removed_at;
  }

  /** Forgets a departure: the account turned out to be live (it accepted an invite after an account deletion that did not finish). */
  clearDeparted(userId: string): void {
    this.sql.exec('DELETE FROM departed_users WHERE user_id = ?', userId);
  }

  /** True when `userId`'s account was deleted. */
  isDeparted(userId: string): boolean {
    return this.sql.exec('SELECT 1 FROM departed_users WHERE user_id = ?', userId).toArray().length > 0;
  }

  /** Every account recorded as deleted. */
  departedUsers(): Set<string> {
    return new Set(this.sql.exec<{ user_id: string }>('SELECT user_id FROM departed_users').toArray().map((r) => r.user_id));
  }

  // ───────────── rebuild ─────────────

  /** The state as stored (records and settings), rebuilt from the rows. */
  state(): TreeState {
    const out: Record<string, Record<string, unknown>> = {};
    for (const coll of Object.values(KIND_COLLECTION)) out[coll] = {};
    for (const r of this.sql.exec<{ kind: string; id: string; json: string }>('SELECT kind, id, json FROM records')) {
      if (!isKind(r.kind)) throw new Error(`unknown record kind in storage: ${r.kind}`);
      // defineProperty: an id is data, never an accessor such as __proto__.
      Object.defineProperty(out[KIND_COLLECTION[r.kind]], r.id, { value: JSON.parse(r.json), enumerable: true, writable: true, configurable: true });
    }
    return { ...(out as unknown as Omit<TreeState, 'settings'>), settings: this.meta().settings };
  }

  /** The last `n` commit records, in seq order (not counted as loader reads). */
  lastCommits(n: number): CommitRecord[] {
    if (n <= 0 || this.head === 0) return [];
    const floor = this.meta().historyFloor;
    return this.readCommits(Math.max(0, this.head - n, floor - 1), this.head) ?? [];
  }

  // ───────────── TreeStorePort ─────────────

  commit(c: CommitInput): void {
    const seq = c.entry.seq;
    if (seq !== this.head + 1) throw new Error(`commit ${seq} does not follow ${this.head}`);
    const record: CommitRecord = { entry: c.entry, inverse: c.inverse, changes: c.changes, day: c.day, ...(c.settings ? { settings: c.settings } : {}) };
    const json = JSON.stringify(record);
    const parts = json.length > COMMIT_PART_CHARS ? splitText(json, COMMIT_PART_CHARS) : null;
    const now = Date.now();
    const payload = mirrorPayloadOf(c, now);
    this.storage.transactionSync(() => {
      for (const ch of c.changes) {
        if (ch.value === null) this.sql.exec('DELETE FROM records WHERE kind = ? AND id = ?', ch.entity, ch.id);
        else this.sql.exec('INSERT OR REPLACE INTO records (kind, id, json) VALUES (?, ?, ?)', ch.entity, ch.id, encodeRecord(ch.entity, ch.id, ch.value));
      }
      if (c.settings) {
        const settings = JSON.stringify(c.settings.value);
        if (utf8Bytes(settings, MAX_RECORD_BYTES) > MAX_RECORD_BYTES) throw new RangeError(`the settings are over the ${MAX_RECORD_BYTES}-byte limit`);
        this.sql.exec('UPDATE meta SET settings = ? WHERE id = 1', settings);
      }
      this.sql.exec(
        'INSERT INTO commits (seq, op_id, actor, source, parts, json) VALUES (?, ?, ?, ?, ?, ?)',
        seq,
        c.entry.opId,
        c.entry.actor ?? null,
        c.source,
        parts ? parts.length : 0,
        parts ? '' : json,
      );
      parts?.forEach((p, i) => this.sql.exec('INSERT INTO commit_parts (seq, part, json) VALUES (?, ?, ?)', seq, i, p));
      for (const o of c.outcomes) this.putOutcome(o.opId, o.record, now);
      this.sql.exec('UPDATE meta SET seq = ?, head_day = ? WHERE id = 1', seq, dayKey(c.day));
      if (payload) this.sql.exec("INSERT INTO outbox (kind, payload) VALUES ('mirror', ?)", JSON.stringify(payload));
      mediaCommitHook(this.sql, c.changes, now);
      for (const ch of c.changes) {
        if (ch.entity !== 'member') continue;
        if (isActiveMember(ch.value)) this.sql.exec('DELETE FROM member_removals WHERE user_id = ?', ch.id);
        else if (isActiveMember(ch.previous)) this.sql.exec('INSERT OR REPLACE INTO member_removals (user_id, removed_at) VALUES (?, ?)', ch.id, now);
      }
    });
    this.head = seq;
  }

  recordOutcome(opId: string, record: OutcomeRecord): void {
    this.putOutcome(opId, record, Date.now());
  }

  /** Last `at` given to an outcome: strictly increasing within this object's life. */
  private lastOutcomeAt = 0;

  /**
   * Stores an outcome. `at` orders an actor's rejections for pruning: the time in microseconds,
   * made strictly increasing so outcomes stored in the same millisecond keep their order.
   */
  private putOutcome(opId: string, record: OutcomeRecord, now: number): void {
    const at = Math.max(now * 1000, this.lastOutcomeAt + 1);
    this.lastOutcomeAt = at;
    this.sql.exec(
      'INSERT OR REPLACE INTO outcomes (op_id, json, actor, rejected, at) VALUES (?, ?, ?, ?, ?)',
      opId,
      JSON.stringify(record),
      record.actor,
      record.outcome.kind === 'rejected' ? 1 : 0,
      at,
    );
  }

  /** Keeps only the `keep` most recently stored rejections of `actor` (TreeStorePort.pruneRejections). */
  pruneRejections(actor: string, keep: number): void {
    if (!Number.isFinite(keep)) return;
    this.sql.exec(
      `DELETE FROM outcomes WHERE actor = ?1 AND rejected = 1 AND op_id NOT IN (
         SELECT op_id FROM outcomes WHERE actor = ?1 AND rejected = 1 ORDER BY at DESC, op_id DESC LIMIT ?2)`,
      actor,
      Math.max(0, Math.floor(keep)),
    );
  }

  /** Deletes the commit records below `floor` and stores the floor (TreeStorePort.pruneHistory), in one transaction. */
  pruneHistory(floor: number): void {
    this.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM commit_parts WHERE seq < ?', floor);
      this.sql.exec('DELETE FROM commits WHERE seq < ?', floor);
      this.sql.exec('UPDATE meta SET history_floor = max(history_floor, ?) WHERE id = 1', floor);
    });
  }

  /** Stored rejections of an actor (diagnostics, tests). */
  rejectionCount(actor: string): number {
    return this.sql.exec<{ n: number }>('SELECT count(*) AS n FROM outcomes WHERE actor = ? AND rejected = 1', actor).one().n;
  }

  /** Stored commit records (diagnostics, tests). */
  commitCount(): number {
    return this.sql.exec<{ n: number }>('SELECT count(*) AS n FROM commits').one().n;
  }

  // ───────────── TreeLoaderPort ─────────────

  outcome(opId: string): OutcomeRecord | undefined {
    const row = this.sql.exec<{ json: string }>('SELECT json FROM outcomes WHERE op_id = ?', opId).toArray()[0];
    return row ? (JSON.parse(row.json) as OutcomeRecord) : undefined;
  }

  commits(afterSeq: number, toSeq: number): CommitRecord[] | undefined {
    const out = this.readCommits(afterSeq, toSeq);
    if (out) this.loaderReads += out.length;
    return out;
  }

  /**
   * The parent links the import put, in the file's order (importRecords commits them as
   * server ops, batches of entity.put). Empty when there was no import or its history is pruned.
   */
  importedLinks(): ParentLink[] {
    const out: ParentLink[] = [];
    for (const { seq } of this.sql.exec<{ seq: number }>("SELECT seq FROM commits WHERE source = 'server' ORDER BY seq LIMIT 200").toArray()) {
      const body = this.readCommits(seq - 1, seq)?.[0]?.entry;
      if (body?.type !== 'batch') continue;
      for (const o of body.ops) if (o.type === 'entity.put' && o.entity === 'parentLink') out.push(o.value as ParentLink);
    }
    return out;
  }

  /** Commit records with afterSeq < seq <= toSeq; undefined when not all are stored or they are too large to hold. */
  private readCommits(afterSeq: number, toSeq: number): CommitRecord[] | undefined {
    if (!Number.isSafeInteger(afterSeq) || !Number.isSafeInteger(toSeq) || afterSeq < 0 || toSeq > this.head || afterSeq > toSeq) return undefined;
    if (afterSeq === toSeq) return [];
    const size = this.sql
      .exec<{ n: number | null }>(
        'SELECT (SELECT coalesce(sum(length(json)), 0) FROM commits WHERE seq > ?1 AND seq <= ?2) + (SELECT coalesce(sum(length(json)), 0) FROM commit_parts WHERE seq > ?1 AND seq <= ?2) AS n',
        afterSeq,
        toSeq,
      )
      .one().n;
    if ((size ?? 0) > LOADER_BUDGET_CHARS) return undefined;
    const rows = this.sql.exec<{ seq: number; parts: number; json: string }>('SELECT seq, parts, json FROM commits WHERE seq > ? AND seq <= ? ORDER BY seq', afterSeq, toSeq).toArray();
    if (rows.length !== toSeq - afterSeq) return undefined;
    const out: CommitRecord[] = [];
    for (const [i, r] of rows.entries()) {
      if (r.seq !== afterSeq + 1 + i) return undefined;
      let json = r.json;
      if (r.parts > 0) {
        const parts = this.sql.exec<{ json: string }>('SELECT json FROM commit_parts WHERE seq = ? ORDER BY part', r.seq).toArray();
        if (parts.length !== r.parts) return undefined;
        json = parts.map((p) => p.json).join('');
      }
      out.push(JSON.parse(json) as CommitRecord);
    }
    return out;
  }

  // ───────────── outbox ─────────────

  /** The oldest outbox row, if any. */
  nextOutbox(): OutboxRow | undefined {
    const r = this.sql.exec<{ id: number; kind: string; payload: string; attempts: number; next_attempt_at: number }>(
      'SELECT id, kind, payload, attempts, next_attempt_at FROM outbox ORDER BY id LIMIT 1',
    ).toArray()[0];
    return r && { id: r.id, kind: r.kind, payload: JSON.parse(r.payload) as MirrorPayload, attempts: r.attempts, nextAttemptAt: r.next_attempt_at };
  }

  /** When the oldest outbox row should be tried next (undefined: empty outbox). */
  outboxDueAt(): number | undefined {
    const r = this.sql.exec<{ at: number }>('SELECT next_attempt_at AS at FROM outbox ORDER BY id LIMIT 1').toArray()[0];
    return r?.at;
  }

  deleteOutbox(id: number): void {
    this.sql.exec('DELETE FROM outbox WHERE id = ?', id);
  }

  outboxFailed(id: number, attempts: number, nextAttemptAt: number): void {
    this.sql.exec('UPDATE outbox SET attempts = ?, next_attempt_at = ? WHERE id = ?', attempts, nextAttemptAt, id);
  }
}

export type { CommitSource };
