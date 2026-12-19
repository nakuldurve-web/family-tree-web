/**
 * Local-first sync client for one tree.
 *
 * Model: `confirmed` is the server's (projected) state at log position `seq`;
 * `pending` are local ops the server has not settled yet. The optimistic view
 * is `confirmed` with every pending op re-applied in order, skipping ops that
 * no longer apply (they stay queued: the server has the final word and will
 * accept, suggest or reject each one). The server's order wins; the client
 * never reorders confirmed ops, it only replays its own queue on top.
 *
 * Settling a pending op:
 * - its opId arrives in the `ops` stream (applied by the server) → removed;
 * - `ack` whose seq is already covered by `confirmed` (a snapshot replaced the
 *   op stream, e.g. after a visibility change) → removed; a later seq is
 *   remembered until `confirmed` reaches it;
 * - `reject` / `suggested` → removed, with a 'rejected' / 'suggested' event.
 * Every pending op is resent after each hello; the server deduplicates by opId
 * and answers a duplicate with its original outcome, so resending is safe.
 *
 * Undo is server-side (protocol 2): undo(opId) queues an entry whose opId is a
 * fresh undoOpId and whose body is the inverse this client knows, shown
 * optimistically; on the wire the entry is an `undo` message, sent in queue
 * order with the ops, and the server replays its own stored inverse. The entry
 * settles like an op: by its undoOpId in the `ops` stream, an `ack`, or a
 * `reject` (then reported with `undoOf`).
 *
 * Every server message goes through a SnapshotAssembler, so a snapshot sent as
 * `snapshot-chunk` messages is applied once, whole; a broken chunk sequence is a
 * protocol error after which the client reconnects.
 *
 * Queued ops leave the queue only on a server verdict, or when a stored op can
 * no longer be sent (it fails the wire schema or the size limit). Guarding that:
 * stored data that could not be read is never saved over (the read is retried
 * first), data stored for another user is neither loaded nor overwritten while it
 * holds their unsent ops, and a welcome for another user stops the client before
 * that connection's rejections of our ops are processed.
 */
import {
  applyOp,
  compareHlc,
  hlcReceive,
  hlcTick,
  OpError,
  type Op,
  type OpBody,
  type Role,
  type SeqOp,
  type TreeState,
  type UserId,
} from '@ft/core';
import {
  ClientOpSchema,
  IdSchema,
  OpSchema,
  PROTOCOL_VERSION,
  SnapshotAssembler,
  UuidSchema,
  type ServerMessage,
  type WsErrorCode,
} from '@ft/api-contract';
import type {
  PersistedTree,
  ResyncReason,
  StateCause,
  SyncClientOptions,
  SyncEvent,
  SyncStatus,
  SyncStorage,
  Transport,
  TransportStatus,
} from './types';
import { UNSYNCED_SEQ } from './types';
import { parsePersistedTree } from './storage';
import { Persister } from './internal/persister';
import { queueStorageTask } from './internal/io';
import {
  MAX_OP_BYTES,
  bodyOf,
  chunkOps,
  contextOf,
  describeIssues,
  normalizeBody,
  opBytes,
  placeholderState,
} from './internal/ops';

/** Connection errors after which reconnecting cannot help; the client stops until start() is called again. */
const FATAL_ERRORS: ReadonlySet<WsErrorCode> = new Set<WsErrorCode>(['unsupported-protocol', 'unauthorized', 'forbidden', 'not-found', 'snapshot-too-large']);

const EMPTY_BATCH: OpBody = { type: 'batch', ops: [] };

const DEFAULT_HISTORY_LIMIT = 1000;

interface View {
  state: TreeState;
  /** opIds of pending ops that failed to apply on the current base. */
  skipped: readonly string[];
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class SyncClient {
  readonly treeId: string;
  readonly userId: UserId;
  readonly nodeId: string;

  private readonly storage: SyncStorage;
  private readonly transport: Transport;
  private readonly clock: () => number;
  private readonly newOpId: () => string;
  private readonly historyLimit: number;

  private base: TreeState = placeholderState();
  /** False until a snapshot (or persisted confirmed state) exists; hello then sends lastSeq null. */
  private hasBase = false;
  private _seq = 0;
  /** Replaced, never mutated, so arrays handed out by `pending` stay stable. */
  private _pending: readonly Op[] = [];
  private hlc: string | null = null;
  private _status: SyncStatus = 'closed';
  private _role: Role | null = null;
  private view: View | null = null;

  /** opId → seq from `ack`s whose seq `confirmed` has not reached yet. */
  private readonly acked = new Map<string, number>();
  /** opId → inverse bodies, oldest first (bounded by historyLimit): what undo shows until the server answers. */
  private readonly inverses = new Map<string, OpBody[]>();
  /** undoOpId → the opId it undoes, for queued server-side undos (their entries sit in `_pending`). */
  private readonly undoTargets = new Map<string, string>();
  /** Reassembles chunked snapshots; reset whenever the connection changes. */
  private readonly assembler = new SnapshotAssembler();
  /** A resync hello is outstanding: further gaps are expected until the server's welcome answers it. */
  private awaitingResync = false;
  /** The confirmed copy diverged from the server: the next hello asks for a full snapshot. */
  private forceSnapshot = false;

  private readonly listeners = new Set<(e: SyncEvent) => void>();
  private detachers: Array<() => void> = [];
  private running = false;
  /** Bumped by start/stop so a start() that is still loading can tell it was superseded. */
  private generation = 0;
  private startPromise: Promise<void> | null = null;
  private loadPromise: Promise<void> | null = null;
  private loaded = false;
  private dirtyBeforeLoad = false;
  /**
   * What is known about the stored copy: 'unread' until a read succeeds (a failed
   * read is retried before every save, so a transient error never leads to the
   * stored queue being overwritten); 'foreign' when it holds another user's unsent
   * ops, which this client must neither load nor overwrite.
   */
  private store: 'unread' | 'ok' | 'foreign' = 'unread';
  /** The transport's last reported status (the client's own status lags it during a handshake). */
  private transportStatus: TransportStatus = 'closed';
  /** Handshakes in progress (they nest only with synchronous transports); submit() then leaves sending to them. */
  private handshaking = 0;
  private readonly persister: Persister;

  constructor(opts: SyncClientOptions) {
    if (typeof opts.treeId !== 'string' || opts.treeId.length === 0) throw new RangeError('treeId must be a non-empty string');
    if (!IdSchema.safeParse(opts.userId).success) throw new RangeError('userId must be a valid id');
    if (!IdSchema.safeParse(opts.nodeId).success) throw new RangeError('nodeId must be a valid id (1-64 URL-safe characters)');
    const limit = opts.historyLimit ?? DEFAULT_HISTORY_LIMIT;
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('historyLimit must be a non-negative integer');
    this.treeId = opts.treeId;
    this.userId = opts.userId;
    this.nodeId = opts.nodeId;
    this.storage = opts.storage;
    this.transport = opts.transport;
    this.clock = opts.now ?? Date.now;
    this.newOpId = opts.newOpId ?? (() => globalThis.crypto.randomUUID());
    this.historyLimit = limit;
    this.persister = new Persister(
      () => this.save(),
      (err) => this.emit({ type: 'error', code: 'storage', message: `could not save: ${errorText(err)}`, fatal: false }),
      (run) => queueStorageTask(this.treeId, run),
    );
  }

  // ───────────── read side ─────────────

  /** Optimistic view: `confirmed` with the pending ops that still apply. */
  get state(): TreeState {
    return this.currentView().state;
  }

  /** The server's state (as projected for this user) at `seq`; an empty placeholder before the first sync. */
  get confirmed(): TreeState {
    return this.base;
  }

  get seq(): number {
    return this._seq;
  }

  get pending(): readonly Op[] {
    return this._pending;
  }

  get status(): SyncStatus {
    return this._status;
  }

  /** Whether `confirmed` holds real server state (a snapshot was received or loaded). */
  get synced(): boolean {
    return this.hasBase;
  }

  /** This user's role as reported by the server's last welcome. */
  get role(): Role | null {
    return this._role;
  }

  /** opIds of pending ops that currently fail on the confirmed state (left out of `state`). */
  get skipped(): readonly string[] {
    return this.currentView().skipped;
  }

  subscribe(listener: (event: SyncEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // ───────────── lifecycle ─────────────

  /** Loads persisted state (once), then attaches to the transport and connects. */
  start(): Promise<void> {
    if (this.startPromise) return this.startPromise;
    this.running = true;
    const gen = ++this.generation;
    this.startPromise = (async () => {
      this.loadPromise ??= this.load();
      await this.loadPromise;
      if (gen !== this.generation) return;
      this.attach();
      try {
        this.transport.connect();
      } catch (err) {
        // Detach and forget this attempt, so a later start() tries again.
        if (gen === this.generation) this.stop();
        throw err;
      }
      // A transport that was already open or connecting emits no event for connect(): catch up with it.
      const s = this.transport.status;
      if (gen === this.generation && s !== undefined && s !== this.transportStatus) this.onTransportStatus(s);
    })();
    return this.startPromise;
  }

  /**
   * Detaches from and closes the transport. State and the queue are kept; start()
   * resumes. A save already scheduled still runs; another SyncClient for the same
   * tree in this realm loads only after it.
   */
  stop(): void {
    this.generation++;
    this.running = false;
    this.startPromise = null;
    this.awaitingResync = false;
    this.transportStatus = 'closed';
    this.assembler.reset();
    for (const detach of this.detachers) detach();
    this.detachers = [];
    try {
      this.transport.close();
    } catch {
      // A transport that fails to close is already as closed as we can make it.
    }
    this.setStatus('closed');
  }

  /** Resolves once everything changed so far has been handed to storage. */
  async flush(): Promise<void> {
    if (this.loadPromise) await this.loadPromise;
    await this.persister.flush();
  }

  /** Sends a keep-alive ping when connected. */
  ping(): void {
    if (this._status === 'open') this.send({ t: 'ping' });
  }

  // ───────────── write side ─────────────

  /**
   * Authors an op (opId, actor = this user, HLC), applies it optimistically and
   * queues it; sends it at once when connected. Throws OpError (synchronously,
   * nothing queued) when the body is malformed for the wire or does not apply
   * to the current optimistic state.
   */
  submit(body: OpBody): Op {
    let normalized: OpBody;
    try {
      normalized = normalizeBody(body);
    } catch (err) {
      throw new OpError('invalid', `op is not JSON-serialisable: ${errorText(err)}`);
    }
    const hlc = hlcTick(this.hlc, this.nodeId, this.clock());
    const opId = this.newOpId();
    if (!UuidSchema.safeParse(opId).success) throw new RangeError('newOpId must return a UUID');
    // The client schema: projection-only bodies (entity.forget, suggestions with hiddenOps) are refused.
    const parsed = ClientOpSchema.safeParse({ ...normalized, opId, actor: this.userId, hlc });
    if (!parsed.success) throw new OpError('invalid', describeIssues(parsed.error.issues));
    const op = parsed.data as Op;
    const bytes = opBytes(op);
    if (bytes > MAX_OP_BYTES) throw new OpError('invalid', `op is ${bytes} bytes; at most ${MAX_OP_BYTES} fit in one message`);

    const cur = this.currentView();
    const res = applyOp(cur.state, bodyOf(op), contextOf(op));

    this.hlc = hlc;
    this._pending = [...this._pending, op];
    this.view = { state: res.state, skipped: cur.skipped };
    this.remember(op.opId, res.inverse);
    this.persist();
    // Send before notifying: a listener that submits in response must not overtake this op on the wire.
    // During a handshake the handshake sends it, after the rest of the queue.
    if (this._status === 'open' && this.handshaking === 0) this.sendOps([op]);
    this.emit({ type: 'state', cause: 'local' });
    return op;
  }

  /**
   * Asks the server to undo an op (server-side undo, protocol 2): queues an
   * entry with a fresh opId (the undoOpId), sent as `{ t: 'undo', opId,
   * undoOpId }` in queue order, and shows the inverse this client knows until the
   * server answers. The server replays its own stored inverse (authored by this
   * user) or rejects the undo ('not-found', 'forbidden', 'undo-conflict', …),
   * which rolls the shown inverse back and emits 'rejected' with `undoOf`.
   *
   * The inverse shown is the one computed on the optimistic state just before a
   * pending op, or when a confirmed op was applied here; for an op the server
   * turned into a suggestion, withdrawing that suggestion. Returns the queued
   * entry, or null (nothing sent) when this client knows of nothing to undo: an
   * unknown op (or one beyond historyLimit), a rejected op, a pending op that
   * currently does not apply, or an op that changed nothing. Throws OpError when
   * the inverse does not apply to the current optimistic state, except when it
   * fails only because a record is missing from this copy ('not-found'): a
   * projected copy may never hold it (a non-editor forgets the tombstone of their
   * own delete), so the undo is still sent and nothing is shown until the server answers.
   */
  undo(opId: string): Op | null {
    const idx = this._pending.findIndex((p) => p.opId === opId);
    let inverse: OpBody[] | undefined;
    if (idx >= 0) {
      let state = this.base;
      for (const p of this._pending.slice(0, idx)) state = tryApply(state, p) ?? state;
      const target = this._pending[idx];
      if (!target) return null;
      try {
        inverse = applyOp(state, bodyOf(target), contextOf(target)).inverse;
      } catch {
        return null;
      }
    } else inverse = this.inverses.get(opId);
    if (!inverse || inverse.length === 0) return null;
    const [only] = inverse;
    const shown = inverse.length === 1 && only ? only : ({ type: 'batch', ops: inverse } as OpBody);

    const hlc = hlcTick(this.hlc, this.nodeId, this.clock());
    const undoOpId = this.newOpId();
    if (!UuidSchema.safeParse(undoOpId).success) throw new RangeError('newOpId must return a UUID');
    // The shown body is never sent, so it only has to be a valid op (it may hold projected shapes).
    const parsed = OpSchema.safeParse({ ...normalizeBody(shown), opId: undoOpId, actor: this.userId, hlc });
    const nothing = { ...EMPTY_BATCH, opId: undoOpId, actor: this.userId, hlc } as Op;
    let entry: Op = parsed.success ? parsed.data : nothing;
    const cur = this.currentView();
    let res: ReturnType<typeof applyOp>;
    try {
      res = applyOp(cur.state, bodyOf(entry), contextOf(entry));
    } catch (err) {
      // A record the inverse needs is missing from this copy. The copy is a projection that may
      // never hold it (a non-editor forgets the tombstones of their own deletes), so that proves
      // nothing: the server, which holds the record, decides. Nothing is shown meanwhile.
      if (!(err instanceof OpError) || err.code !== 'not-found') throw err;
      entry = nothing;
      res = applyOp(cur.state, bodyOf(entry), contextOf(entry));
    }

    this.hlc = hlc;
    this._pending = [...this._pending, entry];
    this.undoTargets.set(undoOpId, opId);
    this.view = { state: res.state, skipped: cur.skipped };
    this.remember(undoOpId, res.inverse);
    this.persist();
    if (this._status === 'open' && this.handshaking === 0) this.sendQueue([entry]);
    this.emit({ type: 'state', cause: 'local' });
    return entry;
  }

  // ───────────── transport events ─────────────

  private attach(): void {
    this.detachers.push(
      this.transport.onStatus((s) => this.onTransportStatus(s)),
      this.transport.onMessage((m) => this.onServerMessage(m)),
    );
  }

  private onTransportStatus(s: TransportStatus): void {
    if (!this.running) return;
    this.transportStatus = s;
    // A chunked snapshot never continues on another connection.
    this.assembler.reset();
    if (s !== 'open') this.awaitingResync = false;
    // Handshake before announcing 'open', so a listener that submits on 'open' cannot overtake the hello.
    if (s === 'open') {
      this.handshake();
      // A synchronous transport may have closed, or a listener stopped the client, meanwhile.
      if (!this.running || this.transportStatus !== 'open') return;
    }
    this.setStatus(s);
  }

  private onServerMessage(raw: ServerMessage): void {
    if (!this.running) return;
    const step = this.assembler.push(raw);
    if (step.status === 'pending') return;
    if (step.status === 'error') {
      this.emit({ type: 'error', code: 'protocol', message: `snapshot ${step.error.code}: ${step.error.message}`, fatal: false });
      this.reconnect();
      return;
    }
    const msg = step.msg;
    switch (msg.t) {
      case 'welcome':
        if (msg.userId !== this.userId) {
          // The connection is signed in as someone else. Going on would replace this
          // user's state with theirs and get every queued op rejected (its actor is not
          // the connected user), i.e. lost; stop with the queue intact instead.
          this.emit({
            type: 'error',
            code: 'unauthorized',
            message: `the connection is signed in as ${msg.userId}, not ${this.userId}`,
            fatal: true,
          });
          this.stop();
          return;
        }
        // The server answered our latest hello: anything after this is catch-up or live.
        this.awaitingResync = false;
        this._role = msg.role;
        this.emit({
          type: 'welcome',
          role: msg.role,
          userId: msg.userId,
          seq: msg.seq,
          ...(msg.personId !== undefined ? { personId: msg.personId } : {}),
        });
        return;
      case 'snapshot':
        this.onSnapshot(msg.seq, msg.state);
        return;
      case 'snapshot-chunk':
        return; // consumed by the assembler
      case 'ops':
        this.onOps(msg.ops);
        return;
      case 'ack':
        this.onAck(msg.opId, msg.seq);
        return;
      case 'reject': {
        const { code, message } = msg;
        const undoOf = this.undoTargets.get(msg.opId);
        this.settle(msg.opId, 'rejected', (op) => ({ type: 'rejected', op, code, message, ...(undoOf !== undefined ? { undoOf } : {}) }));
        return;
      }
      case 'suggested': {
        const { suggestionId } = msg;
        const settled = this.settle(msg.opId, 'suggested', (op) => ({ type: 'suggested', op, suggestionId }));
        // Undoing it later withdraws the suggestion (what the server's undo does too).
        if (settled) this.remember(msg.opId, [{ type: 'suggestion.decide', id: suggestionId, status: 'withdrawn' }]);
        return;
      }
      case 'error': {
        const fatal = FATAL_ERRORS.has(msg.code);
        this.emit({ type: 'error', code: msg.code, message: msg.message, fatal });
        if (fatal) this.stop();
        return;
      }
      case 'pong':
        return;
    }
  }

  private onSnapshot(seq: number, state: TreeState): void {
    this.base = state;
    this._seq = seq;
    this.hasBase = true;
    this.forceSnapshot = false;
    this.awaitingResync = false;
    this.settleAcked();
    this.view = null;
    this.persist();
    this.emit({ type: 'state', cause: 'snapshot' });
  }

  private onOps(ops: readonly SeqOp[]): void {
    let applied = 0;
    let settled = false;
    for (const op of ops) {
      if (!this.hasBase) {
        this.requestResync('no-base');
        break;
      }
      if (op.seq <= this._seq) {
        // Already in `confirmed` (e.g. a snapshot covered it): its opId still settles the queue.
        if (this.dropPending(op.opId)) settled = true;
        continue;
      }
      if (op.seq !== this._seq + 1) {
        this.requestResync('gap');
        break;
      }
      let res;
      try {
        res = applyOp(this.base, bodyOf(op), contextOf(op));
      } catch (err) {
        this.emit({ type: 'error', code: 'apply', message: `confirmed op ${op.seq} does not apply: ${errorText(err)}`, fatal: false });
        this.forceSnapshot = true;
        this.requestResync('diverged');
        break;
      }
      this.base = res.state;
      this._seq = op.seq;
      this.view = null;
      this.remember(op.opId, res.inverse);
      this.observe(op.hlc);
      this.dropPending(op.opId);
      applied++;
    }
    if (applied === 0 && !settled) return;
    if (this.settleAcked() || settled) this.view = null;
    this.persist();
    this.emit({ type: 'state', cause: applied > 0 ? 'remote' : 'ack' });
  }

  /** Removes a pending op the server applied. Returns whether it was queued. */
  private dropPending(opId: string): boolean {
    this.acked.delete(opId);
    this.undoTargets.delete(opId);
    if (!this._pending.some((p) => p.opId === opId)) return false;
    this._pending = this._pending.filter((p) => p.opId !== opId);
    return true;
  }

  private onAck(opId: string, seq: number): void {
    if (!this._pending.some((p) => p.opId === opId)) return;
    this.acked.set(opId, seq);
    if (this.settleAcked()) {
      this.view = null;
      this.persist();
      this.emit({ type: 'state', cause: 'ack' });
    }
  }

  /** Drops pending ops whose ack seq `confirmed` has reached. Returns whether any were dropped. */
  private settleAcked(): boolean {
    if (!this.hasBase || this.acked.size === 0) return false;
    const done = new Set<string>();
    for (const [opId, seq] of this.acked) {
      if (seq <= this._seq) {
        done.add(opId);
        this.acked.delete(opId);
      }
    }
    if (done.size === 0) return false;
    for (const id of done) this.undoTargets.delete(id);
    const before = this._pending.length;
    this._pending = this._pending.filter((p) => !done.has(p.opId));
    return this._pending.length !== before;
  }

  /** Removes a pending op the server did not apply, then reports it. Returns whether it was queued. */
  private settle(opId: string, cause: StateCause, event: (op: Op) => SyncEvent): boolean {
    const op = this._pending.find((p) => p.opId === opId);
    if (!op) return false;
    this._pending = this._pending.filter((p) => p !== op);
    this.acked.delete(opId);
    this.inverses.delete(opId);
    this.undoTargets.delete(opId);
    this.view = null;
    this.persist();
    this.emit({ type: 'state', cause });
    this.emit(event(op));
    return true;
  }

  // ───────────── sending ─────────────

  private helloSeq(): number | null {
    return this.hasBase && !this.forceSnapshot ? this._seq : null;
  }

  /** hello, then every pending op in order (the server deduplicates by opId). */
  private handshake(): void {
    const gen = this.generation;
    this.handshaking++;
    try {
      this.send({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: this.helloSeq(), clientId: this.nodeId });
      // A synchronous transport can deliver answers while the queue is being sent, and a
      // listener may submit in response: such ops go out after the queue, never between
      // its chunks (the server must see ops in the order they were made).
      const sent = new Set<string>();
      for (let batch = this._pending; batch.length > 0; batch = this._pending.filter((p) => !sent.has(p.opId))) {
        if (gen !== this.generation) return;
        for (const p of batch) sent.add(p.opId);
        this.sendQueue(batch);
      }
    } finally {
      this.handshaking--;
    }
  }

  private requestResync(reason: ResyncReason): void {
    // When not open, the next 'open' sends a hello with the right lastSeq anyway. The
    // transport's status counts, not the client's: a synchronous transport delivers
    // answers during the first handshake, before the client announces 'open'.
    if (this.awaitingResync || this.transportStatus !== 'open') return;
    this.awaitingResync = true;
    const lastSeq = this.helloSeq();
    this.handshake();
    this.emit({ type: 'resync', reason, lastSeq });
  }

  /** Sends queue entries in order: runs of ops as `ops` messages, undo entries as `undo` messages. */
  private sendQueue(entries: readonly Op[]): void {
    let run: Op[] = [];
    for (const e of entries) {
      const target = this.undoTargets.get(e.opId);
      if (target === undefined) {
        run.push(e);
        continue;
      }
      this.sendOps(run);
      run = [];
      this.send({ t: 'undo', opId: target, undoOpId: e.opId });
    }
    this.sendOps(run);
  }

  /** Drops the connection and opens a new one (after the server broke the protocol). */
  private reconnect(): void {
    const gen = this.generation;
    try {
      this.transport.close();
    } catch {
      // Closing is best effort; connect() below starts over anyway.
    }
    if (gen !== this.generation || !this.running) return;
    try {
      this.transport.connect();
    } catch (err) {
      this.emit({ type: 'error', code: 'internal', message: `reconnect failed: ${errorText(err)}`, fatal: false });
    }
  }

  private sendOps(ops: readonly Op[]): void {
    if (ops.length === 0) return;
    const { chunks, oversized } = chunkOps(ops);
    for (const chunk of chunks) this.send({ t: 'ops', ops: chunk });
    // Only possible for ops loaded from storage (submit refuses them): they can never be sent.
    for (const op of oversized) {
      this.settle(op.opId, 'rejected', (o) => ({ type: 'rejected', op: o, code: 'invalid', message: 'op is too large to send' }));
    }
  }

  private send(msg: Parameters<Transport['send']>[0]): void {
    try {
      this.transport.send(msg);
    } catch (err) {
      // The op stays queued and is resent after the next hello.
      this.emit({ type: 'error', code: 'internal', message: `send failed: ${errorText(err)}`, fatal: false });
    }
  }

  // ───────────── internals ─────────────

  private currentView(): View {
    if (this.view) return this.view;
    let state = this.base;
    const skipped: string[] = [];
    for (const op of this._pending) {
      const next = tryApply(state, op);
      if (next) state = next;
      else skipped.push(op.opId);
    }
    this.view = { state, skipped };
    return this.view;
  }

  /** Advances the local clock past a remote op's, so later local ops sort after everything seen. */
  private observe(remote: string): void {
    try {
      this.hlc = hlcReceive(this.hlc, remote, this.nodeId, this.clock());
    } catch {
      // A malformed remote clock cannot pass the wire schema; ignore it defensively.
    }
  }

  private remember(opId: string, inverse: OpBody[]): void {
    if (this.historyLimit === 0) return;
    this.inverses.delete(opId);
    this.inverses.set(opId, inverse);
    for (const oldest of this.inverses.keys()) {
      if (this.inverses.size <= this.historyLimit) break;
      this.inverses.delete(oldest);
    }
  }

  private setStatus(s: SyncStatus): void {
    if (this._status === s) return;
    this._status = s;
    this.emit({ type: 'status', status: s });
  }

  private emit(event: SyncEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (err) {
        // A failing listener must not leave the client half-updated; surface it like EventTarget does.
        queueMicrotask(() => {
          throw err;
        });
      }
    }
  }

  private persist(): void {
    if (this.loaded) this.persister.schedule();
    else this.dirtyBeforeLoad = true;
  }

  private persisted(): PersistedTree {
    const queued = new Set(this._pending.map((p) => p.opId));
    const undos = Object.fromEntries([...this.undoTargets].filter(([id]) => queued.has(id)));
    return {
      confirmed: this.base,
      seq: this.hasBase ? this._seq : UNSYNCED_SEQ,
      pending: [...this._pending],
      hlc: this.hlc,
      userId: this.userId,
      ...(Object.keys(undos).length ? { undos } : {}),
    };
  }

  /** The Persister's save: runs inside this tree's storage queue. */
  private async save(): Promise<void> {
    if (this.store === 'unread') await this.readStored();
    if (this.store === 'unread') throw new Error('stored data could not be read, so it is not overwritten');
    // Reported once when it was read; this client keeps working in memory only.
    if (this.store === 'foreign') return;
    await this.storage.save(this.treeId, this.persisted());
  }

  private async load(): Promise<void> {
    await queueStorageTask(this.treeId, () => this.readStored());
    this.loaded = true;
    if (this.dirtyBeforeLoad) {
      this.dirtyBeforeLoad = false;
      this.persister.schedule();
    }
  }

  /**
   * Reads the stored copy and merges it in: its confirmed state when this client has
   * none, and its queue ahead of ops made in memory (they are older). Runs inside the
   * tree's storage queue, from load() and, after a failed read, again before a save.
   */
  private async readStored(): Promise<void> {
    let raw: unknown;
    try {
      raw = await this.storage.load(this.treeId);
    } catch (err) {
      this.emit({ type: 'error', code: 'storage', message: `could not load: ${errorText(err)}`, fatal: false });
      return;
    }
    this.store = 'ok';
    if (raw === null || raw === undefined) return;
    const r = parsePersistedTree(raw);
    if (!r.ok) {
      // Unusable data is replaced by the next save.
      this.emit({ type: 'error', code: 'storage', message: `ignoring persisted state: ${r.message}`, fatal: false });
      return;
    }
    const p = r.value;
    // Data written for another account on this device: loading it would show that
    // user's projection to this one and resend their ops under this user's name.
    const owner = p.userId ?? p.pending.find((o) => o.actor !== this.userId)?.actor;
    if (owner !== undefined && owner !== this.userId) {
      const unsent = p.pending.length > 0;
      if (unsent) this.store = 'foreign';
      this.emit({
        type: 'error',
        code: 'storage',
        message: unsent
          ? 'stored data belongs to another user and holds their unsent edits: not loading or overwriting it'
          : 'ignoring stored data of another user',
        fatal: false,
      });
      return;
    }
    if (r.droppedOps > 0) {
      this.emit({ type: 'error', code: 'storage', message: `dropped ${r.droppedOps} invalid persisted op(s)`, fatal: false });
      if (!this.loaded) this.dirtyBeforeLoad = true;
    }
    if (!this.hasBase) {
      this.base = p.confirmed;
      this.hasBase = p.seq !== UNSYNCED_SEQ;
      this._seq = Math.max(p.seq, 0);
    }
    const known = new Set(this._pending.map((o) => o.opId));
    const restored = p.pending.filter((o) => !known.has(o.opId));
    for (const o of restored) {
      const target = p.undos?.[o.opId];
      if (target !== undefined) this.undoTargets.set(o.opId, target);
    }
    this._pending = [...restored, ...this._pending];
    if (p.hlc !== null && (this.hlc === null || compareHlc(p.hlc, this.hlc) > 0)) this.hlc = p.hlc;
    this.view = null;
    // A late read (the first one failed) can find ops this connection has not sent yet.
    if (this.loaded && this._status === 'open' && restored.length > 0) this.sendQueue(restored);
    this.emit({ type: 'state', cause: 'load' });
  }
}

/** The state after applying `op`, or null when it does not apply (any failure counts as "skip"). */
function tryApply(state: TreeState, op: Op): TreeState | null {
  try {
    return applyOp(state, bodyOf(op), contextOf(op)).state;
  } catch {
    return null;
  }
}
