/**
 * In-memory reference implementation of the server side of the sync protocol,
 * built only from @ft/core. It is what the client is tested against, and an
 * executable description of what the TreeDO must do:
 *
 * - one op log per tree with seq numbers starting at 1, idempotent by opId (a
 *   resent op gets its original outcome again and is not re-applied). An
 *   outcome belongs to the op's author: an op whose actor is not the connected
 *   user is refused without recording anything, and an opId already used by
 *   another member (or by a server-made log entry) is refused as 'conflict';
 * - authorize(): allow → apply, append, broadcast, ack; suggest → wrap the body
 *   in a suggestion.create authored by the actor (a new log entry with a
 *   server-made opId) and reply `suggested`; deny → reject 'forbidden'; ops
 *   that fail to apply are rejected with the OpError code;
 * - an op whose log entry (with its seq) would not fit in one `ops` message is
 *   rejected 'invalid' before it is applied, since it could never be broadcast;
 * - every apply uses { actor: op.actor, now: time of op.hlc }, like clients do;
 * - per connection, ops are projected for the viewer (projectOp); ops that can
 *   change visibility (opAffectsVisibility) are replaced by a fresh projected
 *   snapshot (projectState). Viewers who may not see an op get an empty batch
 *   under the same envelope so the seq stream has no holes. A projected op
 *   that outgrows one message (projections can be larger than the op, e.g. a
 *   sibling reorder with hidden siblings becomes per-link patches) is replaced
 *   by a snapshot too.
 *
 * Beyond the rules above, each connection keeps a "shadow" of the projected
 * state its client holds. Before sending a projected op the server applies it
 * to the shadow and compares the result with projectState; on any difference
 * (core's projectOp is not closed under apply for every op, e.g. tombstones
 * hidden from non-editors, or a place that becomes visible through an event)
 * it sends a snapshot instead. This guarantees every client converges to
 * exactly projectState(server state, viewer).
 */
import {
  activeMember,
  applyOp,
  authorize,
  OpError,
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
  MAX_MESSAGE_BYTES,
  MAX_OPS_PER_MESSAGE,
  OpSchema,
  PROTOCOL_VERSION,
  UuidSchema,
  isPlainObject,
  parseClientMessage,
  type ClientMessage,
  type OpRejectCode,
  type ServerMessage,
  type WsErrorCode,
} from '@ft/api-contract';
import { bodyOf, chunkOps, contextOf, fitsInOneMessage } from '../internal/ops';
import { jsonEqual } from '../internal/equal';

/** The calendar day projections are evaluated on (decides who counts as a minor). */
export type Today = Parameters<typeof projectState>[2];

export type Outcome =
  | { kind: 'applied'; seq: number }
  | { kind: 'suggested'; suggestionId: string; seq: number }
  | { kind: 'rejected'; code: OpRejectCode; message: string };

export interface ReferenceServerOptions {
  /** Day used for privacy projection (default: the current UTC day). */
  today?: Today | (() => Today);
  /** Id generator for suggestions and their log entries (default crypto.randomUUID). */
  newId?: () => string;
  /** Catch-up longer than this many ops is answered with a snapshot (default 1000). */
  maxCatchUp?: number;
  /** Shadow check described in the module comment (default true). */
  verifyProjection?: boolean;
  /**
   * Reject a contributor's op instead of queueing it as a suggestion when it does
   * not apply to the current state (default false). Off by default because a
   * suggestion may build on the author's earlier, still pending suggestions
   * (add a person, then their name), which only apply once approved in order.
   */
  rejectInapplicableSuggestions?: boolean;
  /** Largest message the server sends, in UTF-8 bytes (default MAX_MESSAGE_BYTES; lower it to exercise size fallbacks). */
  maxMessageBytes?: number;
}

export interface ServerStats {
  /** Snapshots sent, by reason. */
  snapshots: { hello: number; visibility: number; fallback: number };
  /** Projected ops sent (live and catch-up). */
  ops: number;
}

export interface ServerConnection {
  readonly id: number;
  readonly treeId: string;
  readonly userId: UserId;
  readonly closed: boolean;
  /** A message that already passed parseClientMessage. */
  receive(msg: ClientMessage): void;
  /** A raw text frame: parsed and validated like a real server would. */
  receiveRaw(raw: string): void;
  /** Closed by the client (or its network). */
  close(): void;
}

interface Tree {
  /** states[i] is the state after seq i (states[0] is the initial state). */
  states: TreeState[];
  /** days[i] is the projection day in effect when states[i] became the head. */
  days: Today[];
  log: SeqOp[];
  /** Outcome of every op received, by opId, with the author it belongs to. */
  outcomes: Map<string, { outcome: Outcome; actor: UserId }>;
  /** opIds of every log entry, including server-made ones (suggestion wrappers). */
  logged: Set<string>;
  conns: Set<Conn>;
}

interface Conn {
  id: number;
  treeId: string;
  userId: UserId;
  helloed: boolean;
  closed: boolean;
  /** Projected state the client is believed to hold at `shadowSeq`. */
  shadow: TreeState | null;
  shadowSeq: number;
  out: (msg: ServerMessage) => void;
  onClose: () => void;
}

const EMPTY_BATCH: OpBody = { type: 'batch', ops: [] };

const sameDay = (a: Today, b: Today): boolean => a.year === b.year && a.month === b.month && a.day === b.day;

function utcToday(): Today {
  const d = new Date();
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export class ReferenceServer {
  private readonly trees = new Map<string, Tree>();
  private readonly todayOpt: Today | (() => Today);
  private readonly newId: () => string;
  private readonly maxCatchUp: number;
  private readonly verify: boolean;
  private readonly dryRunSuggestions: boolean;
  private readonly maxBytes: number;
  private nextConnId = 1;
  readonly stats: ServerStats = { snapshots: { hello: 0, visibility: 0, fallback: 0 }, ops: 0 };
  /** Unexpected (non-OpError) exceptions caught while applying ops; tests assert it stays empty. */
  readonly internalErrors: unknown[] = [];

  constructor(opts: ReferenceServerOptions = {}) {
    this.todayOpt = opts.today ?? utcToday;
    this.newId = opts.newId ?? (() => globalThis.crypto.randomUUID());
    this.maxCatchUp = opts.maxCatchUp ?? 1000;
    this.verify = opts.verifyProjection ?? true;
    this.dryRunSuggestions = opts.rejectInapplicableSuggestions ?? false;
    this.maxBytes = opts.maxMessageBytes ?? MAX_MESSAGE_BYTES;
  }

  // ───────────── trees ─────────────

  createTree(treeId: string, initial: TreeState): void {
    if (this.trees.has(treeId)) throw new Error(`tree ${treeId} already exists`);
    this.trees.set(treeId, { states: [initial], days: [this.today()], log: [], outcomes: new Map(), logged: new Set(), conns: new Set() });
  }

  hasTree(treeId: string): boolean {
    return this.trees.has(treeId);
  }

  state(treeId: string): TreeState {
    const t = this.tree(treeId);
    return t.states[t.states.length - 1] as TreeState;
  }

  seq(treeId: string): number {
    return this.tree(treeId).log.length;
  }

  log(treeId: string): readonly SeqOp[] {
    return this.tree(treeId).log;
  }

  projectedState(treeId: string, userId: UserId): TreeState {
    return projectState(this.state(treeId), userId, this.today());
  }

  outcome(treeId: string, opId: string): Outcome | undefined {
    return this.tree(treeId).outcomes.get(opId)?.outcome;
  }

  /** Live connections of a tree (helloed or not). */
  connections(treeId: string): number {
    return [...this.tree(treeId).conns].filter((c) => !c.closed).length;
  }

  /**
   * Processes an op that did not come through a connection (e.g. a REST call or
   * server tooling) with the same pipeline, broadcasting to every connection.
   */
  submit(treeId: string, op: Op): Outcome {
    return this.process(this.tree(treeId), op, undefined);
  }

  // ───────────── connections ─────────────

  /**
   * Opens a connection authenticated as `userId`. `send` receives every server
   * message for it; `onClose` is called when the server closes it (after its
   * final message has been passed to `send`).
   */
  connect(treeId: string, userId: UserId, send: (msg: ServerMessage) => void, onClose: () => void = () => {}): ServerConnection {
    const conn: Conn = {
      id: this.nextConnId++,
      treeId,
      userId,
      helloed: false,
      closed: false,
      shadow: null,
      shadowSeq: 0,
      out: send,
      onClose,
    };
    this.trees.get(treeId)?.conns.add(conn);
    return {
      id: conn.id,
      treeId,
      userId,
      get closed() {
        return conn.closed;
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

  private receiveRaw(conn: Conn, raw: string): void {
    const r = parseClientMessage(raw);
    if (r.ok) {
      this.receive(conn, r.msg);
      return;
    }
    // An ops message with some invalid ops: reject those by opId and still process the valid ones.
    if (r.error.rejectedOps && conn.helloed) {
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
        for (const item of value.ops) {
          const p = OpSchema.safeParse(item);
          if (p.success) this.handleOp(conn, p.data);
          else {
            const opId = isPlainObject(item) ? item.opId : undefined;
            if (UuidSchema.safeParse(opId).success) {
              const message = p.error.issues[0]?.message ?? 'invalid op';
              conn.out({ t: 'reject', opId: opId as string, code: 'invalid', message });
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
        this.hello(conn, msg.protocol, msg.lastSeq);
        return;
      case 'ops':
        if (!conn.helloed) {
          this.error(conn, 'hello-required', 'send hello first', true);
          return;
        }
        for (const op of msg.ops) {
          if (conn.closed) return;
          this.handleOp(conn, op);
        }
        return;
      case 'ping':
        conn.out({ t: 'pong' });
        return;
    }
  }

  private hello(conn: Conn, protocol: number, lastSeq: number | null): void {
    if (protocol !== PROTOCOL_VERSION) {
      this.error(conn, 'unsupported-protocol', `server speaks protocol ${PROTOCOL_VERSION}`, true);
      return;
    }
    const tree = this.trees.get(conn.treeId);
    if (!tree) {
      this.error(conn, 'not-found', 'no such tree', true);
      return;
    }
    tree.conns.add(conn);
    const head = tree.log.length;
    const state = tree.states[head] as TreeState;
    const member = activeMember(state, conn.userId);
    if (!member) {
      this.error(conn, 'forbidden', 'not a member of this tree', true);
      return;
    }
    conn.helloed = true;
    conn.out({
      t: 'welcome',
      seq: head,
      role: member.role,
      userId: conn.userId,
      ...(member.personId !== undefined ? { personId: member.personId } : {}),
    });
    this.catchUp(tree, conn, lastSeq);
  }

  /** Brings a client holding `lastSeq` to the head with projected ops, or a snapshot when that is not possible. */
  private catchUp(tree: Tree, conn: Conn, lastSeq: number | null): void {
    const head = tree.log.length;
    const today = this.today();
    // The client received the state at lastSeq on some day between the day it became the
    // head and today (days only move forward). Projections depend on the day (minors come
    // of age), so the copy is only known exactly when those two days are the same.
    const knownDay = lastSeq !== null && lastSeq <= head && sameDay(tree.days[lastSeq] as Today, today);
    if (lastSeq === null || lastSeq > head || head - lastSeq > this.maxCatchUp || !knownDay) {
      this.snapshot(tree, conn, 'hello');
      return;
    }
    // The client's copy at lastSeq is, by induction, the projection of the state at lastSeq.
    let shadow = projectState(tree.states[lastSeq] as TreeState, conn.userId, today);
    const out: SeqOp[] = [];
    for (let seq = lastSeq + 1; seq <= head; seq++) {
      const step = this.step(tree, seq, shadow, conn.userId, today);
      if (!step) {
        this.snapshot(tree, conn, 'fallback');
        return;
      }
      out.push(step.op);
      shadow = step.shadow;
    }
    this.sendOps(conn, out);
    conn.shadow = shadow;
    conn.shadowSeq = head;
  }

  /**
   * The projected op for entry `seq` and the client's state after applying it,
   * or null when the viewer must get a snapshot instead.
   */
  private step(tree: Tree, seq: number, shadow: TreeState, viewer: UserId, today: Today): { op: SeqOp; shadow: TreeState } | null {
    const entry = tree.log[seq - 1] as SeqOp;
    const after = tree.states[seq] as TreeState;
    const body = bodyOf(entry);
    if (opAffectsVisibility(body)) return null;
    const projected = projectOp(body, after, viewer, today) ?? EMPTY_BATCH;
    let next: TreeState;
    try {
      next = applyOp(shadow, projected, contextOf(entry)).state;
    } catch {
      return null;
    }
    if (this.verify && !jsonEqual(next, projectState(after, viewer, today))) return null;
    const op = { ...projected, opId: entry.opId, actor: entry.actor, hlc: entry.hlc, seq } as SeqOp;
    if (!fitsInOneMessage(op, this.maxBytes)) return null;
    return { op, shadow: next };
  }

  private snapshot(tree: Tree, conn: Conn, reason: keyof ServerStats['snapshots']): void {
    const head = tree.log.length;
    const state = projectState(tree.states[head] as TreeState, conn.userId, this.today());
    conn.out({ t: 'snapshot', seq: head, state });
    conn.shadow = state;
    conn.shadowSeq = head;
    this.stats.snapshots[reason]++;
  }

  private sendOps(conn: Conn, ops: SeqOp[]): void {
    const { chunks, oversized } = chunkOps(ops, MAX_OPS_PER_MESSAGE, this.maxBytes);
    // step() never produces such an op: reaching this is a bug in this server.
    if (oversized.length) throw new Error(`op ${oversized[0]?.seq} is too large for one message`);
    for (const chunk of chunks) conn.out({ t: 'ops', ops: chunk });
    this.stats.ops += ops.length;
  }

  private handleOp(conn: Conn, op: Op): void {
    const tree = this.trees.get(conn.treeId);
    if (!tree) return;
    const outcome = this.process(tree, op, conn.userId);
    if (conn.closed) return;
    switch (outcome.kind) {
      case 'applied':
        conn.out({ t: 'ack', opId: op.opId, seq: outcome.seq });
        return;
      case 'suggested':
        conn.out({ t: 'suggested', opId: op.opId, suggestionId: outcome.suggestionId });
        return;
      case 'rejected':
        conn.out({ t: 'reject', opId: op.opId, code: outcome.code, message: outcome.message });
        return;
    }
  }

  // ───────────── op pipeline ─────────────

  private process(tree: Tree, op: Op, connectedUser: UserId | undefined): Outcome {
    // Checked before the idempotency lookup and never recorded: it is about the
    // sender, not the op. Recording it under the opId would let anyone who
    // learns an opId block its author's op for good.
    if (connectedUser !== undefined && op.actor !== connectedUser) {
      return { kind: 'rejected', code: 'forbidden', message: 'actor does not match the connected user' };
    }
    const prior = tree.outcomes.get(op.opId);
    if (prior) {
      return prior.actor === op.actor ? prior.outcome : { kind: 'rejected', code: 'conflict', message: 'opId already used by another op' };
    }
    if (tree.logged.has(op.opId)) return { kind: 'rejected', code: 'conflict', message: 'opId already used by another op' };
    const head = tree.log.length;
    let outcome: Outcome;
    try {
      outcome = this.decide(tree, op);
    } catch (err) {
      // After a commit the op is in the log: failing to broadcast it is a bug in this server, not the op.
      if (tree.log.length !== head) throw err;
      this.internalErrors.push(err);
      outcome = { kind: 'rejected', code: 'invalid', message: 'internal error while processing the op' };
    }
    tree.outcomes.set(op.opId, { outcome, actor: op.actor });
    return outcome;
  }

  private decide(tree: Tree, op: Op): Outcome {
    const reject = (code: OpRejectCode, message: string): Outcome => ({ kind: 'rejected', code, message });
    const unsendable = (entry: Op): Outcome | null =>
      fitsInOneMessage({ ...entry, seq: tree.log.length + 1 }, this.maxBytes)
        ? null
        : reject('invalid', `op is too large to broadcast: with its seq it exceeds ${this.maxBytes} bytes`);
    let now: number;
    try {
      now = parseHlc(op.hlc).time;
    } catch {
      return reject('invalid', 'malformed hlc');
    }
    const state = tree.states[tree.log.length] as TreeState;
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
      const tooLarge = unsendable(entry);
      if (tooLarge) return tooLarge;
      const seq = this.commit(tree, entry, res.state);
      return { kind: 'suggested', suggestionId, seq };
    }

    const tooLarge = unsendable(op);
    if (tooLarge) return tooLarge;
    const res = this.tryApply(state, body, ctx);
    if (!res.ok) return reject(res.code, res.message);
    return { kind: 'applied', seq: this.commit(tree, op, res.state) };
  }

  private tryApply(
    state: TreeState,
    body: OpBody,
    ctx: { actor: UserId; now: number },
  ): { ok: true; state: TreeState } | { ok: false; code: OpRejectCode; message: string } {
    try {
      return { ok: true, state: applyOp(state, body, ctx).state };
    } catch (err) {
      if (err instanceof OpError) return { ok: false, code: err.code, message: err.message.slice(0, 1000) };
      this.internalErrors.push(err);
      return { ok: false, code: 'invalid', message: 'internal error while applying the op' };
    }
  }

  /** Appends an applied op and pushes it to every helloed connection. Returns its seq. */
  private commit(tree: Tree, op: Op, after: TreeState): number {
    const seq = tree.log.length + 1;
    const entry = { ...op, seq } as SeqOp;
    tree.log.push(entry);
    tree.logged.add(op.opId);
    tree.states.push(after);
    const today = this.today();
    tree.days.push(today);
    for (const conn of [...tree.conns]) {
      if (conn.closed || !conn.helloed) continue;
      if (!activeMember(after, conn.userId)) {
        this.error(conn, 'forbidden', 'no longer a member of this tree', true);
        continue;
      }
      const step = conn.shadow && conn.shadowSeq === seq - 1 ? this.step(tree, seq, conn.shadow, conn.userId, today) : null;
      if (step) {
        this.sendOps(conn, [step.op]);
        conn.shadow = step.shadow;
        conn.shadowSeq = seq;
      } else this.snapshot(tree, conn, opAffectsVisibility(bodyOf(entry)) ? 'visibility' : 'fallback');
    }
    return seq;
  }

  private error(conn: Conn, code: WsErrorCode, message: string, close: boolean): void {
    conn.out({ t: 'error', code, message });
    if (close) {
      this.drop(conn);
      conn.onClose();
    }
  }

  private drop(conn: Conn): void {
    if (conn.closed) return;
    conn.closed = true;
    this.trees.get(conn.treeId)?.conns.delete(conn);
  }

  private tree(treeId: string): Tree {
    const t = this.trees.get(treeId);
    if (!t) throw new Error(`no tree ${treeId}`);
    return t;
  }

  private today(): Today {
    return typeof this.todayOpt === 'function' ? this.todayOpt() : this.todayOpt;
  }
}
