import type { EntityKind, Op, OpBody, SeqOp, TreeSettings, TreeState, UserId, projectState } from '@ft/core';
import type { OpRejectCode, ServerMessage } from '@ft/api-contract';

/** The calendar day projections are evaluated on (decides who counts as a minor). */
export type Today = Parameters<typeof projectState>[2];

/** What happened to an op (or an undo request) the engine received. */
export type Outcome =
  | { kind: 'applied'; seq: number }
  | { kind: 'suggested'; suggestionId: string; seq: number }
  | { kind: 'rejected'; code: OpRejectCode; message: string };

/**
 * An outcome as stored under an opId. The opId belongs to `actor`: the same
 * actor resending the same request gets `outcome` again; anyone else (or a
 * different kind of request under that id) is refused as 'conflict'.
 */
export interface OutcomeRecord {
  /** The op's author; null for server-made log entries (suggestion wrappers, server ops), whose opId nobody may reuse. */
  actor: UserId | null;
  outcome: Outcome;
  /** Set for an `undo` request (stored under its undoOpId): the opId it asked to undo. */
  undoOf?: string;
}

/** Collections of a TreeState other than settings, named by the record kind they hold. */
export type RecordKind = EntityKind | 'member' | 'claim' | 'suggestion';

/** Any record a TreeState holds in a keyed collection. */
export type TreeRecord = TreeState[Exclude<keyof TreeState, 'settings'>][string];

/**
 * One record a commit changed. The engine finds them by comparing the
 * collections before and after by identity (core's applyOp shares every record
 * it does not replace), so a host can save only what changed.
 */
export interface RecordChange {
  entity: RecordKind;
  /** Record id (userId for members). */
  id: string;
  /** The record after the commit; null when it was removed outright. */
  value: TreeRecord | null;
  /** The record before the commit; null when it did not exist. Lets the engine rewind for catch-up. */
  previous: TreeRecord | null;
}

/** Where a commit came from. */
export type CommitSource =
  /** An op from a client (or `submit`) that authorize allowed. */
  | 'op'
  /** The suggestion.create wrapper the engine logged for a contributor's op. */
  | 'suggestion'
  /** A server-side undo: the stored inverse of an earlier commit. */
  | 'undo'
  /** An op submitted by the host itself (`submitServerOp`), e.g. a member added by accepting an invite. */
  | 'server';

/**
 * Everything the engine knows about one log entry. Hosts persist these (at
 * least the ones inside the history window) so a rebuilt engine can still undo
 * and catch clients up.
 */
export interface CommitRecord {
  /** The log entry as broadcast before projection. */
  entry: SeqOp;
  /** The inverse bodies core returned when the entry was applied: what an undo replays. */
  inverse: OpBody[];
  changes: RecordChange[];
  /** Present when the commit changed the tree settings. */
  settings?: { value: TreeSettings; previous: TreeSettings };
  /** Projection day in effect when this entry became the head. */
  day: Today;
}

export interface OutcomeEntry {
  opId: string;
  record: OutcomeRecord;
}

/** What `TreeStorePort.commit` receives. */
export interface CommitInput extends CommitRecord {
  source: CommitSource;
  /**
   * Outcomes to store with the commit: the request that caused it (an op's
   * opId, or an undo's undoOpId) and, for a suggestion, the wrapper entry's
   * opId (actor null).
   */
  outcomes: OutcomeEntry[];
}

/**
 * The persistence port a host implements (e.g. a Durable Object over its SQLite
 * storage). Every method is called synchronously: `commit` before the new state
 * is adopted or anything is broadcast. If `commit` throws, the engine keeps its
 * previous state, records nothing and rethrows (a connection that sent the op
 * gets `error` 'internal' and is closed, so its client resends after reconnecting).
 */
export interface TreeStorePort {
  commit(commit: CommitInput): void;
  /** An outcome that did not produce a commit (a rejection). */
  recordOutcome(opId: string, record: OutcomeRecord): void;
  /**
   * Called after every rejection recorded for `actor` (never for server-made ones, actor null):
   * delete that actor's stored rejections (records with this actor whose outcome is 'rejected',
   * undo rejections included) except the `keep` most recently recorded. Applied outcomes are
   * never pruned. A pruned op that is sent again is decided afresh. Optional: a host without it
   * must bound stored rejections itself (they are the only outcomes a member can create without
   * changing the tree); the engine bounds the copies it holds in memory either way.
   */
  pruneRejections?(actor: UserId, keep: number): void;
  /**
   * Called by `TreeEngine.pruneHistory` with the new history floor: the host may delete the commit
   * records with seq < floor (keep the record AT floor: its day lets a client holding the state at
   * floor be caught up), and must persist floor and pass it back as TreeEngineOptions.historyFloor
   * when it rebuilds the engine. Outcomes are kept (resends still get their answer). If it throws,
   * the floor does not move and pruneHistory rethrows. Without it the host persists
   * `engine.historyFloor` itself; the engine enforces the floor either way.
   */
  pruneHistory?(floor: number): void;
}

/** Optional synchronous lookups for persisted data the engine does not keep in memory. */
export interface TreeLoaderPort {
  outcome?(opId: string): OutcomeRecord | undefined;
  /** The commit records with afterSeq < seq <= toSeq, in seq order; undefined when they are not all available. */
  commits?(afterSeq: number, toSeq: number): readonly CommitRecord[] | undefined;
}

/** What the policy hook sees before a commit. */
export interface CommitProposal {
  source: CommitSource;
  /** The entry as it would be logged (with its seq). */
  entry: SeqOp;
  /** The user the commit is attributed to. */
  actor: UserId;
  before: TreeState;
  after: TreeState;
  changes: readonly RecordChange[];
  settings?: { value: TreeSettings; previous: TreeSettings };
}

export interface PolicyRejection {
  code: OpRejectCode;
  message: string;
}

/** Sent after a commit that changed members, claims or settings (e.g. to mirror membership centrally). */
export interface GovernanceEvent {
  seq: number;
  entry: SeqOp;
  source: CommitSource;
  members: RecordChange[];
  claims: RecordChange[];
  settings?: { value: TreeSettings; previous: TreeSettings };
}

export type SnapshotReason =
  /** A client without a copy (hello with lastSeq null). */
  | 'hello'
  /** A client whose lastSeq cannot be caught up with ops: ahead of the log, too far behind, outside the history the engine can load, or held for another projection day. */
  | 'catch-up'
  /** The op (or one in a catch-up run) can change visibility (opAffectsVisibility). */
  | 'visibility'
  /** The projection day changed and so did the viewer's projection. */
  | 'day'
  /** A projected op would not fit in one message. */
  | 'oversized'
  /** Closure failure: the projected op applied to the client's copy did not give projectState. */
  | 'mismatch'
  /** Closure failure: the projected op did not apply to the client's copy. */
  | 'apply-failed';

export interface SnapshotInfo {
  connId: string;
  userId: UserId;
  seq: number;
  reason: SnapshotReason;
  /** The entry that triggered it, for snapshots sent during a commit. */
  entry?: SeqOp;
  /** Messages used (1, or the number of snapshot-chunk messages). */
  messages: number;
  /** UTF-8 bytes of the projected state's JSON. */
  bytes: number;
}

export interface EngineHooks {
  /**
   * Called before every commit, after the op applied; return a rejection to
   * refuse it (e.g. plan limits: editors, media bytes). Not called for ops that
   * fail earlier. An exception counts as an internal error and rejects the op 'invalid'.
   */
  policy?(proposal: CommitProposal): PolicyRejection | null | undefined | void;
  /** After a commit that changed members, roles, claims or settings. */
  onGovernanceChange?(event: GovernanceEvent): void;
  /** Every snapshot sent (diagnostics). */
  onSnapshot?(info: SnapshotInfo): void;
  /** Unexpected exceptions (bugs) the engine caught; they are also kept in `internalErrors`. */
  onInternalError?(err: unknown): void;
}

/** How much of the per-connection projection the engine double-checks (see EngineLimits.verifyProjection). */
export type VerifyMode = 'always' | 'sample' | 'never';

export interface EngineLimits {
  /** A catch-up longer than this many ops is answered with a snapshot (default 1000). */
  maxCatchUp: number;
  /** Ops older than this many seqs behind the head cannot be undone: 'not-found' (default 1000). */
  historyWindow: number;
  /** Largest message the engine sends, in UTF-8 bytes (default and maximum MAX_MESSAGE_BYTES). Snapshots are always split by encodeSnapshot. */
  maxMessageBytes: number;
  /** Largest projected state sent as a snapshot, in UTF-8 bytes of its JSON (default and maximum MAX_SNAPSHOT_BYTES); larger ones get `error` 'snapshot-too-large'. */
  maxSnapshotBytes: number;
  /** With a loader that can look outcomes up, at most this many outcomes are cached in memory (default 10,000). */
  outcomeCache: number;
  /**
   * An op whose HLC wall time is more than this many ms ahead of the engine's clock (`now`) is
   * rejected 'clock-skew' (default MAX_CLOCK_SKEW_MS, 10 minutes), so a member cannot push every
   * replica's HLC into the future. Clocks that are behind are always accepted. Ops the engine
   * makes itself (undo, server ops) are stamped from its own clock. Infinity disables the check.
   */
  maxClockSkewMs: number;
  /**
   * Per connection: ops per minute (each op of an `ops` message, valid or not, each `undo` and
   * each `hello` after the first, since a hello can cost a projection of the whole tree),
   * as a token bucket that holds one minute's worth and refills continuously by the engine's
   * clock (default SYNC_MAX_OPS_PER_MINUTE, 600). The op that finds the bucket empty is not
   * processed: the connection gets `error` 'rate-limited' and is closed. A new connection starts
   * with a full bucket unless a connection of the same user closed within the last minute: it
   * then starts from what that one had left (refilled since), less one token for the reconnect,
   * and pays for its first hello too, so a reconnect loop refills nothing (this bucket and the
   * rejection bucket alike). Connections open at the same time each have their own bucket, and a
   * restored one (rebuilt engine) starts full. `submit` is not limited (the host limits its own callers).
   * Infinity disables it.
   */
  maxOpsPerMinute: number;
  /**
   * Per connection: newly recorded rejections (ops and undos) per minute, as a token bucket like
   * maxOpsPerMinute (default SYNC_MAX_REJECTED_PER_MINUTE, 60). Resends answered from a stored
   * outcome do not count. An op that would be rejected with the bucket empty is neither answered
   * nor recorded: the connection gets `error` 'rate-limited' and is closed. Infinity disables it.
   */
  maxRejectedPerMinute: number;
  /**
   * Rejection outcomes kept per actor: after each new one, older ones beyond this many are
   * dropped from memory and from the store (TreeStorePort.pruneRejections; default 1000).
   * Infinity keeps them all.
   */
  maxRejectionsPerActor: number;
  /**
   * The shadow check (see engine.ts): before sending a projected op the engine can compare its
   * result with projectState. 'always' checks every projected op and catch-up; 'sample' checks a
   * random fraction (verifySampleRate) of them, per commit and viewer; 'never' trusts core's
   * projectOp, whose closure under apply is property-tested in @ft/core. Default 'sample'.
   * Snapshots are always built from projectState. TreeEngineOptions.verifyProjection (boolean) is
   * the older form: true is 'always', false is 'never'; this setting wins when both are given.
   */
  verifyProjection: VerifyMode;
  /** Fraction of projected results 'sample' checks, 0–1 (default 0.05). */
  verifySampleRate: number;
}

export interface TreeEngineOptions {
  /** The tree's state at `seq`. */
  state: TreeState;
  /** Head of the log (0 for a new tree). */
  seq: number;
  /**
   * Projection day in effect when `seq` became the head (default: the day of the history record
   * at `seq`, else unknown, and clients then get a snapshot instead of a catch-up). Pass today
   * for a tree created now.
   */
  headDay?: Today;
  /** Outcomes already recorded, by opId. Without `loader.outcome` every outcome stays in memory. */
  outcomes?: Iterable<readonly [string, OutcomeRecord]>;
  /** The most recent commit records, in seq order and ending at `seq` (they may start anywhere). */
  history?: readonly CommitRecord[];
  loader?: TreeLoaderPort;
  store?: TreeStorePort;
  hooks?: EngineHooks;
  /** Wall clock in epoch ms (default Date.now); used for the HLC of server-made ops. */
  now?: () => number;
  /** Day used for privacy projection (default: the UTC day of `now`). */
  today?: () => Today;
  /** Id generator for suggestions, their log entries and server ops (default crypto.randomUUID). */
  newId?: () => string;
  limits?: Partial<EngineLimits>;
  /**
   * Older form of limits.verifyProjection: true is 'always' (compare every live projected op's
   * result and every catch-up with projectState, falling back to a snapshot on any difference),
   * false is 'never'. Without either, the engine samples ('sample').
   */
  verifyProjection?: boolean;
  /** Random numbers in [0, 1) for verification sampling (default Math.random). */
  random?: () => number;
  /**
   * The history floor the host persisted (default 0; see TreeEngine.pruneHistory): clients
   * holding a state older than it get a snapshot, and ops at or below it cannot be undone.
   * At most `seq`; history records below it are ignored.
   */
  historyFloor?: number;
  /**
   * Reject a contributor's op instead of queueing it as a suggestion when it does
   * not apply to the current state (default false: a suggestion may build on the
   * author's earlier pending suggestions, which only apply once approved in order).
   */
  rejectInapplicableSuggestions?: boolean;
  /** HLC node id for ops the engine authors (undo, server ops); default 'server'. */
  nodeId?: string;
}

/**
 * The small, serialisable part of a connection that survives Durable Object
 * hibernation (a WebSocket attachment). Restoring it with `TreeEngine.restore`
 * gives a connection that keeps syncing: the engine guarantees the client holds
 * exactly projectState(state at sentSeq, viewer, day), so the per-connection
 * shadow is recomputed lazily from it.
 */
export interface ConnectionMeta {
  connId: string;
  userId: UserId;
  /** From hello. */
  clientId?: string;
  /** Protocol from hello; 0 before hello. */
  protocol: number;
  /** Seq of the state the client was last brought to; null before hello. */
  sentSeq: number | null;
  /** Projection day of what was last sent, as YYYY-MM-DD. */
  day?: string;
}

/** How the engine talks to one client connection (the host's WebSocket). */
export interface ConnectionSink {
  /** One server message; `raw` is its JSON text when the engine already has it (snapshots). */
  send(msg: ServerMessage, raw?: string): void;
  /** The engine closed the connection, after passing its last message to `send`. */
  close?(): void;
  /** The connection's metadata changed (hello, sentSeq, day): persist it to survive hibernation. */
  meta?(meta: ConnectionMeta): void;
}

export interface EngineStats {
  snapshots: Record<SnapshotReason, number>;
  /** Projected ops sent (live and catch-up). */
  ops: number;
  /** Snapshots that needed snapshot-chunk messages, and the chunk messages sent. */
  chunkedSnapshots: number;
  snapshotChunks: number;
}

export type { Op };
