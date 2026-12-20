/**
 * A Transport over the standard WebSocket API, for browsers, React Native and
 * workerd. It owns the connection policy, so a SyncClient only sees statuses:
 *
 * - connect(): 'connecting', then 'open' when the socket opens (a socket that is
 *   already open when created, like an accepted fetch upgrade in workerd, is
 *   open at once). URL and subprotocols are resolved per attempt, so a native
 *   app can offer a fresh bearer token (see syncProtocols in @ft/api-contract).
 * - Incoming frames must be text and pass parseServerMessage; anything else is a
 *   protocol failure: reported to onError, the connection is dropped (close code
 *   4400) and a new one is opened.
 * - Lost connections (close, error, a send that throws, a connect timeout, a
 *   socket that could not be created) go back to 'connecting' and reconnect
 *   after an exponential backoff with jitter: initialDelayMs × factor^failures,
 *   capped at maxDelayMs, times (1 − jitter × random()). `failures` counts
 *   connections in a row that did not stay open for stableAfterMs; one that did
 *   starts the backoff over. shouldReconnect can stop retrying (status 'closed').
 * - Keep-alive: while open, a ping (exactly SYNC_PING_TEXT) every pingIntervalMs;
 *   when no frame at all arrives within pongTimeoutMs after it, the connection
 *   is considered dead: closed with 4408 and replaced. Servers answer pings even
 *   while hibernating (Durable Object auto-response).
 * - close(): closes the socket (1000) and stops; nothing reconnects until
 *   connect() is called again. Events from replaced sockets are ignored.
 *
 * Timers and the clock are injectable for tests (setTimeout/clearTimeout only).
 */
import { SYNC_PING_TEXT, SYNC_PROTOCOL, encodeMessage, parseServerMessage, type ClientMessage, type ServerMessage } from '@ft/api-contract';
import type { Transport, TransportStatus } from './types';

/** The parts of the WebSocket API the transport uses. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: any) => void): void;
  removeEventListener?(type: 'open' | 'message' | 'close' | 'error', listener: (event: any) => void): void;
}

export interface TransportTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ReconnectPolicy {
  /** Delay before the first retry after a connection that stayed up (default 500 ms). */
  initialDelayMs?: number;
  /** Longest delay (default 30 s). */
  maxDelayMs?: number;
  /** Growth per failed connection in a row (default 2). */
  factor?: number;
  /** Fraction of the delay taken off at random, 0–1 (default 0.5), so clients do not reconnect in lockstep. */
  jitter?: number;
}

export type WebSocketTransportError =
  /** The socket could not be created (the factory threw, e.g. the handshake was refused). */
  | { kind: 'connect-failed'; error: unknown }
  /** The socket did not open within connectTimeoutMs, or nothing answered a keep-alive ping. */
  | { kind: 'timeout'; phase: 'connect' | 'keep-alive' }
  /** A frame that is not a valid server message (binary, not JSON, or failing the schema). */
  | { kind: 'invalid-frame'; message: string }
  /** socket.send threw. */
  | { kind: 'send-failed'; error: unknown };

/** What shouldReconnect sees about a lost connection. */
export interface DisconnectInfo {
  /** Close code and reason, when the socket closed. */
  code?: number;
  reason?: string;
  error?: WebSocketTransportError;
  /** Connections in a row that failed or did not stay up (1 after the first). */
  attempts: number;
}

export interface WebSocketTransportOptions {
  /** The sync endpoint (ws:// or wss://), or a function giving it per attempt. */
  url: string | (() => string);
  /** Subprotocols to offer (default [SYNC_PROTOCOL]); a function is called per attempt and may be async. */
  protocols?: readonly string[] | (() => readonly string[] | Promise<readonly string[]>);
  /**
   * Opens a socket (default `new WebSocket(url, protocols)`). May be async, e.g.
   * workerd's `fetch(url, { headers: { Upgrade: 'websocket' } })` then
   * `webSocket.accept()`; throwing or rejecting counts as a failed attempt.
   */
  createSocket?: (url: string, protocols: string[]) => WebSocketLike | Promise<WebSocketLike>;
  timers?: TransportTimers;
  /** Wall clock in ms (default Date.now). */
  now?: () => number;
  /** Random number in [0, 1) for jitter (default Math.random). */
  random?: () => number;
  reconnect?: ReconnectPolicy;
  /** A connection that stayed open this long resets the backoff (default 10 s). */
  stableAfterMs?: number;
  /** Interval of keep-alive pings while open (default 25 s; 0 disables them). */
  pingIntervalMs?: number;
  /** How long to wait for any frame after a ping (default 10 s). */
  pongTimeoutMs?: number;
  /** How long an attempt may take to open (default 15 s; 0 waits forever). */
  connectTimeoutMs?: number;
  /** Whether to reconnect after a lost connection (default: always). */
  shouldReconnect?: (info: DisconnectInfo) => boolean;
  /** Diagnostics for failures the transport handled itself. */
  onError?: (error: WebSocketTransportError) => void;
}

const OPEN = 1;
/** Close codes the transport uses (application range). */
const CLOSE_PROTOCOL = 4400;
const CLOSE_TIMEOUT = 4408;

const defaultTimers: TransportTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as Parameters<typeof globalThis.clearTimeout>[0]),
};

function defaultCreateSocket(url: string, protocols: string[]): WebSocketLike {
  const Ctor = (globalThis as { WebSocket?: new (url: string, protocols?: string | string[]) => WebSocketLike }).WebSocket;
  if (!Ctor) throw new Error('no global WebSocket: pass createSocket');
  return new Ctor(url, protocols);
}

type Events = 'open' | 'message' | 'close' | 'error';

interface Current {
  epoch: number;
  socket: WebSocketLike | null;
  listeners: Array<[Events, (ev: any) => void]>;
  openedAt: number | null;
}

export class WebSocketTransport implements Transport {
  private readonly opts: WebSocketTransportOptions;
  private readonly timers: TransportTimers;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly createSocket: (url: string, protocols: string[]) => WebSocketLike | Promise<WebSocketLike>;
  private readonly initialDelay: number;
  private readonly maxDelay: number;
  private readonly factor: number;
  private readonly jitter: number;
  private readonly stableAfter: number;
  private readonly pingInterval: number;
  private readonly pongTimeout: number;
  private readonly connectTimeout: number;

  private _status: TransportStatus = 'closed';
  private wantOpen = false;
  private epoch = 0;
  private current: Current | null = null;
  private failures = 0;
  private retryTimer: unknown = null;
  private connectTimer: unknown = null;
  private pingTimer: unknown = null;
  private pongTimer: unknown = null;
  private readonly messageListeners = new Set<(msg: ServerMessage) => void>();
  private readonly statusListeners = new Set<(s: TransportStatus) => void>();

  constructor(opts: WebSocketTransportOptions) {
    this.opts = opts;
    this.timers = opts.timers ?? defaultTimers;
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.createSocket = opts.createSocket ?? defaultCreateSocket;
    const r = opts.reconnect ?? {};
    this.initialDelay = nonNegative(r.initialDelayMs, 500, 'reconnect.initialDelayMs');
    this.maxDelay = nonNegative(r.maxDelayMs, 30_000, 'reconnect.maxDelayMs');
    this.factor = nonNegative(r.factor, 2, 'reconnect.factor');
    this.jitter = Math.min(1, nonNegative(r.jitter, 0.5, 'reconnect.jitter'));
    this.stableAfter = nonNegative(opts.stableAfterMs, 10_000, 'stableAfterMs');
    this.pingInterval = nonNegative(opts.pingIntervalMs, 25_000, 'pingIntervalMs');
    this.pongTimeout = nonNegative(opts.pongTimeoutMs, 10_000, 'pongTimeoutMs');
    this.connectTimeout = nonNegative(opts.connectTimeoutMs, 15_000, 'connectTimeoutMs');
  }

  // ───────────── Transport ─────────────

  get status(): TransportStatus {
    return this._status;
  }

  connect(): void {
    this.wantOpen = true;
    if (this._status !== 'closed') return;
    this.failures = 0;
    this.attempt();
  }

  close(): void {
    this.wantOpen = false;
    this.clearTimer('retryTimer');
    this.teardown(1000, 'client closed');
    this.setStatus('closed');
  }

  send(msg: ClientMessage): void {
    const socket = this.current?.socket;
    if (this._status !== 'open' || !socket) throw new Error(`WebSocketTransport.send while ${this._status}`);
    const enc = encodeMessage(msg);
    if (!enc.ok) throw new Error(`message too large: ${enc.message}`);
    try {
      socket.send(enc.raw);
    } catch (err) {
      const error: WebSocketTransportError = { kind: 'send-failed', error: err };
      this.report(error);
      // Handled after the caller's turn: the client is in the middle of sending.
      const epoch = this.current?.epoch;
      queueMicrotask(() => {
        if (this.current && this.current.epoch === epoch) this.lost({ error });
      });
      throw err;
    }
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

  // ───────────── connection attempts ─────────────

  private attempt(): void {
    this.retryTimer = null;
    if (!this.wantOpen) return;
    const epoch = ++this.epoch;
    const cur: Current = { epoch, socket: null, listeners: [], openedAt: null };
    this.current = cur;
    this.setStatus('connecting');
    if (this.connectTimeout > 0) {
      this.connectTimer = this.timers.setTimeout(() => {
        this.connectTimer = null;
        if (this.current === cur && cur.openedAt === null) {
          const error: WebSocketTransportError = { kind: 'timeout', phase: 'connect' };
          this.report(error);
          this.lost({ error });
        }
      }, this.connectTimeout);
    }
    void this.open(cur);
  }

  private async open(cur: Current): Promise<void> {
    let socket: WebSocketLike;
    try {
      const url = typeof this.opts.url === 'function' ? this.opts.url() : this.opts.url;
      const p = this.opts.protocols;
      const protocols = [...(p === undefined ? [SYNC_PROTOCOL] : typeof p === 'function' ? await p() : p)];
      if (this.current !== cur) return;
      socket = await this.createSocket(url, protocols);
    } catch (err) {
      if (this.current !== cur) return;
      const error: WebSocketTransportError = { kind: 'connect-failed', error: err };
      this.report(error);
      this.lost({ error });
      return;
    }
    if (this.current !== cur) {
      // Closed or timed out meanwhile: this socket is not wanted.
      safeClose(socket, 1000, 'client closed');
      return;
    }
    cur.socket = socket;
    const on = (type: Events, fn: (ev: any) => void): void => {
      const guarded = (ev: any): void => {
        if (this.current === cur) fn(ev);
      };
      cur.listeners.push([type, guarded]);
      socket.addEventListener(type, guarded);
    };
    on('open', () => this.opened(cur));
    on('message', (ev: { data?: unknown }) => this.frame(ev.data));
    on('close', (ev: { code?: number; reason?: string }) => this.lost({ ...(ev.code !== undefined ? { code: ev.code } : {}), ...(ev.reason ? { reason: ev.reason } : {}) }));
    on('error', () => this.lost({}));
    if (socket.readyState === OPEN) this.opened(cur);
  }

  private opened(cur: Current): void {
    if (cur.openedAt !== null) return;
    cur.openedAt = this.now();
    this.clearTimer('connectTimer');
    this.schedulePing();
    this.setStatus('open');
  }

  private frame(data: unknown): void {
    if (typeof data !== 'string') return this.protocolFailure('binary frames are not part of the protocol');
    const r = parseServerMessage(data);
    if (!r.ok) return this.protocolFailure(r.error.message);
    // Any valid frame shows the connection is alive.
    this.clearTimer('pongTimer');
    for (const cb of [...this.messageListeners]) {
      if (this.current === null) return;
      cb(r.msg);
    }
  }

  private protocolFailure(message: string): void {
    const error: WebSocketTransportError = { kind: 'invalid-frame', message };
    this.report(error);
    this.lost({ error }, CLOSE_PROTOCOL, 'invalid frame');
  }

  /** The current connection is gone (or never came up): reconnect after the backoff, unless told otherwise. */
  private lost(info: Omit<DisconnectInfo, 'attempts'>, closeCode = 1000, closeReason = 'reconnecting'): void {
    const cur = this.current;
    if (!cur) return;
    const stable = cur.openedAt !== null && this.now() - cur.openedAt >= this.stableAfter;
    this.failures = stable ? 0 : this.failures + 1;
    this.teardown(closeCode, closeReason);
    if (!this.wantOpen) {
      this.setStatus('closed');
      return;
    }
    let again = true;
    if (this.opts.shouldReconnect) {
      try {
        again = this.opts.shouldReconnect({ ...info, attempts: Math.max(1, this.failures) });
      } catch {
        again = true;
      }
    }
    if (!again) {
      this.wantOpen = false;
      this.setStatus('closed');
      return;
    }
    this.setStatus('connecting');
    this.clearTimer('retryTimer');
    this.retryTimer = this.timers.setTimeout(() => this.attempt(), this.delay());
  }

  private delay(): number {
    const base = Math.min(this.maxDelay, this.initialDelay * Math.pow(this.factor, this.failures));
    return Math.max(0, Math.round(base * (1 - this.jitter * clamp01(this.random()))));
  }

  // ───────────── keep-alive ─────────────

  private schedulePing(): void {
    if (this.pingInterval <= 0) return;
    this.clearTimer('pingTimer');
    this.pingTimer = this.timers.setTimeout(() => {
      this.pingTimer = null;
      const socket = this.current?.socket;
      if (this._status !== 'open' || !socket) return;
      try {
        socket.send(SYNC_PING_TEXT);
      } catch (err) {
        const error: WebSocketTransportError = { kind: 'send-failed', error: err };
        this.report(error);
        this.lost({ error });
        return;
      }
      if (this.pongTimer === null) {
        this.pongTimer = this.timers.setTimeout(() => {
          this.pongTimer = null;
          if (this._status !== 'open') return;
          const error: WebSocketTransportError = { kind: 'timeout', phase: 'keep-alive' };
          this.report(error);
          this.lost({ error }, CLOSE_TIMEOUT, 'keep-alive timeout');
        }, this.pongTimeout);
      }
      this.schedulePing();
    }, this.pingInterval);
  }

  // ───────────── internals ─────────────

  /** Closes and forgets the current socket (its late events are ignored) and stops its timers. */
  private teardown(code: number, reason: string): void {
    this.clearTimer('connectTimer');
    this.clearTimer('pingTimer');
    this.clearTimer('pongTimer');
    const cur = this.current;
    this.current = null;
    if (!cur) return;
    const socket = cur.socket;
    if (!socket) return;
    for (const [type, fn] of cur.listeners) {
      try {
        socket.removeEventListener?.(type, fn);
      } catch {
        // Listeners are guarded by `current` anyway.
      }
    }
    safeClose(socket, code, reason);
  }

  private clearTimer(name: 'retryTimer' | 'connectTimer' | 'pingTimer' | 'pongTimer'): void {
    const h = this[name];
    if (h !== null) this.timers.clearTimeout(h);
    this[name] = null;
  }

  private setStatus(s: TransportStatus): void {
    if (this._status === s) return;
    this._status = s;
    for (const cb of [...this.statusListeners]) cb(s);
  }

  private report(error: WebSocketTransportError): void {
    try {
      this.opts.onError?.(error);
    } catch {
      // Diagnostics must not break the connection policy.
    }
  }
}

function safeClose(socket: WebSocketLike, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // Already closed or closing.
  }
}

function nonNegative(v: number | undefined, dflt: number, name: string): number {
  if (v === undefined) return dflt;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new RangeError(`${name} must be a non-negative number`);
  return v;
}

function clamp01(n: number): number {
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}
