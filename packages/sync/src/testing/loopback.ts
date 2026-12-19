/**
 * In-memory Transport wired to a ReferenceServer (or any LoopbackServer), with delivery under test
 * control. Each direction is a FIFO queue, like a WebSocket: messages are only
 * delivered when the test says so (deliverToServer / deliverToClient / flush,
 * or by virtual time with `latency` + advance()), or on a microtask when
 * `autoFlush` is on. Network faults: dropToClient / dropToServer lose queued
 * messages without closing the connection; disconnect() loses everything in
 * flight and closes it (then reconnects at once when autoReconnect is on, the
 * way a reconnecting WebSocket wrapper would); setOnline(false) keeps it down.
 *
 * In wire mode (default) every message is encoded with encodeMessage and parsed
 * with parseClientMessage / parseServerMessage on delivery, so tests exercise
 * the real wire contract. A server message that fails to parse throws: it is a
 * contract bug, not a network condition.
 */
import {
  encodeMessage,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from '@ft/api-contract';
import type { Transport, TransportStatus } from '../types';

/** Server side of one loopback connection (ReferenceServer's connections implement it). */
export interface LoopbackEndpoint {
  readonly closed: boolean;
  receive(msg: ClientMessage): void;
  receiveRaw(raw: string): void;
  close(): void;
}

/**
 * Anything that accepts connections like ReferenceServer.connect: `send` delivers
 * server messages, `onClose` reports a close initiated by the server (after its
 * last message has been passed to `send`).
 */
export interface LoopbackServer {
  connect(treeId: string, userId: string, send: (msg: ServerMessage) => void, onClose: () => void): LoopbackEndpoint;
}

export interface LoopbackOptions {
  treeId: string;
  /** The authenticated user of this connection. */
  userId: string;
  /** Encode and parse every message (default true). */
  wire?: boolean;
  /** Reconnect immediately after a network disconnect while the client wants a connection (default true). */
  autoReconnect?: boolean;
  /** Initial network state (default true). */
  online?: boolean;
  /** Virtual delay per message, in ms, used by advance() (default 0). */
  latency?: number | (() => number);
  /** Deliver queued messages on a microtask instead of waiting for the test (default false). */
  autoFlush?: boolean;
}

type ToServer = { msg: ClientMessage; raw: string | null; due: number };
type ToClient = { kind: 'msg'; msg: ServerMessage; raw: string | null; due: number } | { kind: 'close'; due: number };

export class LoopbackTransport implements Transport {
  readonly treeId: string;
  readonly userId: string;
  private readonly server: LoopbackServer;
  private readonly wire: boolean;
  private readonly autoReconnect: boolean;
  private readonly latency: () => number;
  private readonly autoFlush: boolean;

  private _online: boolean;
  private _status: TransportStatus = 'closed';
  private wantOpen = false;
  private conn: LoopbackEndpoint | null = null;
  private toServer: ToServer[] = [];
  private toClient: ToClient[] = [];
  private clock = 0;
  /** Identifies the current server connection; callbacks from older ones are ignored. */
  private epoch = 0;
  private flushScheduled = false;
  private readonly messageListeners = new Set<(msg: ServerMessage) => void>();
  private readonly statusListeners = new Set<(s: TransportStatus) => void>();

  /** Every message the client sent / received, in order (for assertions). */
  readonly sent: ClientMessage[] = [];
  readonly received: ServerMessage[] = [];
  /** Connections opened so far. */
  connects = 0;

  constructor(server: LoopbackServer, opts: LoopbackOptions) {
    this.server = server;
    this.treeId = opts.treeId;
    this.userId = opts.userId;
    this.wire = opts.wire ?? true;
    this.autoReconnect = opts.autoReconnect ?? true;
    this._online = opts.online ?? true;
    const latency = opts.latency ?? 0;
    this.latency = typeof latency === 'function' ? latency : () => latency;
    this.autoFlush = opts.autoFlush ?? false;
  }

  // ───────────── Transport ─────────────

  connect(): void {
    this.wantOpen = true;
    this.open();
  }

  close(): void {
    this.wantOpen = false;
    this.teardown();
  }

  send(msg: ClientMessage): void {
    if (this._status !== 'open') throw new Error(`LoopbackTransport.send while ${this._status}`);
    let raw: string | null = null;
    if (this.wire) {
      const enc = encodeMessage(msg);
      if (!enc.ok) throw new Error(`client message too large: ${enc.message}`);
      raw = enc.raw;
    }
    this.sent.push(msg);
    this.toServer.push({ msg, raw, due: this.due(this.toServer) });
    this.scheduleFlush();
  }

  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => {
      this.messageListeners.delete(cb);
    };
  }

  onStatus(cb: (s: TransportStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  // ───────────── inspection ─────────────

  get status(): TransportStatus {
    return this._status;
  }

  get online(): boolean {
    return this._online;
  }

  get queuedToServer(): number {
    return this.toServer.length;
  }

  get queuedToClient(): number {
    return this.toClient.length;
  }

  /** Messages waiting in either direction. */
  get idle(): boolean {
    return this.toServer.length === 0 && this.toClient.length === 0;
  }

  // ───────────── delivery control ─────────────

  /** Delivers up to `max` queued client→server messages. Returns how many were delivered. */
  deliverToServer(max = Infinity): number {
    let n = 0;
    while (n < max && this.deliverOneToServer()) n++;
    return n;
  }

  /** Delivers up to `max` queued server→client messages (a pending close counts as one). */
  deliverToClient(max = Infinity): number {
    let n = 0;
    while (n < max && this.deliverOneToClient()) n++;
    return n;
  }

  /** Delivers in both directions until nothing is queued on this transport. Returns the number delivered. */
  flush(maxRounds = 10_000): number {
    let total = 0;
    for (let round = 0; round < maxRounds; round++) {
      const n = this.deliverToServer() + this.deliverToClient();
      total += n;
      if (n === 0) return total;
    }
    throw new Error('LoopbackTransport.flush did not settle');
  }

  /** Moves virtual time forward and delivers, in due order, every message due by then. */
  advance(ms: number): number {
    this.clock += ms;
    let n = 0;
    for (;;) {
      const s = this.toServer[0];
      const c = this.toClient[0];
      const sDue = s && s.due <= this.clock ? s.due : Infinity;
      const cDue = c && c.due <= this.clock ? c.due : Infinity;
      if (sDue === Infinity && cDue === Infinity) return n;
      if (sDue <= cDue) this.deliverOneToServer();
      else this.deliverOneToClient();
      n++;
    }
  }

  /** Loses the next `n` queued client→server messages without closing the connection. */
  dropToServer(n = 1): number {
    const dropped = this.toServer.splice(0, n);
    return dropped.length;
  }

  /** Loses the next `n` queued server→client messages (never a pending close). */
  dropToClient(n = 1): number {
    let dropped = 0;
    while (dropped < n) {
      const i = this.toClient.findIndex((m) => m.kind === 'msg');
      if (i < 0) break;
      this.toClient.splice(i, 1);
      dropped++;
    }
    return dropped;
  }

  /** Network failure: everything in flight is lost and the connection closes (then reconnects if allowed). */
  disconnect(): void {
    if (this._status === 'closed' && !this.conn) return;
    this.teardown();
    if (this.wantOpen && this.autoReconnect) this.open();
  }

  /** Takes the network down (disconnecting) or brings it back (reconnecting if the client wants to be connected). */
  setOnline(online: boolean): void {
    if (this._online === online) return;
    this._online = online;
    if (!online) {
      const wanted = this.wantOpen;
      this.teardown();
      if (wanted && this.autoReconnect) this.setStatus('connecting');
    } else if (this.wantOpen && this._status !== 'open') this.open();
  }

  // ───────────── internals ─────────────

  private open(): void {
    if (!this.wantOpen || this._status === 'open') return;
    this.setStatus('connecting');
    if (!this._online) return;
    const epoch = ++this.epoch;
    this.connects++;
    this.conn = this.server.connect(
      this.treeId,
      this.userId,
      (msg) => this.fromServer(epoch, msg),
      () => {
        if (epoch !== this.epoch) return;
        this.toClient.push({ kind: 'close', due: this.due(this.toClient) });
        this.scheduleFlush();
      },
    );
    this.setStatus('open');
  }

  private fromServer(epoch: number, msg: ServerMessage): void {
    if (epoch !== this.epoch) return;
    let raw: string | null = null;
    if (this.wire) {
      const enc = encodeMessage(msg);
      if (!enc.ok) throw new Error(`server message too large: ${enc.message}`);
      raw = enc.raw;
    }
    this.toClient.push({ kind: 'msg', msg, raw, due: this.due(this.toClient) });
    this.scheduleFlush();
  }

  private deliverOneToServer(): boolean {
    const m = this.toServer.shift();
    if (!m) return false;
    const conn = this.conn;
    if (!conn) return true;
    if (m.raw !== null) conn.receiveRaw(m.raw);
    else conn.receive(m.msg);
    return true;
  }

  private deliverOneToClient(): boolean {
    const m = this.toClient.shift();
    if (!m) return false;
    if (m.kind === 'close') {
      this.teardown();
      if (this.wantOpen && this.autoReconnect) this.open();
      return true;
    }
    let msg = m.msg;
    if (m.raw !== null) {
      const r = parseServerMessage(m.raw);
      if (!r.ok) throw new Error(`server sent a message the client cannot parse: ${r.error.message}`);
      msg = r.msg;
    }
    this.received.push(msg);
    for (const cb of [...this.messageListeners]) cb(msg);
    return true;
  }

  /** Closes the current connection (if any) and loses everything in flight. */
  private teardown(): void {
    this.toServer = [];
    this.toClient = [];
    const conn = this.conn;
    this.conn = null;
    this.epoch++;
    if (conn && !conn.closed) conn.close();
    this.setStatus('closed');
  }

  private setStatus(s: TransportStatus): void {
    if (this._status === s) return;
    this._status = s;
    for (const cb of [...this.statusListeners]) cb(s);
  }

  /** Due time of a message appended now: never earlier than the one before it (FIFO). */
  private due(queue: ReadonlyArray<{ due: number }>): number {
    const last = queue[queue.length - 1];
    const d = this.clock + Math.max(0, this.latency());
    return last ? Math.max(last.due, d) : d;
  }

  private scheduleFlush(): void {
    if (!this.autoFlush || this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.flush();
    });
  }
}

/** Flushes several transports (which share a server) until none has anything queued. */
export function flushAll(transports: readonly LoopbackTransport[], maxRounds = 10_000): number {
  let total = 0;
  for (let round = 0; round < maxRounds; round++) {
    let n = 0;
    for (const t of transports) n += t.deliverToServer() + t.deliverToClient();
    total += n;
    if (n === 0) return total;
  }
  throw new Error('flushAll did not settle');
}
