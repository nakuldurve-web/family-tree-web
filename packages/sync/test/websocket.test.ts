/**
 * WebSocketTransport over a fake WebSocket and manual timers: connection
 * lifecycle, frame validation, reconnect backoff, keep-alive pings, and a
 * SyncClient end to end through it against the reference server.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SYNC_PING_TEXT,
  SYNC_PROTOCOL,
  encodeMessage,
  type ServerMessage,
} from '@ft/api-contract';
import {
  MemoryStorage,
  SyncClient,
  WebSocketTransport,
  type TransportStatus,
  type WebSocketLike,
  type WebSocketTransportError,
  type WebSocketTransportOptions,
} from '../src/index';
import { ReferenceServer, jsonEqual } from '../src/testing';
import { OWNER, TODAY, TREE, VIEWER, initialTree, putName, putPerson, uuidGen } from './helpers';

// ───────────── fakes ─────────────

type Listener = (ev: { data?: unknown; code?: number; reason?: string }) => void;

class FakeSocket implements WebSocketLike {
  static created: FakeSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.created.push(this);
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('socket is not open');
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.closedWith = { code, reason };
  }

  // ── test controls ──
  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }

  receive(data: unknown): void {
    this.emit('message', { data });
  }

  serverMessage(msg: ServerMessage): void {
    const enc = encodeMessage(msg);
    if (!enc.ok) throw new Error(enc.message);
    this.receive(enc.raw);
  }

  drop(code = 1006, reason = ''): void {
    this.readyState = 3;
    this.emit('close', { code, reason });
  }

  fail(): void {
    this.emit('error', {});
  }

  get listenerCount(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }

  private emit(type: string, ev: { data?: unknown; code?: number; reason?: string }): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }
}

class ManualTimers {
  now = 0;
  private next = 1;
  private tasks: Array<{ id: number; at: number; fn: () => void }> = [];

  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = this.next++;
    this.tasks.push({ id, at: this.now + Math.max(0, ms), fn });
    return id;
  };

  clearTimeout = (id: unknown): void => {
    this.tasks = this.tasks.filter((t) => t.id !== id);
  };

  get pending(): number {
    return this.tasks.length;
  }

  /** Delay until the next task, or null. */
  get nextDelay(): number | null {
    if (this.tasks.length === 0) return null;
    return Math.min(...this.tasks.map((t) => t.at)) - this.now;
  }

  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = this.tasks.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.tasks = this.tasks.filter((t) => t !== due);
      this.now = due.at;
      due.fn();
    }
    this.now = end;
  }
}

/** Lets promise continuations (async socket factories) run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function setup(opts: Partial<WebSocketTransportOptions> = {}) {
  FakeSocket.created = [];
  const timers = new ManualTimers();
  const errors: WebSocketTransportError[] = [];
  const t = new WebSocketTransport({
    url: 'wss://api.example/trees/t1/sync',
    createSocket: (url, protocols) => new FakeSocket(url, protocols),
    timers,
    now: () => timers.now,
    random: () => 0.5,
    onError: (e) => errors.push(e),
    ...opts,
  });
  const statuses: TransportStatus[] = [];
  const inbox: ServerMessage[] = [];
  t.onStatus((s) => statuses.push(s));
  t.onMessage((m) => inbox.push(m));
  const socket = (i = -1): FakeSocket => {
    const s = FakeSocket.created.at(i);
    if (!s) throw new Error('no socket');
    return s;
  };
  return { t, timers, errors, statuses, inbox, socket };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ───────────── tests ─────────────

describe('WebSocketTransport: lifecycle', () => {
  it('connects with the URL and subprotocols, opens, sends JSON and delivers parsed frames', async () => {
    const { t, statuses, inbox, socket } = setup();
    expect(t.status).toBe('closed');
    t.connect();
    expect(t.status).toBe('connecting');
    await settle();
    const s = socket();
    expect(s.url).toBe('wss://api.example/trees/t1/sync');
    expect(s.protocols).toEqual([SYNC_PROTOCOL]);
    expect(() => t.send({ t: 'ping' })).toThrow();
    s.open();
    expect(t.status).toBe('open');
    expect(statuses).toEqual(['connecting', 'open']);
    t.send({ t: 'hello', protocol: 2, lastSeq: null, clientId: 'c1' });
    expect(JSON.parse(s.sent[0] as string)).toEqual({ t: 'hello', protocol: 2, lastSeq: null, clientId: 'c1' });
    s.serverMessage({ t: 'welcome', seq: 3, role: 'owner', userId: OWNER });
    expect(inbox).toEqual([{ t: 'welcome', seq: 3, role: 'owner', userId: OWNER }]);
  });

  it('resolves subprotocols (and the URL) per attempt, so a fresh token can be used', async () => {
    let n = 0;
    const { t, socket } = setup({
      url: () => `wss://api.example/trees/t${n}/sync`,
      protocols: async () => [SYNC_PROTOCOL, `ft.bearer.${'a'.repeat(40)}${++n}`],
    });
    t.connect();
    await settle();
    expect(socket().protocols).toEqual([SYNC_PROTOCOL, `ft.bearer.${'a'.repeat(40)}1`]);
    expect(socket().url).toBe('wss://api.example/trees/t0/sync');
  });

  it('treats a socket that is already open (an accepted fetch upgrade) as open at once', async () => {
    const { t, socket } = setup({
      createSocket: async (url, protocols) => {
        const s = new FakeSocket(url, protocols);
        s.readyState = 1;
        return s;
      },
    });
    t.connect();
    await settle();
    expect(t.status).toBe('open');
    t.send({ t: 'ping' });
    expect(socket().sent).toEqual([SYNC_PING_TEXT]);
  });

  it('connect() while connecting or open does nothing; close() closes the socket and stops', async () => {
    const { t, statuses, socket, timers } = setup();
    t.connect();
    t.connect();
    await settle();
    expect(FakeSocket.created).toHaveLength(1);
    socket().open();
    t.connect();
    expect(FakeSocket.created).toHaveLength(1);
    t.close();
    expect(t.status).toBe('closed');
    expect(socket().closedWith).toEqual({ code: 1000, reason: 'client closed' });
    expect(statuses).toEqual(['connecting', 'open', 'closed']);
    // A late close event from the old socket changes nothing and schedules nothing.
    socket().drop(1000);
    timers.advance(120_000);
    expect(FakeSocket.created).toHaveLength(1);
    expect(t.status).toBe('closed');
    expect(timers.pending).toBe(0);
    expect(socket().listenerCount).toBe(0);
  });

  it('can connect again after close()', async () => {
    const { t, socket } = setup();
    t.connect();
    await settle();
    socket().open();
    t.close();
    t.connect();
    await settle();
    expect(FakeSocket.created).toHaveLength(2);
    socket().open();
    expect(t.status).toBe('open');
  });

  it('closing while the socket is still being created closes it once it arrives', async () => {
    let resolve!: (s: FakeSocket) => void;
    const { t } = setup({ createSocket: (url, protocols) => new Promise((r) => (resolve = () => r(new FakeSocket(url, protocols)))) });
    t.connect();
    await settle();
    t.close();
    resolve(undefined as never);
    await settle();
    const s = FakeSocket.created[0];
    expect(s?.closedWith).not.toBeNull();
    expect(t.status).toBe('closed');
  });

  it('unsubscribes listeners', async () => {
    const { t, socket } = setup();
    const got: ServerMessage[] = [];
    const states: TransportStatus[] = [];
    const offM = t.onMessage((m) => got.push(m));
    const offS = t.onStatus((s) => states.push(s));
    t.connect();
    await settle();
    offS();
    socket().open();
    socket().serverMessage({ t: 'pong' });
    offM();
    socket().serverMessage({ t: 'pong' });
    expect(got).toEqual([{ t: 'pong' }]);
    expect(states).toEqual(['connecting']);
  });

  it('uses the global WebSocket by default', async () => {
    FakeSocket.created = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    const t = new WebSocketTransport({ url: 'wss://api.example/x', protocols: ['ft.sync'] });
    t.connect();
    await settle();
    expect(FakeSocket.created).toHaveLength(1);
    expect(FakeSocket.created[0]?.protocols).toEqual(['ft.sync']);
    t.close();
  });
});

describe('WebSocketTransport: frames', () => {
  it('drops the connection on a frame that is not a valid server message, and reconnects', async () => {
    for (const bad of ['not json', '{"t":"nope"}', new ArrayBuffer(4), JSON.stringify({ t: 'ack', opId: 'x', seq: 1 })]) {
      const { t, socket, inbox, errors, statuses, timers } = setup();
      t.connect();
      await settle();
      socket().open();
      socket().receive(bad);
      expect(inbox).toEqual([]);
      expect(errors.map((e) => e.kind)).toEqual(['invalid-frame']);
      expect(socket().closedWith?.code).toBe(4400);
      expect(statuses.at(-1)).toBe('connecting');
      timers.advance(timers.nextDelay ?? 0);
      await settle();
      expect(FakeSocket.created).toHaveLength(2);
    }
  });

  it('refuses to send a message larger than the protocol allows', async () => {
    const { t, socket } = setup();
    t.connect();
    await settle();
    socket().open();
    const huge = { t: 'hello', protocol: 2, lastSeq: null, clientId: 'x'.repeat(1_100_000) } as const;
    expect(() => t.send(huge)).toThrow(/too large|limit/);
    expect(socket().sent).toEqual([]);
  });

  it('a send that fails drops the connection (the client resends after the next hello)', async () => {
    const { t, socket, statuses, errors } = setup();
    t.connect();
    await settle();
    const s = socket();
    s.open();
    s.readyState = 2;
    expect(() => t.send({ t: 'ping' })).toThrow();
    expect(errors.map((e) => e.kind)).toEqual(['send-failed']);
    await settle();
    expect(statuses.at(-1)).toBe('connecting');
  });
});

describe('WebSocketTransport: reconnects', () => {
  it('reconnects after an unexpected close with exponential, capped, jittered backoff', async () => {
    const { t, socket, timers, statuses } = setup({
      reconnect: { initialDelayMs: 1000, maxDelayMs: 8000, factor: 2, jitter: 0.5 },
      random: () => 1, // full jitter: delay × (1 − 0.5)
    });
    t.connect();
    await settle();
    socket().open();
    socket().drop();
    expect(t.status).toBe('connecting');
    expect(statuses).toEqual(['connecting', 'open', 'connecting']);
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      delays.push(timers.nextDelay as number);
      timers.advance(timers.nextDelay as number);
      await settle();
      socket().drop(); // fails before opening
    }
    // An unstable connection doubles the delay each time: 2000, 4000, 8000 (cap), halved by jitter.
    expect(delays).toEqual([1000, 2000, 4000, 4000, 4000, 4000]);
    expect(FakeSocket.created).toHaveLength(7);
  });

  it('starts the backoff over after a connection that stayed up', async () => {
    const { t, socket, timers } = setup({ reconnect: { initialDelayMs: 1000, maxDelayMs: 60_000, factor: 2, jitter: 0 }, stableAfterMs: 10_000, pingIntervalMs: 0 });
    t.connect();
    await settle();
    socket().drop();
    expect(timers.nextDelay).toBe(2000);
    timers.advance(2000);
    await settle();
    socket().drop();
    expect(timers.nextDelay).toBe(4000);
    timers.advance(4000);
    await settle();
    socket().open();
    timers.advance(30_000);
    socket().drop();
    expect(timers.nextDelay).toBe(1000);
  });

  it('gives up an attempt that does not open in time', async () => {
    const { t, timers, errors, socket } = setup({ connectTimeoutMs: 5000, reconnect: { initialDelayMs: 100, jitter: 0 } });
    t.connect();
    await settle();
    timers.advance(5000);
    expect(errors.map((e) => e.kind)).toEqual(['timeout']);
    expect(socket().closedWith).not.toBeNull();
    timers.advance(timers.nextDelay as number);
    await settle();
    expect(FakeSocket.created).toHaveLength(2);
  });

  it('retries when the socket cannot be created', async () => {
    let fail = true;
    const { t, timers, errors, statuses } = setup({
      createSocket: async (url, protocols) => {
        if (fail) throw new Error('HTTP 503');
        return new FakeSocket(url, protocols);
      },
      reconnect: { initialDelayMs: 100, jitter: 0 },
    });
    t.connect();
    await settle();
    expect(errors.map((e) => e.kind)).toEqual(['connect-failed']);
    expect(t.status).toBe('connecting');
    fail = false;
    timers.advance(timers.nextDelay as number);
    await settle();
    FakeSocket.created[0]?.open();
    expect(statuses.at(-1)).toBe('open');
  });

  it('an error event loses the connection like a close', async () => {
    const { t, socket, timers } = setup({ reconnect: { initialDelayMs: 100, jitter: 0 } });
    t.connect();
    await settle();
    socket().open();
    socket().fail();
    expect(t.status).toBe('connecting');
    socket().drop(); // the close that follows the error is not counted twice
    expect(timers.pending).toBe(1);
  });

  it('stops when shouldReconnect says so', async () => {
    const seen: Array<{ code?: number; attempts: number }> = [];
    const { t, socket, timers, statuses } = setup({
      shouldReconnect: (info) => {
        seen.push({ code: info.code, attempts: info.attempts });
        return info.code !== 4401;
      },
    });
    t.connect();
    await settle();
    socket().open();
    socket().drop(4401, 'unauthorized');
    expect(t.status).toBe('closed');
    expect(statuses.at(-1)).toBe('closed');
    expect(timers.pending).toBe(0);
    expect(seen).toEqual([{ code: 4401, attempts: 1 }]);
    // connect() starts over.
    t.connect();
    await settle();
    expect(FakeSocket.created).toHaveLength(2);
  });
});

describe('WebSocketTransport: keep-alive', () => {
  it('pings while open and reconnects when nothing comes back in time', async () => {
    const { t, socket, timers, errors } = setup({ pingIntervalMs: 20_000, pongTimeoutMs: 5000, reconnect: { initialDelayMs: 100, jitter: 0 } });
    t.connect();
    await settle();
    const s = socket();
    s.open();
    timers.advance(19_999);
    expect(s.sent).toEqual([]);
    timers.advance(1);
    expect(s.sent).toEqual([SYNC_PING_TEXT]);
    s.serverMessage({ t: 'pong' });
    timers.advance(20_000);
    expect(s.sent).toEqual([SYNC_PING_TEXT, SYNC_PING_TEXT]);
    timers.advance(4999);
    expect(t.status).toBe('open');
    timers.advance(1);
    expect(errors.map((e) => e.kind)).toEqual(['timeout']);
    expect(s.closedWith?.code).toBe(4408);
    expect(t.status).toBe('connecting');
    timers.advance(timers.nextDelay as number);
    await settle();
    expect(FakeSocket.created).toHaveLength(2);
  });

  it('a valid frame before the timeout keeps the connection', async () => {
    const { t, socket, timers } = setup({ pingIntervalMs: 1000, pongTimeoutMs: 500 });
    t.connect();
    await settle();
    socket().open();
    timers.advance(1000);
    for (let i = 0; i < 5; i++) {
      timers.advance(499);
      socket().serverMessage({ t: 'pong' });
      timers.advance(501);
    }
    expect(t.status).toBe('open');
    expect(socket().sent).toHaveLength(6);
    expect(FakeSocket.created).toHaveLength(1);
  });

  it('pingIntervalMs 0 disables keep-alive', async () => {
    const { t, socket, timers } = setup({ pingIntervalMs: 0 });
    t.connect();
    await settle();
    socket().open();
    timers.advance(10 * 60_000);
    expect(socket().sent).toEqual([]);
    expect(t.status).toBe('open');
  });
});

describe('WebSocketTransport: with SyncClient', () => {
  /** Bridges fake sockets to a ReferenceServer, delivering asynchronously like a network. */
  function bridge(server: ReferenceServer, userId: string, sockets: FakeSocket[]) {
    return async (url: string, protocols: string[]): Promise<WebSocketLike> => {
      const s = new FakeSocket(url, protocols);
      sockets.push(s);
      const conn = server.connect(
        TREE,
        userId,
        (msg) => queueMicrotask(() => s.readyState === 1 && s.serverMessage(msg)),
        () => queueMicrotask(() => s.readyState === 1 && s.drop(4403)),
      );
      const send = s.send.bind(s);
      s.send = (data: string) => {
        send(data);
        queueMicrotask(() => conn.receiveRaw(data));
      };
      const close = s.close.bind(s);
      s.close = (code, reason) => {
        close(code, reason);
        conn.close();
      };
      s.readyState = 1;
      return s;
    };
  }

  it('two clients converge through the transport, and one catches up after a dropped connection', async () => {
    const server = new ReferenceServer({ today: TODAY, newId: uuidGen(0x51) });
    server.createTree(TREE, initialTree());
    const timers = new ManualTimers();
    const mk = (user: string, prefix: number) => {
      const sockets: FakeSocket[] = [];
      const transport = new WebSocketTransport({ url: 'wss://x/sync', createSocket: bridge(server, user, sockets), timers, now: () => timers.now, random: () => 0 });
      const client = new SyncClient({ treeId: TREE, userId: user, nodeId: `n-${prefix}`, storage: new MemoryStorage(), transport, newOpId: uuidGen(prefix) });
      return { transport, client, sockets };
    };
    const a = mk(OWNER, 0xa1);
    const b = mk(VIEWER, 0xb1);
    await a.client.start();
    await b.client.start();
    await vi.waitFor(() => expect(a.client.synced && b.client.synced).toBe(true));
    a.client.submit(putPerson('p-new'));
    a.client.submit(putName('n-new', 'p-new', 'Meera'));
    await vi.waitFor(() => expect(b.client.seq).toBe(server.seq(TREE)));
    await vi.waitFor(() => expect(a.client.pending).toEqual([]));
    expect(jsonEqual(b.client.confirmed, server.projectedState(TREE, VIEWER))).toBe(true);

    // The viewer's connection drops; edits go on; it reconnects after the backoff and catches up.
    expect(b.sockets).toHaveLength(1);
    b.sockets[0]?.drop();
    expect(b.transport.status).toBe('connecting');
    a.client.submit(putPerson('p-later'));
    await vi.waitFor(() => expect(a.client.pending).toEqual([]));
    timers.advance(timers.nextDelay ?? 0);
    await vi.waitFor(() => expect(b.client.seq).toBe(server.seq(TREE)));
    expect(b.sockets).toHaveLength(2);
    expect(b.client.status).toBe('open');
    expect(jsonEqual(b.client.confirmed, server.projectedState(TREE, VIEWER))).toBe(true);
    expect(server.internalErrors).toEqual([]);
    a.client.stop();
    b.client.stop();
    expect(a.transport.status).toBe('closed');
  });
});
