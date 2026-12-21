import { describe, expect, it } from 'vitest';
import { applyOps, type OpBody } from '@ft/core';
import { MAX_OPS_PER_MESSAGE, type ClientMessage, type ServerMessage } from '@ft/api-contract';
import { MemoryStorage, SyncClient, type Transport, type TransportStatus } from '../src/index';
import { ReferenceServer, flushAll, jsonEqual, type ServerConnection, type Today } from '../src/testing';
import { MAX_OP_BYTES, opBytes } from '../src/internal/ops';
import {
  CONTRIB,
  EDITOR,
  NOW,
  OWNER,
  TODAY,
  TREE,
  VIEWER,
  batchOfSize,
  initialTree,
  network,
  patchPerson,
  peer,
  projected,
  putName,
  putPerson,
  scripted,
  sendSnapshot,
  seqOp,
  uuidGen,
  type Net,
} from './helpers';

function expectConverged(net: Net): void {
  for (const p of net.peers) {
    expect(p.client.pending).toEqual([]);
    expect(p.client.seq).toBe(net.server.seq(TREE));
    expect(jsonEqual(p.client.confirmed, net.server.projectedState(TREE, p.user))).toBe(true);
  }
  expect(net.server.internalErrors).toEqual([]);
}

describe('basic sync', () => {
  it('a fresh client gets a projected snapshot and its own edits come back confirmed', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    expect(a.client.status).toBe('open');
    expect(a.client.role).toBe('owner');
    expect(b.client.role).toBe('editor');
    expect(a.client.synced).toBe(true);

    const op = a.client.submit(putPerson('p9'));
    expect(a.client.state.persons.p9).toBeDefined();
    expect(b.client.state.persons.p9).toBeUndefined();
    net.flush();
    expect(net.server.outcome(TREE, op.opId)).toEqual({ kind: 'applied', seq: 1 });
    expect(b.client.state.persons.p9).toBeDefined();
    expectConverged(net);
  });

  it('concurrent edits to one field converge on the server order (last writer wins)', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    a.client.submit(patchPerson('p1', { sex: 'other' }));
    b.client.submit(patchPerson('p1', { sex: 'unknown' }));
    // b's message reaches the server first, a's second: a wins.
    b.transport.deliverToServer();
    a.transport.deliverToServer();
    net.flush();
    expect(net.server.state(TREE).persons.p1?.sex).toBe('other');
    expect(a.client.state.persons.p1?.sex).toBe('other');
    expect(b.client.state.persons.p1?.sex).toBe('other');
    expectConverged(net);
  });

  it('keeps showing local edits on top of remote ones until they are confirmed', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    b.client.submit(putName('n9', 'p1', 'Raj'));
    a.client.submit(patchPerson('p2', { living: 'deceased' }));
    // b's op reaches the server and a hears about it before its own op is sent.
    b.transport.deliverToServer();
    a.transport.deliverToClient();
    expect(a.client.confirmed.names.n9).toBeDefined();
    expect(a.client.state.persons.p2?.living).toBe('deceased');
    expect(a.client.pending).toHaveLength(1);
    net.flush();
    expectConverged(net);
  });
});

describe('offline and reconnect', () => {
  it('queues edits while offline and sends them in order on reconnect', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    a.transport.setOnline(false);
    expect(a.client.status).toBe('connecting');
    const ops = [a.client.submit(putPerson('p9')), a.client.submit(putName('n9', 'p9', 'Nina')), a.client.submit(patchPerson('p9', { sex: 'female' }))];
    expect(a.client.pending).toEqual(ops);
    net.flush();
    expect(b.client.state.persons.p9).toBeUndefined();
    a.transport.setOnline(true);
    expect(a.client.status).toBe('open');
    net.flush();
    expect(net.server.log(TREE).map((o) => o.opId)).toEqual(ops.map((o) => o.opId));
    expect(b.client.state.persons.p9?.sex).toBe('female');
    expectConverged(net);
  });

  it('reconnects with lastSeq and catches up with ops instead of a snapshot', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    a.client.submit(putPerson('p9'));
    net.flush();
    b.transport.setOnline(false);
    a.client.submit(putPerson('p10'));
    a.client.submit(patchPerson('p10', { sex: 'male' }));
    net.flush();
    const snapshotsBefore = net.server.stats.snapshots.hello;
    b.transport.setOnline(true);
    expect(b.transport.sent.filter((m) => m.t === 'hello').at(-1)).toMatchObject({ lastSeq: 1 });
    net.flush();
    expect(net.server.stats.snapshots.hello).toBe(snapshotsBefore);
    expect(b.client.state.persons.p10?.sex).toBe('male');
    expectConverged(net);
  });

  it('resumes from storage after a restart, catching up from the persisted seq', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    a.client.submit(putPerson('p9'));
    net.flush();
    await b.client.flush();
    b.client.stop();
    a.client.submit(putPerson('p10'));
    net.flush();
    const restarted = await peer(net.server, EDITOR, 2, { storage: b.storage, transport: b.transport });
    net.peers[1] = restarted;
    expect(restarted.client.seq).toBe(1);
    net.flush();
    expect(restarted.client.state.persons.p10).toBeDefined();
    expectConverged(net);
  });

  it('an op applied just before a disconnect is not applied twice when resent', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a] = net.peers as [Net['peers'][0]];
    const op = a.client.submit(patchPerson('p1', { privacy: { names: 'admins' } }));
    a.transport.deliverToServer(); // the server applies it and answers...
    a.transport.disconnect(); // ...but the answers are lost
    expect(a.client.pending).toEqual([op]);
    net.flush();
    expect(net.server.log(TREE).filter((o) => o.opId === op.opId)).toHaveLength(1);
    expectConverged(net);
  });

  it('recovers from a lost ops message with a gap resync', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    a.client.submit(putPerson('p9'));
    a.transport.deliverToServer();
    expect(b.transport.dropToClient()).toBe(1);
    a.client.submit(putPerson('p10'));
    a.transport.deliverToServer();
    b.transport.deliverToClient();
    expect(b.events).toContainEqual({ type: 'resync', reason: 'gap', lastSeq: 0 });
    net.flush();
    expect(b.client.state.persons.p9).toBeDefined();
    expect(b.client.state.persons.p10).toBeDefined();
    expectConverged(net);
  });
});

describe('rejections', () => {
  it('rolls back an edit that lost a race with a delete', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    a.client.submit({ type: 'entity.delete', entity: 'person', id: 'p2' });
    const late = b.client.submit(putName('n9', 'p2', 'Late'));
    expect(b.client.state.names.n9).toBeDefined();
    a.transport.deliverToServer();
    net.flush();
    expect(b.events).toContainEqual(expect.objectContaining({ type: 'rejected', op: late, code: 'deleted' }));
    expect(b.client.state.names.n9).toBeUndefined();
    expectConverged(net);
  });

  it('rejects what a viewer may not do', async () => {
    const net = await network([VIEWER, OWNER]);
    net.flush();
    const [v] = net.peers as [Net['peers'][0]];
    const op = v.client.submit(patchPerson('p1', { sex: 'other' }));
    net.flush();
    expect(v.events).toContainEqual(expect.objectContaining({ type: 'rejected', op, code: 'forbidden' }));
    expect(v.client.state.persons.p1?.sex).toBe('male');
    expectConverged(net);
  });
});

describe('suggestions', () => {
  it("turns a contributor's edit into a suggestion that an owner can approve", async () => {
    const net = await network([CONTRIB, OWNER]);
    net.flush();
    const [c, o] = net.peers as [Net['peers'][0], Net['peers'][0]];
    const op = c.client.submit(putPerson('p9', { createdBy: CONTRIB }));
    expect(c.client.state.persons.p9).toBeDefined();
    net.flush();
    const suggested = c.events.find((e) => e.type === 'suggested');
    expect(suggested).toMatchObject({ type: 'suggested', op });
    const suggestionId = (suggested as { suggestionId: string }).suggestionId;
    // The contributor no longer sees the person, but sees their own pending suggestion.
    expect(c.client.state.persons.p9).toBeUndefined();
    expect(c.client.state.suggestions[suggestionId]).toMatchObject({ authorUserId: CONTRIB, status: 'pending', ops: [putPerson('p9', { createdBy: CONTRIB })] });
    expect(o.client.state.suggestions[suggestionId]?.status).toBe('pending');

    o.client.submit({ type: 'suggestion.decide', id: suggestionId, status: 'approved' });
    net.flush();
    expect(c.client.state.persons.p9).toBeDefined();
    expect(c.client.state.suggestions[suggestionId]?.status).toBe('approved');
    expectConverged(net);
  });

  it('lets a contributor add a person and then their name, as two suggestions approved in order', async () => {
    const net = await network([CONTRIB, OWNER]);
    net.flush();
    const [c, o] = net.peers as [Net['peers'][0], Net['peers'][0]];
    const person = c.client.submit(putPerson('p9', { createdBy: CONTRIB }));
    const nameOf = c.client.submit(putName('n9', 'p9', 'Nina')); // applies on top of the pending person
    net.flush();
    expect(c.events.filter((e) => e.type === 'rejected')).toEqual([]);
    const ids = c.events.flatMap((e) => (e.type === 'suggested' ? [{ opId: e.op.opId, id: e.suggestionId }] : []));
    expect(ids.map((x) => x.opId)).toEqual([person.opId, nameOf.opId]);
    for (const { id } of ids) {
      o.client.submit({ type: 'suggestion.decide', id, status: 'approved' });
      net.flush();
    }
    expect(c.client.state.names.n9?.personId).toBe('p9');
    expectConverged(net);
  });

  it('answers a resent suggested op with the same suggestion', async () => {
    const net = await network([CONTRIB, OWNER]);
    net.flush();
    const [c] = net.peers as [Net['peers'][0]];
    const op = c.client.submit(putPerson('p9', { createdBy: CONTRIB }));
    c.transport.deliverToServer();
    c.transport.disconnect();
    net.flush();
    expect(Object.keys(net.server.state(TREE).suggestions)).toHaveLength(1);
    expect(c.events.filter((e) => e.type === 'suggested')).toHaveLength(1);
    expect(net.server.outcome(TREE, op.opId)?.kind).toBe('suggested');
    expectConverged(net);
  });
});

describe('undo', () => {
  it("lets an owner undo another member's confirmed edit (server-side) and everyone converges", async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    const before = structuredClone(a.client.state);
    const op = b.client.submit(patchPerson('p1', { sex: 'female' }));
    net.flush();
    const inv = a.client.undo(op.opId);
    expect(inv).not.toBeNull();
    net.flush();
    expect(jsonEqual(a.client.state, before)).toBe(true);
    expect(net.server.outcome(TREE, (inv as { opId: string }).opId)).toMatchObject({ kind: 'applied' });
    expectConverged(net);
  });

  it("refuses an editor's undo of someone else's op: only the author or an admin may undo", async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    const op = a.client.submit(patchPerson('p1', { sex: 'female' }));
    net.flush();
    const inv = b.client.undo(op.opId);
    expect(inv).not.toBeNull(); // shown optimistically until the server answers
    expect(b.client.state.persons.p1?.sex).toBe('male');
    net.flush();
    expect(b.events).toContainEqual(expect.objectContaining({ type: 'rejected', code: 'forbidden', undoOf: op.opId }));
    expect(b.client.state.persons.p1?.sex).toBe('female');
    expectConverged(net);
  });

  it('can undo an op that came back as a snapshot, using the inverse computed at submit', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a] = net.peers as [Net['peers'][0]];
    const before = structuredClone(a.client.state);
    const op = a.client.submit(patchPerson('p1', { privacy: { names: 'admins' } }));
    net.flush();
    expect(net.server.stats.snapshots.visibility).toBeGreaterThan(0);
    expect(a.client.undo(op.opId)).not.toBeNull();
    net.flush();
    expect(jsonEqual(a.client.state, before)).toBe(true);
    expectConverged(net);
  });
});

describe('privacy projection', () => {
  it('converges for viewers whose projection hides tombstones and places', async () => {
    const net = await network([OWNER, CONTRIB]);
    net.flush();
    const [o] = net.peers as [Net['peers'][0]];
    const bodies: OpBody[] = [
      { type: 'entity.delete', entity: 'name', id: 'n1' },
      { type: 'entity.put', entity: 'place', value: { id: 'pl1', name: 'Pune' } },
      { type: 'entity.put', entity: 'event', value: { id: 'e1', personId: 'p1', type: 'residence', placeId: 'pl1' } },
      { type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'p1', key: 'contact.email', value: 'r@example.com', sensitivity: 'normal' } },
    ];
    for (const b of bodies) o.client.submit(b);
    net.flush();
    // Core's projectOp is closed for these (tombstone + forget, a place announced with its
    // event), so no snapshot is needed any more.
    expect(net.server.stats.snapshots.fallback).toBe(0);
    expectConverged(net);
  });
});

describe('message size', () => {
  it('an op of the largest size the client accepts reaches every peer', async () => {
    const net = await network([OWNER, EDITOR]);
    net.flush();
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    const envelope = { opId: '00000000-0000-4000-8000-000000000000', actor: OWNER, hlc: `${'0'.repeat(11)}:0000:${a.client.nodeId}` };
    const body = batchOfSize(MAX_OP_BYTES, (x) => opBytes({ ...x, ...envelope }));
    const op = a.client.submit(body);
    expect(opBytes(op)).toBe(MAX_OP_BYTES);
    expect(() => net.flush()).not.toThrow();
    expect(b.client.state.notes.last).toBeDefined();
    expectConverged(net);
  });
});

describe('projection day', () => {
  it('a client reconnecting on a later day is not caught up from a projection made for another day', async () => {
    // p5 turns 18 on 2026-12-20: until then an editor may not see their birth event (minor defaults).
    let day: Today = { year: 2026, month: 12, day: 19 };
    const server = new ReferenceServer({ today: () => day, newId: uuidGen(0xfffffff1) });
    const initial = applyOps(
      initialTree(),
      [
        putPerson('p5'),
        { type: 'entity.put', entity: 'event', value: { id: 'e5', personId: 'p5', type: 'birth', date: { parts: { calendar: 'gregorian', year: 2008, month: 12, day: 20 } } } },
      ],
      { actor: OWNER, now: NOW },
    ).state;
    server.createTree(TREE, initial);
    const e = await peer(server, EDITOR, 1);
    const o = await peer(server, OWNER, 2);
    const net: Net = { server, peers: [e, o], flush: () => flushAll([e.transport, o.transport]) };
    net.flush();
    expect(e.client.confirmed.events.e5).toBeUndefined();

    e.transport.setOnline(false);
    day = { year: 2026, month: 12, day: 20 };
    e.transport.setOnline(true);
    net.flush();
    expect(e.client.confirmed.events.e5).toBeDefined();
    expectConverged(net);

    // Also when ops were committed in between.
    e.transport.setOnline(false);
    o.client.submit(patchPerson('p1', { sex: 'other' }));
    net.flush();
    day = { year: 2026, month: 12, day: 21 };
    o.client.submit(putPerson('p6'));
    net.flush();
    e.transport.setOnline(true);
    net.flush();
    expectConverged(net);
  });
});

describe('auto-flushing transports', () => {
  it('converge without manual delivery', async () => {
    const net = await network([OWNER, EDITOR], { loopback: { autoFlush: true } });
    const [a, b] = net.peers as [Net['peers'][0], Net['peers'][0]];
    await new Promise((r) => setTimeout(r, 0));
    a.client.submit(putPerson('p9'));
    b.client.submit(putPerson('p10', { createdBy: EDITOR }));
    await new Promise((r) => setTimeout(r, 0));
    expectConverged(net);
    expect(a.client.state.persons.p10).toBeDefined();
  });
});

/** A transport that delivers synchronously in both directions (e.g. an in-process server). */
class DirectTransport implements Transport {
  status: TransportStatus = 'closed';
  private conn: ServerConnection | null = null;
  private readonly msgCbs = new Set<(m: ServerMessage) => void>();
  private readonly statusCbs = new Set<(s: TransportStatus) => void>();
  constructor(
    private readonly server: ReferenceServer,
    private readonly user: string,
  ) {}
  connect(): void {
    this.conn = this.server.connect(TREE, this.user, (m) => {
      for (const cb of [...this.msgCbs]) cb(structuredClone(m));
    });
    this.status = 'open';
    for (const cb of [...this.statusCbs]) cb('open');
  }
  close(): void {
    this.conn?.close();
    this.conn = null;
    this.status = 'closed';
    for (const cb of [...this.statusCbs]) cb('closed');
  }
  send(msg: ClientMessage): void {
    this.conn?.receive(structuredClone(msg));
  }
  onMessage(cb: (m: ServerMessage) => void): () => void {
    this.msgCbs.add(cb);
    return () => this.msgCbs.delete(cb);
  }
  onStatus(cb: (s: TransportStatus) => void): () => void {
    this.statusCbs.add(cb);
    return () => this.statusCbs.delete(cb);
  }
}

describe('synchronous transports', () => {
  it('an op submitted while the queue is being sent goes out after it', async () => {
    const server = new ReferenceServer({ today: TODAY, newId: uuidGen(0xfffffff2) });
    server.createTree(TREE, initialTree());
    const transport = new DirectTransport(server, OWNER);
    const client = new SyncClient({ treeId: TREE, userId: OWNER, nodeId: 'dev-d', storage: new MemoryStorage(), transport, newOpId: uuidGen(0xd1) });
    const queued = Array.from({ length: MAX_OPS_PER_MESSAGE + 50 }, (_, i) => client.submit(putPerson(`q${i}`)).opId);
    let late: string | null = null;
    client.subscribe((e) => {
      // The first chunk's ops come back while the second chunk is still unsent.
      if (e.type === 'state' && e.cause === 'remote' && late === null) late = client.submit(putName('nq', `q${queued.length - 1}`, 'Late')).opId;
    });
    await client.start();
    expect(late).not.toBeNull();
    expect(server.log(TREE).map((o) => o.opId)).toEqual([...queued, late]);
    expect(client.pending).toEqual([]);
    expect(client.status).toBe('open');
    expect(jsonEqual(client.confirmed, server.projectedState(TREE, OWNER))).toBe(true);
  });

  it('a resync handshake keeps wire order when answers arrive between its chunks', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, projected(initialTree(), OWNER), 1);
    const queued = Array.from({ length: MAX_OPS_PER_MESSAGE + 50 }, (_, i) => client.submit(putPerson(`q${i}`)).opId);
    transport.clearSent();
    let answered = false;
    const send = transport.send.bind(transport);
    transport.send = (msg) => {
      send(msg);
      // The server answers the resync hello as soon as the first chunk is out.
      if (msg.t === 'ops' && msg.ops.length > 1 && !answered) {
        answered = true;
        transport.emit({ t: 'welcome', seq: 2, role: 'owner', userId: OWNER });
        transport.emit({ t: 'ops', ops: [seqOp(putPerson('r1'), '99999999-0000-4000-8000-000000000002', 2)] });
      }
    };
    let late: string | null = null;
    client.subscribe((e) => {
      if (e.type === 'state' && e.cause === 'remote' && late === null) late = client.submit(putPerson('late')).opId;
    });
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('r2'), '99999999-0000-4000-8000-000000000003', 3)] }); // gap: resync
    expect(transport.sent.map((m) => m.t)).toEqual(['hello', 'ops', 'ops', 'ops']);
    expect(transport.sentOf('ops').flatMap((m) => m.ops.map((o) => o.opId))).toEqual([...queued, late]);
  });

  it('asks for a resync even when the gap shows up while the first handshake is still sending', async () => {
    const { client, transport, events } = await scripted({ open: false });
    sendSnapshot(transport, projected(initialTree(), OWNER), 1); // e.g. loaded from storage
    client.submit(putPerson('p9'));
    const send = transport.send.bind(transport);
    let answered = false;
    transport.send = (msg) => {
      send(msg);
      // A synchronous server answers the hello at once, with a catch-up that skips seq 2.
      if (msg.t === 'hello' && !answered) {
        answered = true;
        transport.emit({ t: 'welcome', seq: 3, role: 'owner', userId: OWNER });
        transport.emit({ t: 'ops', ops: [seqOp(putPerson('r3'), '99999999-0000-4000-8000-000000000003', 3)] });
      }
    };
    transport.setStatus('open');
    expect(events).toContainEqual({ type: 'resync', reason: 'gap', lastSeq: 1 });
    expect(transport.sentOf('hello')).toHaveLength(2);
    expect(client.status).toBe('open');
  });

  it('does not report open when the transport closed during the handshake', async () => {
    const { client, transport } = await scripted({ open: false });
    const send = transport.send.bind(transport);
    transport.send = (msg) => {
      send(msg);
      if (msg.t === 'hello') transport.setStatus('closed');
    };
    client.submit(putPerson('p9'));
    transport.setStatus('open');
    expect(client.status).toBe('closed');
  });
});
