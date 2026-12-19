/**
 * The authoritative sync engine for ONE tree, independent of storage and
 * transport. A host (a Cloudflare Durable Object, or the in-memory reference
 * server) owns persistence through TreeStorePort and the sockets through
 * ConnectionSink; the engine owns the protocol:
 *
 * - the op log, seq numbers from 1, and outcomes by opId (idempotent resend:
 *   the same author resending gets the original outcome; any other use of an
 *   opId is 'conflict'; an op whose actor is not the connected user is refused
 *   without recording anything);
 * - authorize(): allow → apply, log, broadcast, ack; suggest → wrap the body in
 *   a suggestion.create authored by the actor (a new log entry with a
 *   server-made opId) and reply `suggested`; deny → 'forbidden'; ops that fail
 *   to apply are rejected with the OpError code; the host's policy hook may
 *   refuse any commit (plan limits);
 * - every apply uses { actor: op.actor, now: time of op.hlc }, like clients do;
 * - an entry that (with its seq) would not fit in one `ops` message is rejected
 *   'invalid' before it is applied, since it could never be broadcast;
 * - per connection, entries are projected for the viewer (projectOp, given the
 *   state before); entries that can change visibility (opAffectsVisibility) are
 *   replaced by a projected snapshot; viewers who may not see an entry get an
 *   empty batch under its envelope so the seq stream has no holes; a projected
 *   op that outgrows one message is replaced by a snapshot;
 * - a shadow check: before sending a projected op the engine applies it to the
 *   projected state the client holds and compares the result with projectState,
 *   sending a snapshot on any difference. So every client holds exactly
 *   projectState(state at the seq it was last sent, viewer, day), which is what
 *   lets a connection be restored from a few fields after hibernation;
 * - catch-up for a client's lastSeq from the log entries after it (rewound from
 *   the head with the records each commit stored), or a snapshot when they are
 *   not available; snapshots too large for one message go out as
 *   `snapshot-chunk` messages (encodeSnapshot), back to back;
 * - server-side undo (`undo` messages): the stored inverse of an op is applied
 *   as a new op by the requester, with the rules documented on
 *   ClientUndoSchema in @ft/api-contract.
 *
 * Memory: the engine keeps the current state, the last
 * max(historyWindow, maxCatchUp) commit records (with the records they changed,
 * before and after), the outcomes (or a bounded cache when the loader can look
 * them up), and per connection the projected shadow, recomputed lazily.
 */
import {
  OpError,
  activeMember,
  applyOp,
  authorize,
  hlcTick,
  opAffectsVisibility,
  parseHlc,
  projectOp,
  projectState,
  type Op,
  type OpBody,
  type SeqOp,
  type TreeState,
  type UserId,
} from '@ft/core';
import {
  ClientOpBodySchema,
  ClientOpSchema,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGE_TEXT,
  MAX_OPS_PER_MESSAGE,
  MAX_SNAPSHOT_BYTES,
  PROTOCOL_VERSION,
  UuidSchema,
  encodeSnapshot,
  isPlainObject,
  parseClientMessage,
  type ClientMessage,
  type OpRejectCode,
  type ServerMessage,
  type WsErrorCode,
} from '@ft/api-contract';
import type {
  CommitRecord,
  CommitSource,
  ConnectionMeta,
  ConnectionSink,
  EngineHooks,
  EngineLimits,
  EngineStats,
  Outcome,
  OutcomeEntry,
  OutcomeRecord,
  SnapshotReason,
  Today,
  TreeEngineOptions,
  TreeLoaderPort,
  TreeStorePort,
} from './types';
import { applyImages, commitKeys, dayKey, diffStates, parseDayKey, sameDay, type StateDiff } from './internal/changes';
import { EMPTY_BATCH, bodyOf, chunkOps, contextOf, fitsInOneMessage } from './internal/ops';
import { jsonEqual } from './internal/equal';
import { authorizeUndo } from './internal/undo';

/** One client connection as the host sees it. */
export interface EngineConnection {
  readonly id: string;
  readonly userId: UserId;
  /** Closed by the engine (after an error) or by `close()`. */
  readonly closed: boolean;
  /** What to persist to restore this connection after hibernation. */
  readonly meta: ConnectionMeta;
  /** A message that already passed parseClientMessage. */
  receive(msg: ClientMessage): void;
  /** A raw text frame: parsed and validated here. */
  receiveRaw(raw: string): void;
  /** The client (or its network) closed the connection. */
  close(): void;
}

/** A request to undo an op without a connection (e.g. from a REST call). */
export interface UndoRequest {
  opId: string;
  undoOpId: string;
  requester: UserId;
}

interface Commit extends CommitRecord {
  keys: Set<string>;
}

interface Conn {
  id: string;
  userId: UserId;
  clientId?: string;
  protocol: number;
  /** Seq of the state the client was last brought to; null before hello. */
  sentSeq: number | null;
  /** Projection day of what the client holds. */
  day: Today | undefined;
  /** projectState(state at sentSeq, userId, day), or null until needed. */
  shadow: TreeState | null;
  closed: boolean;
  sink: ConnectionSink;
}

type Applied = { ok: true; state: TreeState; inverse: OpBody[] } | { ok: false; code: OpRejectCode; message: string };

/** Thrown through the op pipeline when the host's store fails: nothing was committed or recorded. */
class StoreFailure extends Error {
  constructor(readonly original: unknown) {
    super(`store failed: ${original instanceof Error ? original.message : String(original)}`);
  }
}

const DEFAULT_LIMITS: EngineLimits = {
  maxCatchUp: 1000,
  historyWindow: 1000,
  maxMessageBytes: MAX_MESSAGE_BYTES,
  maxSnapshotBytes: MAX_SNAPSHOT_BYTES,
  outcomeCache: 10_000,
};

const clip = (s: string): string => (s.length > MAX_MESSAGE_TEXT ? s.slice(0, MAX_MESSAGE_TEXT) : s);
const reject = (code: OpRejectCode, message: string): Outcome => ({ kind: 'rejected', code, message: clip(message) });
const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);

function utcDay(ms: number): Today {
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function emptyStats(): EngineStats {
  return {
    snapshots: { hello: 0, 'catch-up': 0, visibility: 0, day: 0, oversized: 0, mismatch: 0, 'apply-failed': 0 },
    ops: 0,
    chunkedSnapshots: 0,
    snapshotChunks: 0,
  };
}

export class TreeEngine {
  private _state: TreeState;
  private _seq: number;
  /** Day in effect when the head became the head. */
  private headDay: Today | undefined;
  /** Day of seq 0, when this engine started the tree. */
  private readonly initialDay: Today | undefined;
  /** The most recent commits, contiguous, ending at the head when non-empty. */
  private recent: Commit[] = [];
  private readonly outcomes = new Map<string, OutcomeRecord>();
  private readonly conns = new Map<string, Conn>();
  private readonly store: TreeStorePort | undefined;
  private readonly loader: TreeLoaderPort | undefined;
  private readonly hooks: EngineHooks;
  private readonly now: () => number;
  private readonly todayFn: () => Today;
  private readonly newId: () => string;
  private readonly limits: EngineLimits;
  private readonly verify: boolean;
  private readonly dryRunSuggestions: boolean;
  private readonly nodeId: string;

  readonly stats: EngineStats = emptyStats();
  /** Unexpected exceptions caught while processing (bugs, or failing hooks); tests assert it stays empty. */
  readonly internalErrors: unknown[] = [];

  constructor(opts: TreeEngineOptions) {
    if (!isInt(opts.seq) || opts.seq < 0) throw new RangeError('seq must be a non-negative integer');
    if (typeof opts.state !== 'object' || opts.state === null) throw new RangeError('state must be a TreeState');
    this._state = opts.state;
    this._seq = opts.seq;
    this.store = opts.store;
    this.loader = opts.loader;
    this.hooks = opts.hooks ?? {};
    this.now = opts.now ?? Date.now;
    const today = opts.today ?? (() => utcDay(this.now()));
    // A copy, so commit records never share an object the host might change.
    this.todayFn = () => {
      const d = today();
      return { year: d.year, month: d.month, day: d.day };
    };
    this.newId = opts.newId ?? (() => globalThis.crypto.randomUUID());
    this.limits = { ...DEFAULT_LIMITS, ...opts.limits };
    for (const [k, v] of Object.entries(this.limits)) {
      if (!isInt(v) || v < 0) throw new RangeError(`limits.${k} must be a non-negative integer`);
    }
    // Clients refuse anything larger, whatever the host configures.
    this.limits.maxMessageBytes = Math.min(this.limits.maxMessageBytes, MAX_MESSAGE_BYTES);
    this.limits.maxSnapshotBytes = Math.min(this.limits.maxSnapshotBytes, MAX_SNAPSHOT_BYTES);
    this.verify = opts.verifyProjection ?? true;
    this.dryRunSuggestions = opts.rejectInapplicableSuggestions ?? false;
    this.nodeId = opts.nodeId ?? 'server';
    for (const [opId, record] of opts.outcomes ?? []) this.outcomes.set(opId, record);
    const history = opts.history ?? [];
    for (const [i, c] of history.entries()) {
      if (c.entry.seq !== opts.seq - (history.length - 1 - i)) throw new RangeError('history must be contiguous and end at seq');
    }
    this.recent = history.slice(-this.kept()).map((c) => ({ ...c, keys: commitKeys(c) }));
    const last = history[history.length - 1];
    // Unknown unless given: a rebuilt engine at seq 0 cannot tell the day the tree was created.
    this.headDay = opts.headDay ?? (last && last.entry.seq === opts.seq ? last.day : undefined);
    this.initialDay = opts.seq === 0 ? this.headDay : undefined;
  }

  // ───────────── read side ─────────────

  get state(): TreeState {
    return this._state;
  }

  get seq(): number {
    return this._seq;
  }

  /** The outcome of a client op or undo by its id (undefined for unknown ids and server-made entries). */
  outcome(opId: string): Outcome | undefined {
    const r = this.outcomeRecord(opId);
    return r && r.actor !== null ? r.outcome : undefined;
  }

  projectedState(userId: UserId): TreeState {
    return projectState(this._state, userId, this.todayFn());
  }

  /** Open connections (helloed or not). */
  get connectionCount(): number {
    return this.conns.size;
  }

  // ───────────── connections ─────────────

  /** A new connection authenticated as `userId`; it must send hello first. */
  connect(userId: UserId, sink: ConnectionSink, opts: { connId?: string } = {}): EngineConnection {
    const conn: Conn = {
      id: opts.connId ?? globalThis.crypto.randomUUID(),
      userId,
      protocol: 0,
      sentSeq: null,
      day: undefined,
      shadow: null,
      closed: false,
      sink,
    };
    this.attach(conn);
    return this.handle(conn);
  }

  /**
   * Restores a connection from the metadata it had (e.g. after the Durable
   * Object hibernated or was evicted and this engine was rebuilt). A connection
   * whose metadata lags the log is caught up at once.
   */
  restore(meta: ConnectionMeta, sink: ConnectionSink): EngineConnection {
    if (!isPlainObject(meta) || typeof meta.connId !== 'string' || typeof meta.userId !== 'string') throw new RangeError('malformed connection metadata');
    if (meta.sentSeq !== null && (!isInt(meta.sentSeq) || meta.sentSeq < 0)) throw new RangeError('malformed connection metadata: sentSeq');
    const conn: Conn = {
      id: meta.connId,
      userId: meta.userId,
      ...(typeof meta.clientId === 'string' ? { clientId: meta.clientId } : {}),
      protocol: isInt(meta.protocol) ? meta.protocol : 0,
      sentSeq: meta.sentSeq,
      day: parseDayKey(meta.day),
      shadow: null,
      closed: false,
      sink,
    };
    this.attach(conn);
    const handle = this.handle(conn);
    if (conn.sentSeq !== null) {
      if (conn.protocol !== PROTOCOL_VERSION) this.error(conn, 'unsupported-protocol', `server speaks protocol ${PROTOCOL_VERSION}`, true);
      else if (!activeMember(this._state, conn.userId)) this.error(conn, 'forbidden', 'no longer a member of this tree', true);
      else if (conn.sentSeq !== this._seq) this.catchUp(conn, conn.sentSeq, { day: conn.day, exact: true }, this.todayFn());
    }
    return handle;
  }

  private attach(conn: Conn): void {
    const old = this.conns.get(conn.id);
    if (old) old.closed = true;
    this.conns.set(conn.id, conn);
  }

  private handle(conn: Conn): EngineConnection {
    const self = this;
    return {
      id: conn.id,
      userId: conn.userId,
      get closed() {
        return conn.closed;
      },
      get meta() {
        return self.metaOf(conn);
      },
      receive: (msg) => {
        if (!conn.closed) this.receive(conn, msg);
      },
      receiveRaw: (raw) => {
        if (!conn.closed) this.receiveRaw(conn, raw);
      },
      close: () => this.drop(conn),
    };
  }

  private metaOf(conn: Conn): ConnectionMeta {
    return {
      connId: conn.id,
      userId: conn.userId,
      ...(conn.clientId !== undefined ? { clientId: conn.clientId } : {}),
      protocol: conn.protocol,
      sentSeq: conn.sentSeq,
      ...(conn.day ? { day: dayKey(conn.day) } : {}),
    };
  }

  private emitMeta(conn: Conn): void {
    if (!conn.sink.meta || conn.closed) return;
    try {
      conn.sink.meta(this.metaOf(conn));
    } catch (err) {
      this.internalError(err);
    }
  }

  private receiveRaw(conn: Conn, raw: string): void {
    const r = parseClientMessage(raw);
    if (r.ok) {
      this.receive(conn, r.msg);
      return;
    }
    // An ops message with some invalid ops: reject those by opId and still process the valid ones.
    if (r.error.rejectedOps && conn.sentSeq !== null) {
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        value = undefined;
      }
      if (
        isPlainObject(value) &&
        value.t === 'ops' &&
        Object.keys(value).length === 2 &&
        Array.isArray(value.ops) &&
        value.ops.length > 0 &&
        value.ops.length <= MAX_OPS_PER_MESSAGE
      ) {
        const messages = new Map(r.error.rejectedOps.map((x) => [x.index, x.message]));
        for (const [i, item] of value.ops.entries()) {
          if (conn.closed) return;
          const p = ClientOpSchema.safeParse(item);
          if (p.success) this.handleOp(conn, p.data);
          else {
            const opId = isPlainObject(item) ? item.opId : undefined;
            if (UuidSchema.safeParse(opId).success) {
              const message = messages.get(i) ?? p.error.issues[0]?.message ?? 'invalid op';
              this.send(conn, { t: 'reject', opId: opId as string, code: 'invalid', message: clip(message) });
            }
          }
        }
        return;
      }
    }
    const code: WsErrorCode = r.error.code === 'too-large' ? 'too-large' : 'bad-message';
    this.error(conn, code, r.error.message, code === 'too-large');
  }

  private receive(conn: Conn, msg: ClientMessage): void {
    switch (msg.t) {
      case 'hello':
        this.hello(conn, msg.protocol, msg.lastSeq, msg.clientId);
        return;
      case 'ops':
        if (conn.sentSeq === null) {
          this.error(conn, 'hello-required', 'send hello first', true);
          return;
        }
        for (const op of msg.ops) {
          if (conn.closed) return;
          this.handleOp(conn, op);
        }
        return;
      case 'undo':
        if (conn.sentSeq === null) {
          this.error(conn, 'hello-required', 'send hello first', true);
          return;
        }
        this.handleUndo(conn, msg.opId, msg.undoOpId);
        return;
      case 'ping':
        this.send(conn, { t: 'pong' });
        return;
    }
  }

  private hello(conn: Conn, protocol: number, lastSeq: number | null, clientId: string): void {
    if (protocol !== PROTOCOL_VERSION) {
      this.error(conn, 'unsupported-protocol', `server speaks protocol ${PROTOCOL_VERSION}`, true);
      return;
    }
    const member = activeMember(this._state, conn.userId);
    if (!member) {
      this.error(conn, 'forbidden', 'not a member of this tree', true);
      return;
    }
    conn.protocol = protocol;
    conn.clientId = clientId;
    conn.shadow = null;
    this.send(conn, {
      t: 'welcome',
      seq: this._seq,
      role: member.role,
      userId: conn.userId,
      ...(member.personId !== undefined ? { personId: member.personId } : {}),
    });
    if (conn.closed) return;
    const today = this.todayFn();
    // The client got the state at lastSeq on some day from the day it became the head until today.
    // Looked up only for a lastSeq catch-up can serve: one ahead of the log or too far behind gets a
    // snapshot anyway, and must not make the engine read history it will not use.
    const catchable = lastSeq !== null && lastSeq <= this._seq && this._seq - lastSeq <= this.limits.maxCatchUp;
    const held = catchable ? this.dayOf(lastSeq) : undefined;
    this.catchUp(conn, lastSeq, { day: held, exact: false }, today);
  }

  private handleOp(conn: Conn, op: Op): void {
    let outcome: Outcome;
    try {
      outcome = this.process(op, conn.userId);
    } catch (err) {
      if (!(err instanceof StoreFailure)) throw err;
      this.internalError(err.original);
      this.error(conn, 'internal', 'the server could not save the op; reconnect and send it again', true);
      return;
    }
    if (conn.closed) return;
    this.reply(conn, op.opId, outcome);
  }

  private handleUndo(conn: Conn, opId: string, undoOpId: string): void {
    let outcome: Outcome;
    try {
      outcome = this.undoRequest(opId, undoOpId, conn.userId);
    } catch (err) {
      if (!(err instanceof StoreFailure)) throw err;
      this.internalError(err.original);
      this.error(conn, 'internal', 'the server could not save the undo; reconnect and send it again', true);
      return;
    }
    if (conn.closed) return;
    this.reply(conn, undoOpId, outcome);
  }

  private reply(conn: Conn, opId: string, outcome: Outcome): void {
    switch (outcome.kind) {
      case 'applied':
        this.send(conn, { t: 'ack', opId, seq: outcome.seq });
        return;
      case 'suggested':
        this.send(conn, { t: 'suggested', opId, suggestionId: outcome.suggestionId });
        return;
      case 'rejected':
        this.send(conn, { t: 'reject', opId, code: outcome.code, message: outcome.message });
        return;
    }
  }

  // ───────────── public op entry points ─────────────

  /**
   * Processes an op that did not come through a connection (e.g. a REST call)
   * with the same pipeline, authorize included, broadcasting to every connection.
   * Throws when the store fails (nothing is then committed or recorded).
   */
  submit(op: Op): Outcome {
    return this.unwrapStore(() => this.process(op, undefined));
  }

  /**
   * Logs and broadcasts an op the host itself makes (e.g. adding the member who
   * accepted an invite). It skips authorize (the host vouches for it) but not
   * the client body schema (so never a projection-only body such as
   * entity.forget), core's checks or the policy hook. The entry gets a server-made opId (or
   * `opts.opId`, which makes a retry idempotent) and an HLC from the engine's clock.
   */
  submitServerOp(body: OpBody, opts: { actor: UserId; opId?: string }): Outcome {
    return this.unwrapStore(() => {
      const opId = opts.opId ?? this.newId();
      const prior = this.outcomeRecord(opId);
      if (prior) return prior.actor === null && prior.undoOf === undefined ? prior.outcome : reject('conflict', 'opId already used by another op');
      const head = this._seq;
      let outcome: Outcome;
      try {
        const hlc = this.tick();
        const entry = { ...body, opId, actor: opts.actor, hlc } as Op;
        // What a client could not send either: projection-only bodies (an entity.forget applied here
        // would remove a record outright, with no tombstone to restore) and malformed ones.
        const shape = ClientOpBodySchema.safeParse(body);
        const res = shape.success ? this.tryApply(this._state, body, contextOf(entry)) : undefined;
        if (!shape.success) outcome = reject('invalid', shape.error.issues[0]?.message ?? 'invalid op body');
        else if (res && !res.ok) outcome = reject(res.code, res.message);
        else if (res) {
          outcome =
            this.unsendable(entry) ??
            this.commit('server', entry, opts.actor, res, (seq) => [{ opId, record: { actor: null, outcome: { kind: 'applied', seq } } }]);
        } else outcome = reject('invalid', 'invalid op body');
      } catch (err) {
        if (err instanceof StoreFailure || this._seq !== head) throw err;
        this.internalError(err);
        outcome = reject('invalid', 'internal error while processing the op');
      }
      if (outcome.kind === 'rejected') this.saveOutcome(opId, { actor: null, outcome });
      return outcome;
    });
  }

  /** Server-side undo without a connection; the same rules as the `undo` message. */
  undo(req: UndoRequest): Outcome {
    return this.unwrapStore(() => this.undoRequest(req.opId, req.undoOpId, req.requester));
  }

  /**
   * Call when the calendar day may have changed (e.g. from an alarm): every
   * connection whose projection differs on the new day gets a snapshot. Returns
   * the number of snapshots sent.
   */
  refreshDay(): number {
    const today = this.todayFn();
    let sent = 0;
    for (const conn of [...this.conns.values()]) {
      if (conn.closed || conn.sentSeq === null || sameDay(conn.day, today)) continue;
      if (!activeMember(this._state, conn.userId)) {
        this.error(conn, 'forbidden', 'no longer a member of this tree', true);
        continue;
      }
      const before = this.snapshotCount();
      if (conn.sentSeq !== this._seq) this.catchUp(conn, conn.sentSeq, { day: conn.day, exact: true }, today);
      else if (!this.alignDay(conn, this._state, today)) this.snapshot(conn, 'day', today);
      if (this.snapshotCount() !== before) sent++;
    }
    return sent;
  }

  private snapshotCount(): number {
    return Object.values(this.stats.snapshots).reduce((a, b) => a + b, 0);
  }

  private unwrapStore<T>(run: () => T): T {
    try {
      return run();
    } catch (err) {
      if (err instanceof StoreFailure) throw err.original;
      throw err;
    }
  }

  // ───────────── op pipeline ─────────────

  private process(op: Op, connectedUser: UserId | undefined): Outcome {
    // Checked before the idempotency lookup and never recorded: it is about the sender, not
    // the op. Recording it under the opId would let anyone who learns an opId block its author.
    if (connectedUser !== undefined && op.actor !== connectedUser) {
      return reject('forbidden', 'actor does not match the connected user');
    }
    const prior = this.outcomeRecord(op.opId);
    if (prior) {
      return prior.actor === op.actor && prior.undoOf === undefined ? prior.outcome : reject('conflict', 'opId already used by another op');
    }
    const head = this._seq;
    let outcome: Outcome;
    try {
      outcome = this.decide(op);
    } catch (err) {
      // A store failure records nothing; after a commit the op is in the log, so failing later is a bug.
      if (err instanceof StoreFailure || this._seq !== head) throw err;
      this.internalError(err);
      outcome = reject('invalid', 'internal error while processing the op');
    }
    if (outcome.kind === 'rejected') this.saveOutcome(op.opId, { actor: op.actor, outcome });
    return outcome;
  }

  private decide(op: Op): Outcome {
    let now: number;
    try {
      now = parseHlc(op.hlc).time;
    } catch {
      return reject('invalid', 'malformed hlc');
    }
    const state = this._state;
    const body = bodyOf(op);
    const ctx = { actor: op.actor, now };
    const decision = authorize(state, op.actor, body);
    if (decision.kind === 'deny') return reject('forbidden', decision.reason);

    if (decision.kind === 'suggest') {
      if (this.dryRunSuggestions) {
        const dry = this.tryApply(state, body, ctx);
        if (!dry.ok) return reject(dry.code, dry.message);
      }
      const suggestionId = this.newId();
      const wrapped: OpBody = {
        type: 'suggestion.create',
        suggestion: { id: suggestionId, authorUserId: op.actor, ops: [body], status: 'pending', createdAt: now },
      };
      const check = authorize(state, op.actor, wrapped);
      if (check.kind !== 'allow') return reject('forbidden', check.kind === 'deny' ? check.reason : 'suggestions are not allowed');
      const res = this.tryApply(state, wrapped, ctx);
      if (!res.ok) return reject(res.code, res.message);
      const entry = { ...wrapped, opId: this.newId(), actor: op.actor, hlc: op.hlc } as Op;
      const tooLarge = this.unsendable(entry);
      if (tooLarge) return tooLarge;
      const done = this.commit('suggestion', entry, op.actor, res, (seq) => [
        { opId: op.opId, record: { actor: op.actor, outcome: { kind: 'suggested', suggestionId, seq } } },
        { opId: entry.opId, record: { actor: null, outcome: { kind: 'applied', seq } } },
      ]);
      return done.kind === 'applied' ? { kind: 'suggested', suggestionId, seq: done.seq } : done;
    }

    const tooLarge = this.unsendable(op);
    if (tooLarge) return tooLarge;
    const res = this.tryApply(state, body, ctx);
    if (!res.ok) return reject(res.code, res.message);
    return this.commit('op', op, op.actor, res, (seq) => [{ opId: op.opId, record: { actor: op.actor, outcome: { kind: 'applied', seq } } }]);
  }

  private undoRequest(opId: string, undoOpId: string, requester: UserId): Outcome {
    if (opId === undoOpId) return reject('invalid', 'undoOpId must be a new id, not the opId being undone');
    const prior = this.outcomeRecord(undoOpId);
    if (prior) {
      return prior.actor === requester && prior.undoOf === opId ? prior.outcome : reject('conflict', 'undoOpId already used by another request');
    }
    const head = this._seq;
    let outcome: Outcome;
    try {
      outcome = this.decideUndo(opId, undoOpId, requester);
    } catch (err) {
      if (err instanceof StoreFailure || this._seq !== head) throw err;
      this.internalError(err);
      outcome = reject('invalid', 'internal error while processing the undo');
    }
    if (outcome.kind === 'rejected') this.saveOutcome(undoOpId, { actor: requester, outcome, undoOf: opId });
    return outcome;
  }

  private decideUndo(opId: string, undoOpId: string, requester: UserId): Outcome {
    const found = this.undoTarget(opId);
    if (!found) return reject('not-found', 'no undo history for this op (unknown, not applied, or outside the history window)');
    const [target, ...later] = found;
    if (!target) return reject('not-found', 'no undo history for this op');
    const state = this._state;
    const member = activeMember(state, requester);
    if (!member) return reject('forbidden', 'not a member of this tree');
    if (target.entry.actor !== requester && member.role !== 'owner' && member.role !== 'admin') {
      return reject('forbidden', 'only the author of an op or an admin can undo it');
    }
    // Nothing to replay: undoing it would only log empty entries, and could be repeated forever.
    if (target.inverse.length === 0) return reject('not-found', 'the op changed nothing, so there is nothing to undo');
    const conflicting = (keys: Set<string>): boolean => later.some((c) => [...keys].some((k) => c.keys.has(k)));
    if (conflicting(target.keys)) return reject('undo-conflict', 'a later op changed a record this undo would change');
    const [only] = target.inverse;
    const body: OpBody = target.inverse.length === 1 && only ? only : { type: 'batch', ops: target.inverse };
    const auth = authorizeUndo(state, requester, body);
    if (auth.kind !== 'allow') return reject('forbidden', auth.kind === 'deny' ? auth.reason : 'not allowed');
    const entry = { ...body, opId: undoOpId, actor: requester, hlc: this.tick() } as Op;
    const res = this.tryApply(state, body, contextOf(entry));
    if (!res.ok) return reject(res.code, res.message);
    const diff = diffStates(state, res.state);
    if (conflicting(commitKeys(diff))) return reject('undo-conflict', 'a later op changed a record this undo would change');
    const tooLarge = this.unsendable(entry);
    if (tooLarge) return tooLarge;
    return this.commit(
      'undo',
      entry,
      requester,
      res,
      (seq) => [{ opId: undoOpId, record: { actor: requester, outcome: { kind: 'applied', seq }, undoOf: opId } }],
      diff,
    );
  }

  /** The commit an undo of `opId` replays, followed by every later commit; undefined when not undoable. */
  private undoTarget(opId: string): Commit[] | undefined {
    const rec = this.outcomeRecord(opId);
    let seq: number | undefined = rec && rec.outcome.kind !== 'rejected' ? rec.outcome.seq : undefined;
    if (seq === undefined) seq = this.recent.find((c) => c.entry.opId === opId)?.entry.seq;
    if (seq === undefined || seq > this._seq || this._seq - seq >= this.limits.historyWindow) return undefined;
    const commits = this.commitsAfter(seq - 1);
    return commits && commits[0]?.entry.seq === seq ? commits : undefined;
  }

  private unsendable(entry: Op): Outcome | null {
    return fitsInOneMessage({ ...entry, seq: this._seq + 1 }, this.limits.maxMessageBytes)
      ? null
      : reject('invalid', `op is too large to broadcast: with its seq it exceeds ${this.limits.maxMessageBytes} bytes`);
  }

  private tryApply(state: TreeState, body: OpBody, ctx: { actor: UserId; now: number }): Applied {
    try {
      const r = applyOp(state, body, ctx);
      return { ok: true, state: r.state, inverse: r.inverse };
    } catch (err) {
      if (err instanceof OpError) return { ok: false, code: err.code, message: clip(err.message) };
      this.internalError(err);
      return { ok: false, code: 'invalid', message: 'internal error while applying the op' };
    }
  }

  /**
   * Stores, adopts and broadcasts one applied entry, unless the policy hook
   * refuses it. Returns the applied outcome (with the entry's seq) or the rejection.
   */
  private commit(
    source: CommitSource,
    op: Op,
    actor: UserId,
    res: Extract<Applied, { ok: true }>,
    outcomes: (seq: number) => OutcomeEntry[],
    precomputed?: StateDiff,
  ): Extract<Outcome, { kind: 'applied' | 'rejected' }> {
    const seq = this._seq + 1;
    const entry = { ...op, seq } as SeqOp;
    const before = this._state;
    const after = res.state;
    const diff = precomputed ?? diffStates(before, after);
    if (this.hooks.policy) {
      let verdict: ReturnType<NonNullable<EngineHooks['policy']>>;
      try {
        verdict = this.hooks.policy({ source, entry, actor, before, after, changes: diff.changes, ...(diff.settings ? { settings: diff.settings } : {}) });
      } catch (err) {
        this.internalError(err);
        return { kind: 'rejected', code: 'invalid', message: 'internal error in the server policy' };
      }
      if (verdict) return { kind: 'rejected', code: verdict.code, message: clip(String(verdict.message)) };
    }
    const today = this.todayFn();
    const record: CommitRecord = { entry, inverse: res.inverse, changes: diff.changes, day: today, ...(diff.settings ? { settings: diff.settings } : {}) };
    const recorded = outcomes(seq);
    if (this.store) {
      try {
        this.store.commit({ ...record, source, outcomes: recorded });
      } catch (err) {
        throw new StoreFailure(err);
      }
    }
    this._state = after;
    this._seq = seq;
    this.headDay = today;
    const commit: Commit = { ...record, keys: commitKeys(record) };
    this.recent.push(commit);
    if (this.recent.length > this.kept()) this.recent.splice(0, this.recent.length - this.kept());
    for (const o of recorded) this.cacheOutcome(o.opId, o.record);
    this.broadcast(commit, before, today);
    const members = diff.changes.filter((c) => c.entity === 'member');
    const claims = diff.changes.filter((c) => c.entity === 'claim');
    if (this.hooks.onGovernanceChange && (members.length || claims.length || diff.settings)) {
      try {
        this.hooks.onGovernanceChange({ seq, entry, source, members, claims, ...(diff.settings ? { settings: diff.settings } : {}) });
      } catch (err) {
        this.internalError(err);
      }
    }
    return { kind: 'applied', seq };
  }

  // ───────────── projection per connection ─────────────

  private broadcast(commit: Commit, before: TreeState, today: Today): void {
    for (const conn of [...this.conns.values()]) {
      if (conn.closed || conn.sentSeq === null) continue;
      if (!activeMember(this._state, conn.userId)) {
        this.error(conn, 'forbidden', 'no longer a member of this tree', true);
        continue;
      }
      this.advance(conn, commit, before, today);
    }
  }

  /** Brings a connection at seq − 1 to the new head with one projected op, or a snapshot. */
  private advance(conn: Conn, commit: Commit, before: TreeState, today: Today): void {
    const entry = commit.entry;
    if (conn.sentSeq !== entry.seq - 1) {
      // Only a restored connection whose metadata lagged can be elsewhere.
      this.catchUp(conn, conn.sentSeq, { day: conn.day, exact: true }, today, entry);
      return;
    }
    if (!sameDay(conn.day, today) && !this.alignDay(conn, before, today)) {
      this.snapshot(conn, 'day', today, entry);
      return;
    }
    const body = bodyOf(entry);
    if (opAffectsVisibility(body)) {
      this.snapshot(conn, 'visibility', today, entry);
      return;
    }
    const shadow = conn.shadow ?? projectState(before, conn.userId, today);
    const projected = projectOp(body, this._state, conn.userId, today, before) ?? EMPTY_BATCH;
    let next: TreeState;
    try {
      next = applyOp(shadow, projected, contextOf(entry)).state;
    } catch {
      this.snapshot(conn, 'apply-failed', today, entry);
      return;
    }
    if (this.verify) {
      const expected = projectState(this._state, conn.userId, today);
      if (!jsonEqual(next, expected)) {
        this.snapshot(conn, 'mismatch', today, entry);
        return;
      }
      next = expected;
    }
    const out = { ...projected, opId: entry.opId, actor: entry.actor, hlc: entry.hlc, seq: entry.seq } as SeqOp;
    if (!fitsInOneMessage(out, this.limits.maxMessageBytes)) {
      this.snapshot(conn, 'oversized', today, entry);
      return;
    }
    this.send(conn, { t: 'ops', ops: [out] });
    this.stats.ops++;
    conn.shadow = next;
    conn.sentSeq = entry.seq;
    this.emitMeta(conn);
  }

  /**
   * A connection holding `state` (the state at its sentSeq) projected for
   * another day: when its projection is the same today, records today as its
   * day and returns true; otherwise it needs a snapshot.
   */
  private alignDay(conn: Conn, state: TreeState, today: Today): boolean {
    if (!conn.day) return false;
    const held = conn.shadow ?? projectState(state, conn.userId, conn.day);
    const fresh = projectState(state, conn.userId, today);
    if (!jsonEqual(held, fresh)) return false;
    conn.day = today;
    conn.shadow = fresh;
    this.emitMeta(conn);
    return true;
  }

  /**
   * Brings a client holding the projection of the state at `lastSeq` (projected
   * on `held.day`; `exact` when that day is known for sure, otherwise it may be
   * any day from then until today) to the head: with projected ops when the log
   * entries after lastSeq are available, else with a snapshot.
   */
  private catchUp(conn: Conn, lastSeq: number | null, held: { day: Today | undefined; exact: boolean }, today: Today, trigger?: SeqOp): void {
    const head = this._seq;
    if (lastSeq === null) return this.snapshot(conn, 'hello', today, trigger);
    if (lastSeq > head || head - lastSeq > this.limits.maxCatchUp || !held.day) return this.snapshot(conn, 'catch-up', today, trigger);
    const commits = lastSeq === head ? [] : this.commitsAfter(lastSeq);
    if (!commits) return this.snapshot(conn, 'catch-up', today, trigger);
    // states[i] is the state at lastSeq + i, rewound from the head with the records each commit stored.
    const states: TreeState[] = new Array<TreeState>(commits.length + 1);
    states[commits.length] = this._state;
    for (let i = commits.length - 1; i >= 0; i--) states[i] = applyImages(states[i + 1] as TreeState, commits[i] as Commit, 'previous');
    const start = states[0] as TreeState;
    let shadow = projectState(start, conn.userId, today);
    if (!sameDay(held.day, today)) {
      // Minors only ever come of age, so a projection that is the same on both days was the
      // same on every day in between: whichever of them the client got it on, it holds this one.
      if (!jsonEqual(projectState(start, conn.userId, held.day), shadow)) return this.snapshot(conn, held.exact ? 'day' : 'catch-up', today, trigger);
    }
    const out: SeqOp[] = [];
    for (const [i, c] of commits.entries()) {
      const body = bodyOf(c.entry);
      if (opAffectsVisibility(body)) return this.snapshot(conn, 'visibility', today, c.entry);
      const projected = projectOp(body, states[i + 1] as TreeState, conn.userId, today, states[i]) ?? EMPTY_BATCH;
      try {
        shadow = applyOp(shadow, projected, contextOf(c.entry)).state;
      } catch {
        return this.snapshot(conn, 'apply-failed', today, c.entry);
      }
      const o = { ...projected, opId: c.entry.opId, actor: c.entry.actor, hlc: c.entry.hlc, seq: c.entry.seq } as SeqOp;
      if (!fitsInOneMessage(o, this.limits.maxMessageBytes)) return this.snapshot(conn, 'oversized', today, c.entry);
      out.push(o);
    }
    if (this.verify && out.length > 0) {
      const expected = projectState(this._state, conn.userId, today);
      if (!jsonEqual(shadow, expected)) return this.snapshot(conn, 'mismatch', today, commits[commits.length - 1]?.entry);
      shadow = expected;
    }
    const { chunks } = chunkOps(out, MAX_OPS_PER_MESSAGE, this.limits.maxMessageBytes);
    for (const chunk of chunks) {
      if (conn.closed) return;
      this.send(conn, { t: 'ops', ops: chunk });
    }
    this.stats.ops += out.length;
    conn.shadow = shadow;
    conn.sentSeq = head;
    conn.day = today;
    this.emitMeta(conn);
  }

  private snapshot(conn: Conn, reason: SnapshotReason, today: Today, entry?: SeqOp): void {
    const head = this._seq;
    const state = projectState(this._state, conn.userId, today);
    const enc = encodeSnapshot(head, state);
    if (!enc.ok || enc.stateBytes > this.limits.maxSnapshotBytes) {
      this.error(conn, 'snapshot-too-large', `your view of this tree is ${enc.stateBytes} bytes; at most ${this.limits.maxSnapshotBytes} can be sent`, true);
      return;
    }
    for (const m of enc.messages) {
      if (conn.closed) return;
      this.send(conn, m.msg, m.raw);
    }
    this.stats.snapshots[reason]++;
    if (enc.messages.length > 1) {
      this.stats.chunkedSnapshots++;
      this.stats.snapshotChunks += enc.messages.length;
    }
    conn.shadow = state;
    conn.sentSeq = head;
    conn.day = today;
    this.emitMeta(conn);
    if (this.hooks.onSnapshot) {
      try {
        this.hooks.onSnapshot({
          connId: conn.id,
          userId: conn.userId,
          seq: head,
          reason,
          ...(entry ? { entry } : {}),
          messages: enc.messages.length,
          bytes: enc.stateBytes,
        });
      } catch (err) {
        this.internalError(err);
      }
    }
  }

  private send(conn: Conn, msg: ServerMessage, raw?: string): void {
    if (conn.closed) return;
    try {
      if (raw === undefined) conn.sink.send(msg);
      else conn.sink.send(msg, raw);
    } catch (err) {
      // A socket that cannot take messages is gone; the client resyncs when it reconnects.
      this.internalError(err);
      this.drop(conn);
    }
  }

  private error(conn: Conn, code: WsErrorCode, message: string, close: boolean): void {
    this.send(conn, { t: 'error', code, message: clip(message) });
    if (close && !conn.closed) {
      this.drop(conn);
      try {
        conn.sink.close?.();
      } catch (err) {
        this.internalError(err);
      }
    }
  }

  private drop(conn: Conn): void {
    if (conn.closed) return;
    conn.closed = true;
    if (this.conns.get(conn.id) === conn) this.conns.delete(conn.id);
  }

  // ───────────── history, outcomes, clock ─────────────

  private kept(): number {
    return Math.max(this.limits.historyWindow, this.limits.maxCatchUp);
  }

  /** The commits after `afterSeq` up to the head, from memory or the loader; undefined when not all are available. */
  private commitsAfter(afterSeq: number): Commit[] | undefined {
    if (afterSeq >= this._seq) return [];
    const first = this.recent[0]?.entry.seq ?? this._seq + 1;
    if (afterSeq + 1 >= first) return this.recent.slice(afterSeq + 1 - first);
    const older = this.loader?.commits?.(afterSeq, first - 1);
    if (!older || older.length !== first - 1 - afterSeq) return undefined;
    for (const [i, c] of older.entries()) if (c.entry.seq !== afterSeq + 1 + i) return undefined;
    return [...older.map((c) => ({ ...c, keys: commitKeys(c) })), ...this.recent];
  }

  /** The commit record of log entry `seq` (1..head), from memory or one loader read; undefined when not available. */
  private commitAt(seq: number): CommitRecord | undefined {
    if (!isInt(seq) || seq < 1 || seq > this._seq) return undefined;
    const first = this.recent[0]?.entry.seq ?? this._seq + 1;
    if (seq >= first) return this.recent[seq - first];
    const one = this.loader?.commits?.(seq - 1, seq);
    const c = one?.length === 1 ? one[0] : undefined;
    return c && c.entry.seq === seq ? c : undefined;
  }

  /** The day `seq` became the head, when known. */
  private dayOf(seq: number): Today | undefined {
    if (seq === this._seq) return this.headDay;
    if (seq === 0) return this.initialDay;
    return this.commitAt(seq)?.day;
  }

  private outcomeRecord(opId: string): OutcomeRecord | undefined {
    const r = this.outcomes.get(opId);
    if (r || !this.loader?.outcome) return r;
    const loaded = this.loader.outcome(opId);
    if (loaded) this.cacheOutcome(opId, loaded);
    return loaded;
  }

  private cacheOutcome(opId: string, record: OutcomeRecord): void {
    this.outcomes.delete(opId);
    this.outcomes.set(opId, record);
    // Without a loader the outcomes are the only copy: keep them all.
    if (!this.loader?.outcome) return;
    for (const oldest of this.outcomes.keys()) {
      if (this.outcomes.size <= this.limits.outcomeCache) break;
      this.outcomes.delete(oldest);
    }
  }

  private saveOutcome(opId: string, record: OutcomeRecord): void {
    if (this.store) {
      try {
        this.store.recordOutcome(opId, record);
      } catch (err) {
        throw new StoreFailure(err);
      }
    }
    this.cacheOutcome(opId, record);
  }

  /**
   * HLC for an entry the engine authors: after the head entry's clock (so it is
   * the same on an engine rebuilt from storage) and at least the wall clock.
   */
  private tick(): string {
    const head = this.commitAt(this._seq)?.entry.hlc;
    let prev: string | null = null;
    if (head !== undefined) {
      try {
        parseHlc(head);
        prev = head;
      } catch {
        prev = null;
      }
    }
    return hlcTick(prev, this.nodeId, this.now());
  }

  private internalError(err: unknown): void {
    this.internalErrors.push(err);
    try {
      this.hooks.onInternalError?.(err);
    } catch {
      // A failing error hook has nowhere left to report to.
    }
  }
}
