/**
 * Protocol 2 on the client and through the reference server: chunked
 * snapshots, projection-only bodies (entity.forget, Suggestion.hiddenOps),
 * the 'snapshot-too-large' error and server-side undo.
 */
import { describe, expect, it } from 'vitest';
import { OpError, applyOps, type Op, type OpBody, type SeqOp, type TreeState } from '@ft/core';
import { PROTOCOL_VERSION, encodeSnapshot, type ServerMessage } from '@ft/api-contract';
import { MemoryStorage, SyncClient, parsePersistedTree, type PersistedTree } from '../src/index';
import { ReferenceServer, jsonEqual } from '../src/testing';
import {
  CONTRIB,
  EDITOR,
  VIEWER,
  NOW,
  OWNER,
  TODAY,
  TREE,
  ScriptedTransport,
  initialTree,
  makeOp,
  network,
  patchPerson,
  projected,
  putPerson,
  scripted,
  sendSnapshot,
  seqOp,
  steppingClock,
  uuidGen,
  type Net,
} from './helpers';

const OTHER = '99999999-0000-4000-8000-000000000001';
const base = (): TreeState => projected(initialTree(), OWNER);

/** initialTree() plus ~1.2 MB of notes, so an owner's snapshot needs several messages. */
function bigTree(): TreeState {
  const notes: OpBody[] = Array.from({ length: 120 }, (_, i) => ({
    type: 'entity.put',
    entity: 'note',
    value: { id: `big${i}`, personId: 'p1', body: `${i}:`.padEnd(10_000, 'x'), authorUserId: OWNER, createdAt: NOW },
  }));
  return applyOps(initialTree(), notes, { actor: OWNER, now: NOW }).state;
}

function chunksOf(state: TreeState, seq: number): ServerMessage[] {
  const enc = encodeSnapshot(seq, state);
  if (!enc.ok) throw new Error(enc.message);
  return enc.messages.map((m) => m.msg);
}

describe('client: chunked snapshots', () => {
  it('assembles snapshot-chunk messages and applies the snapshot once, atomically, after the last one', async () => {
    const { client, transport, events } = await scripted();
    const op = client.submit(putPerson('p9'));
    const big = projected(bigTree(), OWNER);
    const msgs = chunksOf(big, 4);
    expect(msgs.length).toBeGreaterThan(1);
    expect(msgs.every((m) => m.t === 'snapshot-chunk')).toBe(true);
    events.length = 0;
    for (const m of msgs.slice(0, -1)) transport.emit(m);
    expect(client.synced).toBe(false);
    expect(events).toEqual([]);
    transport.emit(msgs[msgs.length - 1] as ServerMessage);
    expect(client.seq).toBe(4);
    expect(jsonEqual(client.confirmed, big)).toBe(true);
    expect(client.pending).toEqual([op]);
    expect(events).toEqual([{ type: 'state', cause: 'snapshot' }]);
  });

  it('treats a broken chunk sequence as a protocol error: drops it, reports it and reconnects', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 1);
    const msgs = chunksOf(projected(bigTree(), OWNER), 5);
    transport.emit(msgs[0] as ServerMessage);
    // Anything else before the last chunk breaks the rule that chunks come back to back.
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('p8'), OTHER, 2)] });
    expect(client.seq).toBe(1);
    expect(client.confirmed.persons.p8).toBeUndefined();
    expect(events).toContainEqual({ type: 'error', code: 'protocol', message: expect.stringContaining('interrupted'), fatal: false });
    expect(transport.closeCalls).toBe(1);
    expect(transport.connectCalls).toBe(2);
    // The next connection starts clean and asks from the last applied seq.
    transport.clearSent();
    transport.setStatus('open');
    expect(transport.sent[0]).toEqual({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: 1, clientId: 'dev-1' });
    transport.emit(msgs[1] as ServerMessage); // a stale chunk from the old stream: rejected again, not applied
    expect(client.seq).toBe(1);
  });

  it('drops a half-received snapshot when the connection closes', async () => {
    const { client, transport, events } = await scripted();
    const msgs = chunksOf(projected(bigTree(), OWNER), 3);
    transport.emit(msgs[0] as ServerMessage);
    transport.setStatus('closed');
    transport.setStatus('open');
    events.length = 0;
    sendSnapshot(transport, base(), 2);
    expect(client.seq).toBe(2);
    expect(events).toEqual([{ type: 'state', cause: 'snapshot' }]);
  });

  it("stops on 'snapshot-too-large' (reconnecting cannot help)", async () => {
    const { client, transport, events } = await scripted();
    transport.emit({ t: 'error', code: 'snapshot-too-large', message: 'too big' });
    expect(events).toContainEqual({ type: 'error', code: 'snapshot-too-large', message: 'too big', fatal: true });
    expect(client.status).toBe('closed');
  });
});

describe('client: projection-only bodies', () => {
  it('applies entity.forget and the batches projectOp makes', async () => {
    const { client, transport } = await scripted({ user: CONTRIB });
    sendSnapshot(transport, projected(initialTree(), CONTRIB), 1);
    transport.emit({
      t: 'ops',
      ops: [
        seqOp(
          {
            type: 'batch',
            ops: [
              { type: 'entity.delete', entity: 'name', id: 'n1' },
              { type: 'entity.forget', entity: 'name', id: 'n1' },
            ],
          },
          OTHER,
          2,
        ),
      ],
    });
    expect(client.seq).toBe(2);
    expect(client.confirmed.names.n1).toBeUndefined();
  });

  it('holds suggestions with hidden ops and lets a reviewer decide them locally', async () => {
    const { client, transport } = await scripted();
    const s = { id: 's1', authorUserId: CONTRIB, ops: [], hiddenOps: 1, status: 'pending' as const, createdAt: NOW };
    sendSnapshot(transport, { ...base(), suggestions: { s1: s } }, 1);
    const decide = client.submit({ type: 'suggestion.decide', id: 's1', status: 'approved' });
    expect(client.state.suggestions.s1?.status).toBe('approved');
    expect(transport.sentOf('ops').at(-1)?.ops).toEqual([decide]);
  });

  it('refuses to submit projection-only bodies, which the server would refuse', async () => {
    const { client, transport } = await scripted();
    const s = { id: 's1', authorUserId: CONTRIB, ops: [], hiddenOps: 1, status: 'pending' as const, createdAt: NOW };
    sendSnapshot(transport, { ...base(), suggestions: { s1: s } }, 1);
    expect(() => client.submit({ type: 'entity.forget', entity: 'name', id: 'n1' })).toThrow(OpError);
    expect(() => client.submit({ type: 'governance.restore', suggestions: [s] })).toThrow(/hidden|projection|invalid/i);
    expect(client.pending).toEqual([]);
  });
});

describe('client: server-side undo', () => {
  it('sends an undo message (not the inverse) and shows the inverse until the server answers', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const target = client.submit(patchPerson('p1', { sex: 'other' }));
    transport.emit({ t: 'ops', ops: [{ ...target, seq: 2 }] });
    transport.clearSent();
    const u = client.undo(target.opId) as Op;
    expect(u).toMatchObject({ type: 'entity.patch', id: 'p1', patch: { sex: 'male' }, actor: OWNER });
    expect(u.opId).not.toBe(target.opId);
    expect(transport.sent).toEqual([{ t: 'undo', opId: target.opId, undoOpId: u.opId }]);
    expect(client.pending).toEqual([u]);
    expect(client.state.persons.p1?.sex).toBe('male');
    // The server's undo arrives in the ops stream under the undoOpId, then the ack.
    transport.emit({ t: 'ops', ops: [seqOp(patchPerson('p1', { sex: 'male' }), u.opId, 3)] });
    transport.emit({ t: 'ack', opId: u.opId, seq: 3 });
    expect(client.pending).toEqual([]);
    expect(client.confirmed.persons.p1?.sex).toBe('male');
  });

  it('rolls an undo back when the server rejects it, saying which op it undid', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 1);
    const target = client.submit(patchPerson('p1', { sex: 'other' }));
    transport.emit({ t: 'ops', ops: [{ ...target, seq: 2 }] });
    const u = client.undo(target.opId) as Op;
    transport.emit({ t: 'reject', opId: u.opId, code: 'undo-conflict', message: 'later edit' });
    expect(client.pending).toEqual([]);
    expect(client.state.persons.p1?.sex).toBe('other');
    expect(events).toContainEqual({ type: 'rejected', op: u, code: 'undo-conflict', message: 'later edit', undoOf: target.opId });
  });

  it('keeps undos in queue order with ops across reconnects, and in storage', async () => {
    const storage = new MemoryStorage();
    const { client, transport } = await scripted({ storage });
    sendSnapshot(transport, base(), 1);
    transport.setStatus('closed');
    const a = client.submit(patchPerson('p1', { sex: 'other' }));
    const ua = client.undo(a.opId) as Op;
    const b = client.submit(putPerson('p9'));
    transport.clearSent();
    transport.setStatus('open');
    expect(transport.sent).toEqual([
      { t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: 1, clientId: 'dev-1' },
      { t: 'ops', ops: [a] },
      { t: 'undo', opId: a.opId, undoOpId: ua.opId },
      { t: 'ops', ops: [b] },
    ]);
    await client.flush();
    const saved = storage.peek(TREE) as PersistedTree;
    expect(saved.undos).toEqual({ [ua.opId]: a.opId });
    client.stop();
    const transport2 = new ScriptedTransport();
    const again = new SyncClient({ treeId: TREE, userId: OWNER, nodeId: 'dev-1', storage, transport: transport2, now: steppingClock(), newOpId: uuidGen(77) });
    await again.start();
    expect(again.pending).toEqual([a, ua, b]);
    transport2.setStatus('open');
    expect(transport2.sent.map((m) => m.t)).toEqual(['hello', 'ops', 'undo', 'ops']);
  });

  it("can undo a contributor's suggested op (the server withdraws the suggestion)", async () => {
    const { client, transport } = await scripted({ user: CONTRIB });
    sendSnapshot(transport, projected(initialTree(), CONTRIB), 1);
    const o = client.submit(putPerson('p9'));
    const s = { id: 's-1', authorUserId: CONTRIB, ops: [putPerson('p9')], status: 'pending' as const, createdAt: NOW };
    transport.emit({ t: 'ops', ops: [seqOp({ type: 'suggestion.create', suggestion: s }, OTHER, 2, CONTRIB)] });
    transport.emit({ t: 'suggested', opId: o.opId, suggestionId: 's-1' });
    const u = client.undo(o.opId);
    expect(u).toMatchObject({ type: 'suggestion.decide', id: 's-1', status: 'withdrawn' });
    expect(client.state.suggestions['s-1']?.status).toBe('withdrawn');
  });
});

describe('parsePersistedTree (protocol 2)', () => {
  it('drops stored ops the server would refuse, but keeps undo entries whose shown body is projection-only', () => {
    const forget = makeOp({ type: 'entity.forget', entity: 'name', id: 'n1' }, '00000007-0000-4000-8000-000000000001');
    const s = { id: 's1', authorUserId: CONTRIB, ops: [], hiddenOps: 1, status: 'pending' as const, createdAt: NOW };
    const shown = makeOp({ type: 'governance.restore', suggestions: [s] }, '00000007-0000-4000-8000-000000000002');
    const good = makeOp(putPerson('p8'), '00000007-0000-4000-8000-000000000003');
    const r = parsePersistedTree({
      confirmed: base(),
      seq: 1,
      pending: [forget, shown, good],
      hlc: null,
      undos: { [shown.opId]: OTHER, 'not-a-uuid': OTHER },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.pending).toEqual([shown, good]);
    expect(r.value.undos).toEqual({ [shown.opId]: OTHER });
    expect(r.droppedOps).toBe(1);
  });
});

describe('reference server (protocol 2)', () => {
  function session(server: ReferenceServer, user: string) {
    const inbox: ServerMessage[] = [];
    let closed = false;
    const conn = server.connect(TREE, user, (m) => inbox.push(m), () => (closed = true));
    return {
      inbox,
      closed: () => closed,
      conn,
      hello: (lastSeq: number | null = null) => conn.receive({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq, clientId: `c-${user}` }),
      take: () => inbox.splice(0),
    };
  }

  it('sends a big projected tree as snapshot-chunk messages', () => {
    const server = new ReferenceServer({ today: TODAY });
    server.createTree(TREE, bigTree());
    const s = session(server, OWNER);
    s.hello();
    const msgs = s.take();
    expect(msgs[0]).toMatchObject({ t: 'welcome' });
    expect(msgs.slice(1).every((m) => m.t === 'snapshot-chunk')).toBe(true);
    expect(msgs.length).toBeGreaterThan(2);
  });

  it("answers 'snapshot-too-large' past its snapshot limit and closes", () => {
    const server = new ReferenceServer({ today: TODAY, maxSnapshotBytes: 500 });
    server.createTree(TREE, initialTree());
    const s = session(server, OWNER);
    s.hello();
    expect(s.take()[1]).toMatchObject({ t: 'error', code: 'snapshot-too-large' });
    expect(s.closed()).toBe(true);
  });

  it('undoes an op on request and refuses a client-sent entity.forget by opId', () => {
    const server = new ReferenceServer({ today: TODAY, newId: uuidGen(0xdef) });
    server.createTree(TREE, initialTree());
    const s = session(server, OWNER);
    s.hello();
    const target = makeOp(patchPerson('p1', { sex: 'other' }), '0000000a-0000-4000-8000-000000000001');
    s.conn.receive({ t: 'ops', ops: [target] });
    const undoOpId = '0000000a-0000-4000-8000-000000000002';
    s.take();
    s.conn.receive({ t: 'undo', opId: target.opId, undoOpId });
    expect(s.take()).toEqual([
      { t: 'ops', ops: [expect.objectContaining({ opId: undoOpId, seq: 2, type: 'entity.patch' })] },
      { t: 'ack', opId: undoOpId, seq: 2 },
    ]);
    expect(server.outcome(TREE, undoOpId)).toEqual({ kind: 'applied', seq: 2 });
    const forget = makeOp({ type: 'entity.forget', entity: 'name', id: 'n1' }, '0000000a-0000-4000-8000-000000000003');
    s.conn.receiveRaw(JSON.stringify({ t: 'ops', ops: [forget] }));
    expect(s.take()).toEqual([{ t: 'reject', opId: forget.opId, code: 'invalid', message: expect.any(String) }]);
  });
});

describe('integration (protocol 2)', () => {
  function expectConverged(net: Net): void {
    for (const p of net.peers) {
      expect(p.client.pending).toEqual([]);
      expect(p.client.seq).toBe(net.server.seq(TREE));
      expect(jsonEqual(p.client.confirmed, net.server.projectedState(TREE, p.user))).toBe(true);
    }
    expect(net.server.internalErrors).toEqual([]);
  }

  it('syncs a tree whose snapshot needs several messages, over the wire', async () => {
    const net = await network([OWNER, EDITOR], { initial: bigTree() });
    net.flush();
    const [a] = net.peers as [Net['peers'][0]];
    expect(a.transport.received.filter((m) => m.t === 'snapshot-chunk').length).toBeGreaterThan(1);
    a.client.submit(patchPerson('p1', { privacy: { names: 'admins' } })); // a visibility change: chunked snapshots again
    net.flush();
    expectConverged(net);
  });

  it('undoes through the server: everyone converges and the server logged the undo by the requester', async () => {
    const net = await network([OWNER, EDITOR, CONTRIB]);
    net.flush();
    const [o, e, c] = net.peers as [Net['peers'][0], Net['peers'][0], Net['peers'][0]];
    const op = e.client.submit(patchPerson('p1', { sex: 'female' }));
    net.flush();
    const u = o.client.undo(op.opId) as Op;
    net.flush();
    const entry = net.server.log(TREE).at(-1) as SeqOp;
    expect(entry).toMatchObject({ opId: u.opId, actor: OWNER, type: 'entity.patch', patch: { sex: 'male' } });
    expect(o.transport.sent.some((m) => m.t === 'undo')).toBe(true);
    expectConverged(net);
    // A contributor withdraws their own suggestion by undoing the op that became it.
    const sop = c.client.submit(putPerson('p9', { createdBy: CONTRIB }));
    net.flush();
    c.client.undo(sop.opId);
    net.flush();
    expect(Object.values(net.server.state(TREE).suggestions).map((s) => s.status)).toEqual(['withdrawn']);
    expectConverged(net);
  });

  it("lets a non-editor undo their confirmed delete, although their copy forgot the record (core's delete + forget)", async () => {
    const own: OpBody[] = [
      { type: 'claim.request', claim: { id: 'c1', personId: 'p2', userId: VIEWER, status: 'pending', requestedAt: NOW } },
      { type: 'claim.decide', id: 'c1', status: 'approved' },
      { type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'p2', key: 'custom.hobby', value: 'chess', sensitivity: 'normal' } },
    ];
    const net = await network([VIEWER, OWNER], { initial: applyOps(initialTree(), own, { actor: OWNER, now: NOW }).state });
    net.flush();
    const [v] = net.peers as [Net['peers'][0]];
    // A self-edit: applied directly, and confirmed to the viewer as a tombstone followed by a forget.
    const del = v.client.submit({ type: 'entity.delete', entity: 'attribute', id: 'a1' });
    net.flush();
    expect(v.client.pending).toEqual([]);
    expect(v.client.confirmed.attributes.a1).toBeUndefined();
    // The inverse this client knows (restore a1) cannot be shown on its copy; the server still has the tombstone.
    const u = v.client.undo(del.opId) as Op;
    expect(u).not.toBeNull();
    expect(v.transport.sent.at(-1)).toEqual({ t: 'undo', opId: del.opId, undoOpId: u.opId });
    net.flush();
    expect(net.server.outcome(TREE, u.opId)).toMatchObject({ kind: 'applied' });
    expect(v.client.confirmed.attributes.a1).toMatchObject({ value: 'chess' });
    expectConverged(net);
  });
});
