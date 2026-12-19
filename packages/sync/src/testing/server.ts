/**
 * In-memory reference server: a thin multi-tree wrapper over @ft/tree-engine's
 * TreeEngine (the same engine a Durable Object hosts), each tree on a
 * MemoryTreeStore. The client is tested against the real engine; the protocol
 * rules (op log and outcomes, authorize / suggest / deny, per-viewer projection
 * with the shadow check, catch-up, chunked snapshots, server-side undo) are
 * documented in packages/tree-engine/src/engine.ts.
 *
 * Kept from the original reference server: its public API, and `stats`, whose
 * snapshot reasons are grouped as `hello` (no copy, or a lastSeq that cannot be
 * caught up), `visibility` (opAffectsVisibility) and `fallback` (everything else:
 * oversized projected ops, day changes, and closure failures the shadow check caught).
 */
import type { Op, SeqOp, TreeState, UserId } from '@ft/core';
import { PROTOCOL_VERSION, parseClientMessage, type ClientMessage, type ServerMessage, type WsErrorCode } from '@ft/api-contract';
import { MemoryTreeStore, TreeEngine, type EngineConnection, type EngineStats, type Outcome, type Today } from '@ft/tree-engine';

export type { Outcome, Today };

export interface ReferenceServerOptions {
  /** Day used for privacy projection (default: the current UTC day). */
  today?: Today | (() => Today);
  /** Id generator for suggestions and their log entries (default crypto.randomUUID). */
  newId?: () => string;
  /** Catch-up longer than this many ops is answered with a snapshot (default 1000). */
  maxCatchUp?: number;
  /** Ops older than this many seqs cannot be undone (default 1000). */
  historyWindow?: number;
  /** Shadow check (see TreeEngine's verifyProjection; default true). */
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
  /** Largest snapshot, in UTF-8 bytes of the projected state (default MAX_SNAPSHOT_BYTES); lower it to exercise 'snapshot-too-large'. */
  maxSnapshotBytes?: number;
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
  engine: TreeEngine;
  store: MemoryTreeStore;
}

function utcToday(): Today {
  const d = new Date();
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function sumStats(all: EngineStats[]): ServerStats {
  const out: ServerStats = { snapshots: { hello: 0, visibility: 0, fallback: 0 }, ops: 0 };
  for (const s of all) {
    out.snapshots.hello += s.snapshots.hello + s.snapshots['catch-up'];
    out.snapshots.visibility += s.snapshots.visibility;
    out.snapshots.fallback += s.snapshots.day + s.snapshots.oversized + s.snapshots.mismatch + s.snapshots['apply-failed'];
    out.ops += s.ops;
  }
  return out;
}

export class ReferenceServer {
  private readonly trees = new Map<string, Tree>();
  private readonly opts: ReferenceServerOptions;
  private readonly todayFn: () => Today;
  private nextConnId = 1;
  /** Internal errors reported by every tree's engine. */
  private readonly errors: unknown[] = [];

  constructor(opts: ReferenceServerOptions = {}) {
    this.opts = opts;
    const today = opts.today ?? utcToday;
    this.todayFn = typeof today === 'function' ? today : () => today;
  }

  /** Snapshot and op counts over every tree. */
  get stats(): ServerStats {
    return sumStats([...this.trees.values()].map((t) => t.engine.stats));
  }

  /** Unexpected (non-OpError) exceptions caught while processing; tests assert it stays empty. */
  get internalErrors(): unknown[] {
    return [...this.errors];
  }

  // ───────────── trees ─────────────

  createTree(treeId: string, initial: TreeState): void {
    if (this.trees.has(treeId)) throw new Error(`tree ${treeId} already exists`);
    const day = this.todayFn();
    const store = new MemoryTreeStore(initial, 0, day);
    const engine = new TreeEngine({
      state: initial,
      seq: 0,
      headDay: day,
      store,
      loader: store,
      today: this.todayFn,
      ...(this.opts.newId ? { newId: this.opts.newId } : {}),
      limits: {
        ...(this.opts.maxCatchUp !== undefined ? { maxCatchUp: this.opts.maxCatchUp } : {}),
        ...(this.opts.historyWindow !== undefined ? { historyWindow: this.opts.historyWindow } : {}),
        ...(this.opts.maxMessageBytes !== undefined ? { maxMessageBytes: this.opts.maxMessageBytes } : {}),
        ...(this.opts.maxSnapshotBytes !== undefined ? { maxSnapshotBytes: this.opts.maxSnapshotBytes } : {}),
      },
      verifyProjection: this.opts.verifyProjection ?? true,
      rejectInapplicableSuggestions: this.opts.rejectInapplicableSuggestions ?? false,
      hooks: { onInternalError: (err) => this.errors.push(err) },
    });
    this.trees.set(treeId, { engine, store });
  }

  hasTree(treeId: string): boolean {
    return this.trees.has(treeId);
  }

  state(treeId: string): TreeState {
    return this.tree(treeId).engine.state;
  }

  seq(treeId: string): number {
    return this.tree(treeId).engine.seq;
  }

  /** The whole op log (as the store holds it). */
  log(treeId: string): readonly SeqOp[] {
    return this.tree(treeId).store.log();
  }

  projectedState(treeId: string, userId: UserId): TreeState {
    return this.tree(treeId).engine.projectedState(userId);
  }

  outcome(treeId: string, opId: string): Outcome | undefined {
    return this.tree(treeId).engine.outcome(opId);
  }

  /** Live connections of a tree (helloed or not). */
  connections(treeId: string): number {
    return this.tree(treeId).engine.connectionCount;
  }

  /** The engine behind a tree (for tests that need its finer stats or server ops). */
  engine(treeId: string): TreeEngine {
    return this.tree(treeId).engine;
  }

  /**
   * Processes an op that did not come through a connection (e.g. a REST call or
   * server tooling) with the same pipeline, broadcasting to every connection.
   */
  submit(treeId: string, op: Op): Outcome {
    return this.tree(treeId).engine.submit(op);
  }

  // ───────────── connections ─────────────

  /**
   * Opens a connection authenticated as `userId`. `send` receives every server
   * message for it; `onClose` is called when the server closes it (after its
   * final message has been passed to `send`).
   */
  connect(treeId: string, userId: UserId, send: (msg: ServerMessage) => void, onClose: () => void = () => {}): ServerConnection {
    const id = this.nextConnId++;
    const tree = this.trees.get(treeId);
    const inner: Pick<EngineConnection, 'closed' | 'receive' | 'receiveRaw' | 'close'> = tree
      ? tree.engine.connect(userId, { send: (msg) => send(msg), close: onClose }, { connId: `conn-${id}` })
      : unknownTree(send, onClose);
    return {
      id,
      treeId,
      userId,
      get closed() {
        return inner.closed;
      },
      receive: (msg) => inner.receive(msg),
      receiveRaw: (raw) => inner.receiveRaw(raw),
      close: () => inner.close(),
    };
  }

  private tree(treeId: string): Tree {
    const t = this.trees.get(treeId);
    if (!t) throw new Error(`no tree ${treeId}`);
    return t;
  }
}

/** A connection to a tree that does not exist: hello gets 'not-found'. */
function unknownTree(send: (msg: ServerMessage) => void, onClose: () => void): Pick<EngineConnection, 'closed' | 'receive' | 'receiveRaw' | 'close'> {
  let closed = false;
  const error = (code: WsErrorCode, message: string, close: boolean): void => {
    send({ t: 'error', code, message });
    if (close) {
      closed = true;
      onClose();
    }
  };
  const receive = (msg: ClientMessage): void => {
    if (closed) return;
    if (msg.t === 'ping') send({ t: 'pong' });
    else if (msg.t === 'hello') {
      if (msg.protocol !== PROTOCOL_VERSION) error('unsupported-protocol', `server speaks protocol ${PROTOCOL_VERSION}`, true);
      else error('not-found', 'no such tree', true);
    } else error('hello-required', 'send hello first', true);
  };
  return {
    get closed() {
      return closed;
    },
    receive,
    receiveRaw: (raw) => {
      if (closed) return;
      const r = parseClientMessage(raw);
      if (r.ok) receive(r.msg);
      else error(r.error.code === 'too-large' ? 'too-large' : 'bad-message', r.error.message, r.error.code === 'too-large');
    },
    close: () => {
      closed = true;
    },
  };
}
