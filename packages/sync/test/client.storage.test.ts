import { describe, expect, it } from 'vitest';
import { formatHlc, parseHlc, type TreeState } from '@ft/core';
import { PROTOCOL_VERSION } from '@ft/api-contract';
import { MemoryStorage, SyncClient, UNSYNCED_SEQ, parsePersistedTree, type PersistedTree, type SyncEvent, type SyncStorage } from '../src/index';
import { placeholderState } from '../src/internal/ops';
import { OWNER, ScriptedTransport, TREE, VIEWER, initialTree, makeOp, projected, putName, putPerson, scripted, sendSnapshot, steppingClock, uuidGen } from './helpers';

const base = (): TreeState => projected(initialTree(), OWNER);

function newClient(storage: SyncStorage, transport = new ScriptedTransport(), seed = 5): { client: SyncClient; transport: ScriptedTransport; events: SyncEvent[] } {
  const client = new SyncClient({
    treeId: TREE,
    userId: OWNER,
    nodeId: 'dev-1',
    storage,
    transport,
    now: steppingClock(),
    newOpId: uuidGen(seed),
  });
  const events: SyncEvent[] = [];
  client.subscribe((e) => events.push(e));
  return { client, transport, events };
}

describe('persistence', () => {
  it('coalesces a burst of changes into one save', async () => {
    const { client, storage, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    await client.flush();
    const before = storage.saves;
    for (let i = 0; i < 25; i++) client.submit(putPerson(`b${i}`));
    await client.flush();
    expect(storage.saves - before).toBe(1);
    expect(storage.peek(TREE)?.pending).toHaveLength(25);
  });

  it('never runs two saves at once and always ends with the latest data', async () => {
    let active = 0;
    let maxActive = 0;
    const inner = new MemoryStorage();
    const slow: SyncStorage = {
      load: (id) => inner.load(id),
      save: async (id, data) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 2));
        await inner.save(id, data);
        active--;
      },
    };
    const { client, transport } = newClient(slow);
    await client.start();
    transport.setStatus('open');
    sendSnapshot(transport, base(), 1);
    client.submit(putPerson('x1'));
    await new Promise((r) => setTimeout(r, 1));
    client.submit(putPerson('x2'));
    client.submit(putPerson('x3'));
    await client.flush();
    expect(maxActive).toBe(1);
    expect(inner.peek(TREE)?.pending.map((o) => (o as unknown as { value: { id: string } }).value.id)).toEqual(['x1', 'x2', 'x3']);
  });

  it('stores confirmed state, seq, the queue and the clock', async () => {
    const { client, storage, transport } = await scripted();
    sendSnapshot(transport, base(), 4);
    const op = client.submit(putPerson('p9'));
    await client.flush();
    const saved = storage.peek(TREE) as PersistedTree;
    expect(saved.seq).toBe(4);
    expect(saved.confirmed).toEqual(base());
    expect(saved.pending).toEqual([op]);
    expect(saved.hlc).toBe(op.hlc);
    expect(saved.userId).toBe(OWNER);
  });

  it('restores everything on restart and resends the queue after hello', async () => {
    const storage = new MemoryStorage();
    const first = await scripted({ storage });
    sendSnapshot(first.transport, base(), 4);
    const op = first.client.submit(putPerson('p9'));
    await first.client.flush();
    first.client.stop();

    const { client, transport, events } = newClient(storage);
    await client.start();
    expect(client.synced).toBe(true);
    expect(client.seq).toBe(4);
    expect(client.confirmed).toEqual(base());
    expect(client.pending).toEqual([op]);
    expect(client.state.persons.p9).toBeDefined();
    expect(events).toContainEqual({ type: 'state', cause: 'load' });
    transport.setStatus('open');
    expect(transport.sent).toEqual([
      { t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: 4, clientId: 'dev-1' },
      { t: 'ops', ops: [op] },
    ]);
    // The clock continues from the persisted HLC even if the wall clock went backwards.
    const later = client.submit(putPerson('p10'));
    expect(later.hlc > op.hlc).toBe(true);
  });

  it('a client started right after another one was stopped loads its last changes', async () => {
    const storage = new MemoryStorage();
    const first = await scripted({ storage });
    sendSnapshot(first.transport, base(), 1);
    await first.client.flush();
    const op = first.client.submit(putPerson('p9'));
    first.client.stop(); // its save of `op` is still scheduled (e.g. a component unmounts and remounts)
    const { client } = newClient(storage);
    await client.start();
    expect(client.pending).toEqual([op]);
    expect(client.seq).toBe(1);
    client.submit(putPerson('p10'));
    await client.flush();
    expect(storage.peek(TREE)?.pending).toHaveLength(2);
  });

  it('runs the storage calls of successive clients of one tree one at a time, in order', async () => {
    const log: string[] = [];
    const inner = new MemoryStorage();
    const slow: SyncStorage = {
      load: async (id) => {
        log.push('load');
        return inner.load(id);
      },
      save: async (id, data) => {
        log.push('save:start');
        await new Promise((r) => setTimeout(r, 5));
        await inner.save(id, data);
        log.push('save:end');
      },
    };
    const first = newClient(slow);
    await first.client.start();
    first.transport.setStatus('open');
    sendSnapshot(first.transport, base(), 1);
    first.client.stop();
    const second = newClient(slow, new ScriptedTransport(), 6);
    await second.client.start();
    expect(log).toEqual(['load', 'save:start', 'save:end', 'load']);
    expect(second.client.seq).toBe(1);
  });

  it('keeps edits made before loading finished, after the persisted queue', async () => {
    const storage = new MemoryStorage();
    const old = makeOp(putPerson('p8'), '00000007-0000-4000-8000-000000000001');
    await storage.save(TREE, { confirmed: base(), seq: 2, pending: [old], hlc: old.hlc });
    const { client } = newClient(storage);
    const early = client.submit(putPerson('p9'));
    const started = client.start();
    expect(client.pending).toEqual([early]);
    await started;
    expect(client.pending).toEqual([old, early]);
    expect(client.seq).toBe(2);
    await client.flush();
    expect(storage.peek(TREE)?.pending).toEqual([old, early]);
  });

  it('does not overwrite stored data before it has been loaded', async () => {
    const storage = new MemoryStorage();
    await storage.save(TREE, { confirmed: base(), seq: 9, pending: [], hlc: null });
    const { client } = newClient(storage);
    client.submit(putPerson('p9'));
    await Promise.resolve();
    expect(storage.peek(TREE)?.seq).toBe(9);
    expect(storage.peek(TREE)?.pending).toEqual([]);
    await client.start();
    await client.flush();
    expect(storage.peek(TREE)?.seq).toBe(9);
    expect(storage.peek(TREE)?.pending).toHaveLength(1);
  });

  it('starts fresh (and says so) when stored data is corrupt', async () => {
    const storage = new MemoryStorage();
    storage.putRaw(TREE, { nonsense: true });
    const { client, events } = newClient(storage);
    await client.start();
    expect(client.synced).toBe(false);
    expect(events.some((e) => e.type === 'error' && e.code === 'storage')).toBe(true);
  });

  it('drops invalid persisted ops but keeps the rest', async () => {
    const storage = new MemoryStorage();
    const good = makeOp(putPerson('p8'), '00000007-0000-4000-8000-000000000001');
    storage.putRaw(TREE, { confirmed: base(), seq: 1, pending: [good, { type: 'entity.put' }, good], hlc: 'garbage' });
    const { client, events } = newClient(storage);
    await client.start();
    expect(client.pending).toEqual([good]);
    expect(events.some((e) => e.type === 'error' && e.code === 'storage' && /dropped 2/.test(e.message))).toBe(true);
    await client.flush();
    expect(storage.peek(TREE)?.pending).toEqual([good]);
    expect(storage.peek(TREE)?.hlc).toBeNull();
  });

  it('drops a persisted clock beyond any storable time, so the client can still submit', async () => {
    // Written by a build that observed such an op from a server that did not refuse it yet: every
    // op stamped after it would carry a time core refuses to apply.
    const storage = new MemoryStorage();
    const poisoned = formatHlc({ time: 9_000_000_000_000_000, counter: 3, node: 'evil' });
    storage.putRaw(TREE, { confirmed: base(), seq: 1, pending: [], hlc: poisoned });
    const { client } = newClient(storage);
    await client.start();
    const op = client.submit(putPerson('p8'));
    expect(parseHlc(op.hlc).time).toBeLessThan(9_000_000_000_000_000);
  });

  it('reports save failures without breaking the client', async () => {
    let failSaves = true;
    const inner = new MemoryStorage();
    const flaky: SyncStorage = {
      load: (id) => inner.load(id),
      save: async (id, data) => {
        if (failSaves) throw new Error('quota');
        await inner.save(id, data);
      },
    };
    const { client, transport, events } = newClient(flaky);
    await client.start();
    transport.setStatus('open');
    sendSnapshot(transport, base(), 1);
    await client.flush();
    expect(events).toContainEqual({ type: 'error', code: 'storage', message: 'could not save: quota', fatal: false });
    failSaves = false;
    client.submit(putPerson('p9'));
    await client.flush();
    expect(inner.peek(TREE)?.pending).toHaveLength(1);
  });

  // The previous version of this test let a client whose load() had failed save over
  // the stored data, i.e. it asserted the loss of whatever the device had queued.
  it('never overwrites stored data it could not read, and merges it once a read succeeds', async () => {
    const inner = new MemoryStorage();
    const queued = makeOp(putPerson('p8'), '00000007-0000-4000-8000-000000000001');
    await inner.save(TREE, { confirmed: base(), seq: 2, pending: [queued], hlc: queued.hlc, userId: OWNER });
    let failLoads = 2;
    const flaky: SyncStorage = {
      load: async (id) => {
        if (failLoads-- > 0) throw new Error('disk on fire');
        return inner.load(id);
      },
      save: (id, data) => inner.save(id, data),
    };
    const { client, transport, events } = newClient(flaky);
    await client.start();
    expect(events).toContainEqual({ type: 'error', code: 'storage', message: 'could not load: disk on fire', fatal: false });
    expect(client.pending).toEqual([]);
    transport.setStatus('open');
    sendSnapshot(transport, base(), 5);
    const mine = client.submit(putPerson('p9'));
    await client.flush();
    // The retry before the save failed too: nothing was written.
    expect(events.some((e) => e.type === 'error' && /not overwritten/.test(e.message))).toBe(true);
    expect(inner.peek(TREE)?.pending).toEqual([queued]);
    expect(inner.peek(TREE)?.seq).toBe(2);
    // The next save reads it first: the stored op is kept (ahead of the newer one) and sent now.
    transport.clearSent();
    client.submit(putName('n9', 'p9', 'Nina'));
    await client.flush();
    expect(client.pending.map((o) => o.opId)).toEqual([queued.opId, mine.opId, expect.any(String)]);
    expect(inner.peek(TREE)?.pending.map((o) => o.opId)).toEqual(client.pending.map((o) => o.opId));
    expect(inner.peek(TREE)?.seq).toBe(5); // the newer confirmed state from the server is kept
    expect(transport.sentOf('ops').flatMap((m) => m.ops.map((o) => o.opId))).toContain(queued.opId);
  });

  it('refuses data stored for another user: it is neither shown nor resent', async () => {
    const storage = new MemoryStorage();
    const first = await scripted({ storage });
    sendSnapshot(first.transport, base(), 3); // the owner's projection
    const ownerOp = first.client.submit(putPerson('p9'));
    await first.client.flush();
    first.client.stop();

    const second = await scripted({ storage, user: VIEWER, open: false });
    expect(second.client.synced).toBe(false);
    expect(second.client.confirmed).toEqual(placeholderState());
    expect(second.client.pending).toEqual([]);
    expect(second.events.some((e) => e.type === 'error' && e.code === 'storage' && /another user/.test(e.message))).toBe(true);
    second.transport.setStatus('open');
    expect(second.transport.sentOf('hello')[0]?.lastSeq).toBeNull();
    expect(second.transport.sentOf('ops')).toEqual([]);
    // The owner's unsent op survives: the viewer's client does not save over it.
    second.client.submit(putPerson('p10'));
    sendSnapshot(second.transport, projected(initialTree(), VIEWER), 3);
    await second.client.flush();
    expect(storage.peek(TREE)?.pending).toEqual([ownerOp]);
    expect(storage.peek(TREE)?.userId).toBe(OWNER);
  });

  it('replaces data of another user when it holds no unsent ops', async () => {
    const storage = new MemoryStorage();
    await storage.save(TREE, { confirmed: base(), seq: 3, pending: [], hlc: null, userId: OWNER });
    const { client, transport, events, storage: same } = await scripted({ storage, user: VIEWER });
    expect(client.synced).toBe(false);
    expect(events.some((e) => e.type === 'error' && /another user/.test(e.message))).toBe(true);
    sendSnapshot(transport, projected(initialTree(), VIEWER), 3);
    await client.flush();
    expect(same.peek(TREE)?.userId).toBe(VIEWER);
    expect(same.peek(TREE)?.confirmed).toEqual(projected(initialTree(), VIEWER));
  });

  it('recognises another user\'s data written without a userId by the actors of its ops', async () => {
    const storage = new MemoryStorage();
    const ownerOp = makeOp(putPerson('p8'), '00000007-0000-4000-8000-000000000001', OWNER);
    storage.putRaw(TREE, { confirmed: base(), seq: 3, pending: [ownerOp], hlc: null });
    const { client } = await scripted({ storage, user: VIEWER, open: false });
    expect(client.synced).toBe(false);
    expect(client.pending).toEqual([]);
  });
});

describe('lifecycle', () => {
  it('start() is idempotent while running', async () => {
    const { client, transport } = newClient(new MemoryStorage());
    const a = client.start();
    const b = client.start();
    expect(a).toBe(b);
    await a;
    expect(transport.connectCalls).toBe(1);
  });

  it('a stop() during loading cancels that start; a later start connects once', async () => {
    const { client, transport } = newClient(new MemoryStorage());
    const first = client.start();
    client.stop();
    const second = client.start();
    await Promise.all([first, second]);
    expect(transport.connectCalls).toBe(1);
  });

  it('stop() detaches and closes; start() reattaches', async () => {
    const { client, transport } = await scripted();
    client.stop();
    expect(client.status).toBe('closed');
    expect(transport.closeCalls).toBe(1);
    sendSnapshot(transport, base(), 1);
    expect(client.synced).toBe(false);
    await client.start();
    transport.setStatus('open');
    sendSnapshot(transport, base(), 1);
    expect(client.synced).toBe(true);
  });

  it('a start() whose connect() throws can be retried', async () => {
    const transport = new ScriptedTransport();
    let fail = true;
    transport.connect = () => {
      transport.connectCalls++;
      if (fail) throw new SyntaxError('bad url');
    };
    const { client } = newClient(new MemoryStorage(), transport);
    await expect(client.start()).rejects.toThrow('bad url');
    fail = false;
    await client.start();
    expect(transport.connectCalls).toBe(2);
    transport.setStatus('open');
    expect(transport.sentOf('hello')).toHaveLength(1); // attached once, not twice
  });

  it("mirrors a transport that is already connecting when it starts", async () => {
    const transport = new ScriptedTransport();
    transport.status = 'connecting';
    const { client } = newClient(new MemoryStorage(), transport);
    await client.start();
    expect(client.status).toBe('connecting');
  });

  it('exposes a placeholder state before any sync', async () => {
    const { client } = newClient(new MemoryStorage());
    expect(client.confirmed).toEqual(placeholderState());
    expect(client.state).toEqual(placeholderState());
    expect(client.seq).toBe(0);
    expect(client.pending).toEqual([]);
  });
});

describe('parsePersistedTree', () => {
  const ok = (): Record<string, unknown> => ({ confirmed: base(), seq: 3, pending: [], hlc: null });

  it('accepts what the client writes', () => {
    const r = parsePersistedTree(ok());
    expect(r.ok && r.value.seq).toBe(3);
    expect(parsePersistedTree({ ...ok(), seq: UNSYNCED_SEQ }).ok).toBe(true);
  });

  it.each([
    ['not an object', 'x'],
    ['array', []],
    ['seq below -1', { ...ok(), seq: -2 }],
    ['fractional seq', { ...ok(), seq: 1.5 }],
    ['missing collection', { ...ok(), confirmed: { ...base(), persons: undefined } }],
    ['missing settings', { ...ok(), confirmed: { ...base(), settings: null } }],
    ['pending not an array', { ...ok(), pending: {} }],
    ['invalid userId', { ...ok(), userId: 42 }],
  ])('rejects %s', (_label, raw) => {
    expect(parsePersistedTree(raw).ok).toBe(false);
  });
});

describe('MemoryStorage', () => {
  it('isolates stored values from callers', async () => {
    const s = new MemoryStorage();
    const data: PersistedTree = { confirmed: base(), seq: 1, pending: [], hlc: null };
    await s.save(TREE, data);
    data.seq = 99;
    const loaded = (await s.load(TREE)) as PersistedTree;
    expect(loaded.seq).toBe(1);
    loaded.seq = 50;
    expect(s.peek(TREE)?.seq).toBe(1);
    expect(await s.load('other')).toBeNull();
    s.delete(TREE);
    expect(s.peek(TREE)).toBeNull();
  });
});
