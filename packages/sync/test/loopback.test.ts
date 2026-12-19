import { describe, expect, it } from 'vitest';
import { formatHlc, type Op } from '@ft/core';
import { PROTOCOL_VERSION, type ServerMessage } from '@ft/api-contract';
import type { TransportStatus } from '../src/index';
import { LoopbackTransport, ReferenceServer, flushAll } from '../src/testing';
import { EDITOR, NOW, OWNER, TODAY, TREE, initialTree, putPerson, uuidGen } from './helpers';

const ids = uuidGen(0x77);
const hello = { t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: 'c1' } as const;

function op(id: string): Op {
  return { ...putPerson(id), opId: ids(), actor: OWNER, hlc: formatHlc({ time: NOW, counter: 0, node: 'n' }) } as Op;
}

function setup(opts: Partial<ConstructorParameters<typeof LoopbackTransport>[1]> = {}) {
  const server = new ReferenceServer({ today: TODAY, newId: uuidGen(0x88) });
  server.createTree(TREE, initialTree());
  const t = new LoopbackTransport(server, { treeId: TREE, userId: OWNER, ...opts });
  const statuses: TransportStatus[] = [];
  const inbox: ServerMessage[] = [];
  t.onStatus((s) => statuses.push(s));
  t.onMessage((m) => inbox.push(m));
  return { server, t, statuses, inbox };
}

describe('LoopbackTransport', () => {
  it('opens on connect and delivers only when told to, in FIFO order', () => {
    const { server, t, statuses, inbox } = setup();
    t.connect();
    expect(statuses).toEqual(['connecting', 'open']);
    t.send(hello);
    t.send({ t: 'ops', ops: [op('p9')] });
    expect(server.seq(TREE)).toBe(0);
    expect(t.queuedToServer).toBe(2);
    expect(t.deliverToServer(1)).toBe(1);
    expect(t.queuedToClient).toBe(2); // welcome + snapshot
    t.deliverToServer();
    expect(server.seq(TREE)).toBe(1);
    t.deliverToClient();
    expect(inbox.map((m) => m.t)).toEqual(['welcome', 'snapshot', 'ops', 'ack']);
    expect(t.received).toEqual(inbox);
    expect(t.sent.map((m) => m.t)).toEqual(['hello', 'ops']);
    expect(t.idle).toBe(true);
  });

  it('refuses to send while not open', () => {
    const { t } = setup({ online: false });
    t.connect();
    expect(t.status).toBe('connecting');
    expect(() => t.send(hello)).toThrow();
  });

  it('drops messages without closing', () => {
    const { t, inbox } = setup();
    t.connect();
    t.send(hello);
    t.send({ t: 'ping' });
    expect(t.dropToServer()).toBe(1);
    t.deliverToServer();
    t.deliverToClient();
    expect(inbox).toEqual([{ t: 'pong' }]);
    t.send({ t: 'ping' });
    t.send({ t: 'ping' });
    t.deliverToServer();
    expect(t.dropToClient(5)).toBe(2);
    expect(t.status).toBe('open');
  });

  it('loses in-flight messages on disconnect and reconnects at once', () => {
    const { server, t, statuses } = setup();
    t.connect();
    t.send(hello);
    t.disconnect();
    expect(statuses).toEqual(['connecting', 'open', 'closed', 'connecting', 'open']);
    expect(t.queuedToServer).toBe(0);
    expect(t.connects).toBe(2);
    expect(server.connections(TREE)).toBe(1); // only the new connection is live
  });

  it('stays down while offline and comes back when online', () => {
    const { t, statuses } = setup();
    t.connect();
    t.setOnline(false);
    expect(t.status).toBe('connecting');
    expect(t.online).toBe(false);
    t.setOnline(true);
    expect(t.status).toBe('open');
    expect(statuses).toEqual(['connecting', 'open', 'closed', 'connecting', 'open']);
  });

  it('does not reconnect after close() or without autoReconnect', () => {
    const { t, statuses } = setup({ autoReconnect: false });
    t.connect();
    t.disconnect();
    expect(t.status).toBe('closed');
    const b = setup();
    b.t.connect();
    b.t.close();
    b.t.setOnline(false);
    b.t.setOnline(true);
    expect(b.t.status).toBe('closed');
    expect(statuses.at(-1)).toBe('closed');
  });

  it('delivers a server close after the messages before it, then reconnects', () => {
    const server = new ReferenceServer({ today: TODAY });
    server.createTree(TREE, initialTree());
    const t = new LoopbackTransport(server, { treeId: TREE, userId: 'u-stranger' });
    const seen: string[] = [];
    t.onMessage((m) => seen.push(m.t));
    t.onStatus((s) => seen.push(s));
    t.connect();
    t.send(hello);
    t.deliverToServer();
    t.deliverToClient(1);
    expect(seen).toEqual(['connecting', 'open', 'error']);
    t.deliverToClient(1);
    expect(seen).toEqual(['connecting', 'open', 'error', 'closed', 'connecting', 'open']);
  });

  it('delivers by virtual time with latency, keeping FIFO order per direction', () => {
    let lat = 30;
    const { server, t, inbox } = setup({ latency: () => lat });
    t.connect();
    t.send(hello); // due 30
    lat = 5;
    t.send({ t: 'ping' }); // cannot overtake the hello: due 30
    expect(t.advance(29)).toBe(0);
    expect(t.advance(1)).toBe(2);
    expect(server.connections(TREE)).toBe(1);
    expect(inbox).toEqual([]);
    expect(t.advance(5)).toBe(3); // welcome, snapshot, pong
    expect(inbox.map((m) => m.t)).toEqual(['welcome', 'snapshot', 'pong']);
  });

  it('auto-flushes on a microtask', async () => {
    const { t, inbox } = setup({ autoFlush: true });
    t.connect();
    t.send(hello);
    expect(inbox).toEqual([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(inbox.map((m) => m.t)).toEqual(['welcome', 'snapshot']);
  });

  it('can skip the wire encoding', () => {
    const { t, inbox } = setup({ wire: false });
    t.connect();
    t.send(hello);
    t.flush();
    expect(inbox[1]).toMatchObject({ t: 'snapshot' });
  });

  it('throws on an invalid server message (a contract bug)', () => {
    const server = new ReferenceServer({ today: TODAY });
    server.createTree(TREE, initialTree());
    const t = new LoopbackTransport(server, { treeId: TREE, userId: OWNER });
    t.connect();
    t.send(hello);
    t.deliverToServer();
    // Corrupt what the server queued: a welcome with an unknown role.
    const queue = (t as unknown as { toClient: Array<{ raw: string | null }> }).toClient;
    const first = queue[0];
    if (first) first.raw = JSON.stringify({ t: 'welcome', seq: 0, role: 'emperor', userId: OWNER });
    expect(() => t.deliverToClient()).toThrow(/cannot parse/);
  });

  it('flushAll settles several transports that share a server', () => {
    const server = new ReferenceServer({ today: TODAY, newId: uuidGen(0x99) });
    server.createTree(TREE, initialTree());
    const a = new LoopbackTransport(server, { treeId: TREE, userId: OWNER });
    const b = new LoopbackTransport(server, { treeId: TREE, userId: EDITOR });
    const bInbox: ServerMessage[] = [];
    b.onMessage((m) => bInbox.push(m));
    a.connect();
    b.connect();
    a.send(hello);
    b.send({ ...hello, clientId: 'c2' });
    flushAll([a, b]);
    a.send({ t: 'ops', ops: [op('p9')] });
    expect(flushAll([a, b])).toBeGreaterThan(0);
    expect(bInbox.at(-1)).toMatchObject({ t: 'ops' });
    expect(a.idle && b.idle).toBe(true);
  });
});
