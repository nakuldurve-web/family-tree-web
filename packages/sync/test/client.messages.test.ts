import { describe, expect, it } from 'vitest';
import { applyOp, formatHlc, OpError, type Op, type TreeState } from '@ft/core';
import { MAX_MESSAGE_BYTES, MAX_OPS_PER_MESSAGE, PROTOCOL_VERSION, utf8ByteLength } from '@ft/api-contract';
import { MemoryStorage, SyncClient, UNSYNCED_SEQ } from '../src/index';
import {
  CONTRIB,
  NOW,
  OWNER,
  ScriptedTransport,
  TREE,
  batchOfSize,
  initialTree,
  patchPerson,
  projected,
  putName,
  putPerson,
  scripted,
  sendSnapshot,
  seqOp,
  steppingClock,
  uuidGen,
} from './helpers';

const OTHER = '99999999-0000-4000-8000-000000000001';
const OTHER2 = '99999999-0000-4000-8000-000000000002';

function base(): TreeState {
  return projected(initialTree(), OWNER);
}

describe('handshake', () => {
  it('sends hello with lastSeq null before the first sync, then the queue', async () => {
    const { client, transport } = await scripted({ open: false });
    expect(transport.connectCalls).toBe(1);
    expect(client.status).toBe('closed');
    const op = client.submit(putPerson('p9'));
    expect(transport.sent).toEqual([]);
    transport.setStatus('open');
    expect(transport.sent).toEqual([
      { t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: 'dev-1' },
      { t: 'ops', ops: [op] },
    ]);
    expect(client.status).toBe('open');
  });

  it('sends hello with the confirmed seq once synced', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 7);
    transport.setStatus('closed');
    transport.clearSent();
    transport.setStatus('open');
    expect(transport.sentOf('hello')[0]?.lastSeq).toBe(7);
    expect(client.seq).toBe(7);
  });

  it(`splits a long queue into messages of at most ${MAX_OPS_PER_MESSAGE} ops`, async () => {
    const { client, transport } = await scripted({ open: false });
    const n = MAX_OPS_PER_MESSAGE * 2 + 50;
    for (let i = 0; i < n; i++) client.submit(putPerson(`q${i}`));
    transport.setStatus('open');
    const batches = transport.sentOf('ops');
    expect(batches.map((b) => b.ops.length)).toEqual([MAX_OPS_PER_MESSAGE, MAX_OPS_PER_MESSAGE, 50]);
    expect(batches.flatMap((b) => b.ops).map((o) => o.opId)).toEqual(client.pending.map((o) => o.opId));
    expect(transport.sent[0]?.t).toBe('hello');
  });

  it('answers a listener that submits on "open" only after the hello', async () => {
    const { client, transport } = await scripted({ open: false });
    client.subscribe((e) => {
      if (e.type === 'status' && e.status === 'open') client.submit(putPerson('p-open'));
    });
    transport.setStatus('open');
    expect(transport.sent.map((m) => m.t)).toEqual(['hello', 'ops']);
  });

  it('handshakes at once on a transport that is already open', async () => {
    const transport = new ScriptedTransport();
    transport.status = 'open';
    const client = new SyncClient({ treeId: TREE, userId: OWNER, nodeId: 'dev-1', storage: new MemoryStorage(), transport, newOpId: uuidGen(9) });
    await client.start();
    expect(client.status).toBe('open');
    expect(transport.sent).toEqual([{ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: 'dev-1' }]);
  });

  it('keeps wire order when a state listener submits in response', async () => {
    const { client, transport } = await scripted();
    let reacted = false;
    client.subscribe((e) => {
      if (e.type === 'state' && !reacted) {
        reacted = true;
        client.submit(putName('n9', 'p9', 'Nina'));
      }
    });
    const first = client.submit(putPerson('p9'));
    const sentIds = transport.sentOf('ops').flatMap((m) => m.ops.map((o) => o.opId));
    expect(sentIds).toEqual(client.pending.map((o) => o.opId));
    expect(sentIds[0]).toBe(first.opId);
  });

  it('sends a ping only when open', async () => {
    const { client, transport } = await scripted({ open: false });
    client.ping();
    expect(transport.sent).toEqual([]);
    transport.setStatus('open');
    client.ping();
    expect(transport.sent.at(-1)).toEqual({ t: 'ping' });
  });
});

describe('snapshot', () => {
  it('replaces confirmed and seq, and rebases pending ops on top', async () => {
    const { client, transport, events } = await scripted();
    const op = client.submit(putPerson('p9'));
    expect(client.synced).toBe(false);
    sendSnapshot(transport, base(), 3);
    expect(client.synced).toBe(true);
    expect(client.seq).toBe(3);
    expect(client.confirmed).toEqual(base());
    expect(client.pending).toEqual([op]);
    expect(client.state.persons.p9).toBeDefined();
    expect(client.confirmed.persons.p9).toBeUndefined();
    expect(events).toContainEqual({ type: 'state', cause: 'snapshot' });
  });

  it('skips pending ops that no longer apply but keeps them queued', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const op = client.submit(patchPerson('p1', { sex: 'other' }));
    const without = structuredClone(base());
    delete without.persons.p1;
    for (const n of Object.keys(without.names)) if (without.names[n]?.personId === 'p1') delete without.names[n];
    sendSnapshot(transport, without, 2);
    expect(client.pending).toEqual([op]);
    expect(client.skipped).toEqual([op.opId]);
    expect(client.state).toEqual(without);
  });
});

describe('ops', () => {
  it('applies contiguous ops, ignores old ones and removes settled pending ops', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 5);
    const mine = client.submit(putPerson('p9'));
    events.length = 0;
    transport.emit({
      t: 'ops',
      ops: [
        seqOp(putPerson('old'), OTHER2, 5),
        seqOp(putPerson('p8'), OTHER, 6),
        { ...mine, seq: 7 },
      ],
    });
    expect(client.seq).toBe(7);
    expect(client.confirmed.persons.old).toBeUndefined();
    expect(client.confirmed.persons.p8).toBeDefined();
    expect(client.confirmed.persons.p9).toBeDefined();
    expect(client.pending).toEqual([]);
    expect(client.state).toBe(client.confirmed);
    expect(events).toEqual([{ type: 'state', cause: 'remote' }]);
  });

  it('applies confirmed ops with the author and the time of their HLC', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const at = 1_750_000_000_000;
    transport.emit({ t: 'ops', ops: [seqOp({ type: 'entity.delete', entity: 'name', id: 'n1' }, OTHER, 2, OWNER, at)] });
    expect(client.confirmed.names.n1?.deletedAt).toBe(at);
  });

  it('advances its clock past remote ops, so later local ops sort after everything it has seen', async () => {
    const { client, transport } = await scripted(); // wall clock around NOW
    sendSnapshot(transport, base(), 1);
    const ahead = NOW + 3_600_000; // another device's clock runs an hour ahead
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('p8'), OTHER, 2, OWNER, ahead)] });
    const mine = client.submit(putPerson('p9'));
    expect(mine.hlc > formatHlc({ time: ahead, counter: 0, node: 'srv' })).toBe(true);
  });

  it('requests a resync from the current seq on a gap and drops the batch', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 5);
    const mine = client.submit(putPerson('p9'));
    transport.clearSent();
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('p7'), OTHER, 7)] });
    expect(client.seq).toBe(5);
    expect(client.confirmed.persons.p7).toBeUndefined();
    expect(transport.sent).toEqual([
      { t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: 5, clientId: 'dev-1' },
      { t: 'ops', ops: [mine] },
    ]);
    expect(events).toContainEqual({ type: 'resync', reason: 'gap', lastSeq: 5 });

    // Messages already in flight before the server saw the hello do not trigger another request.
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('p8'), OTHER2, 8)] });
    expect(transport.sentOf('hello')).toHaveLength(1);

    // The server's welcome answers the hello; the catch-up follows.
    transport.emit({ t: 'welcome', seq: 8, role: 'owner', userId: OWNER });
    transport.emit({
      t: 'ops',
      ops: [seqOp(putPerson('p6'), '99999999-0000-4000-8000-000000000006', 6), seqOp(putPerson('p7'), OTHER, 7), seqOp(putPerson('p8'), OTHER2, 8)],
    });
    expect(client.seq).toBe(8);

    // A new gap after the welcome is a new problem and gets a new request.
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('p10'), '99999999-0000-4000-8000-000000000010', 10)] });
    expect(transport.sentOf('hello')).toHaveLength(2);
  });

  it('asks for a snapshot when ops arrive before any base state', async () => {
    const { client, transport, events } = await scripted();
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('p7'), OTHER, 1)] });
    expect(client.synced).toBe(false);
    expect(transport.sentOf('hello').at(-1)?.lastSeq).toBeNull();
    expect(events).toContainEqual({ type: 'resync', reason: 'no-base', lastSeq: null });
  });

  it('asks for a fresh snapshot when a confirmed op does not apply, until one arrives', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 2);
    transport.clearSent();
    transport.emit({ t: 'ops', ops: [seqOp(patchPerson('missing', { sex: 'male' }), OTHER, 3)] });
    expect(client.seq).toBe(2);
    expect(events.some((e) => e.type === 'error' && e.code === 'apply' && !e.fatal)).toBe(true);
    expect(events).toContainEqual({ type: 'resync', reason: 'diverged', lastSeq: null });
    expect(transport.sentOf('hello')[0]?.lastSeq).toBeNull();
    // Reconnecting before the snapshot arrives still asks for one.
    transport.setStatus('closed');
    transport.clearSent();
    transport.setStatus('open');
    expect(transport.sentOf('hello')[0]?.lastSeq).toBeNull();
    sendSnapshot(transport, base(), 3);
    transport.setStatus('closed');
    transport.clearSent();
    transport.setStatus('open');
    expect(transport.sentOf('hello')[0]?.lastSeq).toBe(3);
  });

  it('does not request a resync while not open (the next hello covers it)', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 1);
    transport.setStatus('connecting');
    transport.clearSent();
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('p7'), OTHER, 3)] });
    expect(transport.sent).toEqual([]);
    expect(events.some((e) => e.type === 'resync')).toBe(false);
    expect(client.seq).toBe(1);
    transport.setStatus('open');
    expect(transport.sentOf('hello')[0]?.lastSeq).toBe(1);
  });
});

describe('ack / reject / suggested', () => {
  it('remembers an ack ahead of confirmed and settles the op when a snapshot covers it', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 1);
    const op = client.submit(patchPerson('p1', { privacy: { names: 'admins' } }));
    transport.emit({ t: 'ack', opId: op.opId, seq: 2 });
    expect(client.pending).toEqual([op]);
    const after = applyOp(base(), patchPerson('p1', { privacy: { names: 'admins' } }), { actor: OWNER, now: 0 }).state;
    sendSnapshot(transport, after, 2);
    expect(client.pending).toEqual([]);
    expect(client.state).toEqual(after);
    expect(events.filter((e) => e.type === 'rejected' || e.type === 'suggested')).toEqual([]);
  });

  it('settles at once when the ack seq is already confirmed', async () => {
    const { client, transport, events } = await scripted();
    const op = client.submit(putPerson('p9'));
    const covered = applyOp(base(), putPerson('p9'), { actor: OWNER, now: 0 }).state;
    sendSnapshot(transport, covered, 4);
    // Before the ack the op is applied twice in the view and fails the second time.
    expect(client.skipped).toEqual([op.opId]);
    events.length = 0;
    transport.emit({ t: 'ack', opId: op.opId, seq: 4 });
    expect(client.pending).toEqual([]);
    expect(client.skipped).toEqual([]);
    expect(events).toEqual([{ type: 'state', cause: 'ack' }]);
  });

  it('settles a pending op whose opId arrives with a seq the confirmed state already covers', async () => {
    const { client, transport, events } = await scripted();
    const op = client.submit(putPerson('p9'));
    // A snapshot at seq 3 that already contains the op (applied at seq 2)...
    sendSnapshot(transport, applyOp(base(), putPerson('p9'), { actor: OWNER, now: 0 }).state, 3);
    expect(client.pending).toEqual([op]);
    events.length = 0;
    // ...then the op itself: nothing to apply, but it is no longer pending.
    transport.emit({ t: 'ops', ops: [{ ...op, seq: 2 }] });
    expect(client.seq).toBe(3);
    expect(client.pending).toEqual([]);
    expect(client.skipped).toEqual([]);
    expect(client.state).toBe(client.confirmed);
    expect(events).toEqual([{ type: 'state', cause: 'ack' }]);
    // Old ops that settle nothing change nothing.
    events.length = 0;
    transport.emit({ t: 'ops', ops: [seqOp(putPerson('p8'), OTHER, 1)] });
    expect(events).toEqual([]);
  });

  it('ignores acks for unknown ops', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 1);
    events.length = 0;
    transport.emit({ t: 'ack', opId: OTHER, seq: 1 });
    expect(events).toEqual([]);
    expect(client.pending).toEqual([]);
  });

  it('rolls back a rejected op and reports it once', async () => {
    const { client, transport, events } = await scripted();
    sendSnapshot(transport, base(), 1);
    const op = client.submit(patchPerson('p1', { sex: 'other' }));
    expect(client.state.persons.p1?.sex).toBe('other');
    transport.emit({ t: 'reject', opId: op.opId, code: 'forbidden', message: 'nope' });
    expect(client.pending).toEqual([]);
    expect(client.state.persons.p1?.sex).toBe('male');
    expect(events).toContainEqual({ type: 'rejected', op, code: 'forbidden', message: 'nope' });
    transport.emit({ t: 'reject', opId: op.opId, code: 'forbidden', message: 'nope' });
    expect(events.filter((e) => e.type === 'rejected')).toHaveLength(1);
    // A rejected op has nothing to undo.
    expect(client.undo(op.opId)).toBeNull();
  });

  it('keeps later pending ops when an earlier one is rejected (they are re-evaluated)', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const a = client.submit(putPerson('p9'));
    const b = client.submit(putName('n9', 'p9', 'Nina'));
    transport.emit({ t: 'reject', opId: a.opId, code: 'forbidden', message: 'no' });
    expect(client.pending).toEqual([b]);
    expect(client.skipped).toEqual([b.opId]);
    expect(client.state.names.n9).toBeUndefined();
  });

  it('drops a suggested op and reports the suggestion id', async () => {
    const { client, transport, events } = await scripted({ user: CONTRIB });
    sendSnapshot(transport, projected(initialTree(), CONTRIB), 1);
    const op = client.submit(putPerson('p9'));
    transport.emit({ t: 'suggested', opId: op.opId, suggestionId: 's-1' });
    expect(client.pending).toEqual([]);
    expect(events).toContainEqual({ type: 'suggested', op, suggestionId: 's-1' });
    expect(events).toContainEqual({ type: 'state', cause: 'suggested' });
  });
});

describe('welcome and errors', () => {
  it('records the role from welcome', async () => {
    const { client, transport, events } = await scripted();
    expect(client.role).toBeNull();
    transport.emit({ t: 'welcome', seq: 3, role: 'editor', userId: OWNER, personId: 'p1' });
    expect(client.role).toBe('editor');
    expect(events).toContainEqual({ type: 'welcome', seq: 3, role: 'editor', userId: OWNER, personId: 'p1' });
  });

  it('stops, keeping the queue, when the connection is signed in as another user', async () => {
    const { client, transport, events, storage } = await scripted();
    sendSnapshot(transport, base(), 1);
    const op = client.submit(putPerson('p9'));
    transport.emit({ t: 'welcome', seq: 1, role: 'viewer', userId: CONTRIB });
    expect(events).toContainEqual({ type: 'error', code: 'unauthorized', message: expect.stringContaining(CONTRIB), fatal: true });
    expect(events.some((e) => e.type === 'welcome')).toBe(false);
    expect(client.status).toBe('closed');
    expect(client.role).toBeNull();
    // What that connection says next (another user's projection, rejections of our ops) is ignored.
    sendSnapshot(transport, projected(initialTree(), CONTRIB), 2);
    transport.emit({ t: 'reject', opId: op.opId, code: 'forbidden', message: 'actor does not match the connected user' });
    expect(client.seq).toBe(1);
    expect(client.confirmed).toEqual(base());
    expect(client.pending).toEqual([op]);
    expect(events.some((e) => e.type === 'rejected')).toBe(false);
    await client.flush();
    expect(storage.peek(TREE)?.pending).toEqual([op]);
  });

  it('stops on fatal errors and keeps going on others', async () => {
    const { client, transport, events } = await scripted();
    transport.emit({ t: 'error', code: 'rate-limited', message: 'slow down' });
    expect(client.status).toBe('open');
    expect(events).toContainEqual({ type: 'error', code: 'rate-limited', message: 'slow down', fatal: false });
    transport.emit({ t: 'error', code: 'forbidden', message: 'not a member' });
    expect(events).toContainEqual({ type: 'error', code: 'forbidden', message: 'not a member', fatal: true });
    expect(client.status).toBe('closed');
    expect(transport.closeCalls).toBe(1);
    // Detached: later messages are ignored.
    sendSnapshot(transport, base(), 9);
    expect(client.synced).toBe(false);
    // start() resumes.
    await client.start();
    expect(transport.connectCalls).toBe(2);
  });

  it('ignores pong', async () => {
    const { transport, events } = await scripted();
    events.length = 0;
    transport.emit({ t: 'pong' });
    expect(events).toEqual([]);
  });
});

describe('submit', () => {
  it('authors ops with a UUID, the user as actor and increasing HLCs', async () => {
    const { client } = await scripted();
    const a = client.submit(putPerson('p8'));
    const b = client.submit(putPerson('p9'));
    expect(a.actor).toBe(OWNER);
    expect(a.opId).not.toBe(b.opId);
    expect(a.hlc < b.hlc).toBe(true);
    expect(a.hlc.endsWith(':dev-1')).toBe(true);
  });

  it('throws OpError synchronously and queues nothing when the op does not apply locally', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    transport.clearSent();
    expect(() => client.submit(patchPerson('nobody', { sex: 'male' }))).toThrow(OpError);
    try {
      client.submit(putPerson('p1'));
    } catch (e) {
      expect(e).toBeInstanceOf(OpError);
      expect((e as OpError).code).toBe('already-exists');
    }
    expect(client.pending).toEqual([]);
    expect(transport.sent).toEqual([]);
  });

  it('rejects bodies the wire would refuse with OpError("invalid")', async () => {
    const { client } = await scripted();
    const bad = [
      { type: 'entity.put', entity: 'person', value: { id: '__proto__', sex: 'male', living: 'living', createdBy: OWNER, createdAt: 0 } },
      { type: 'entity.put', entity: 'person', value: { ...putPersonValue('p9'), extra: true } },
      { type: 'nope' },
      null,
    ];
    for (const body of bad) {
      expect(() => client.submit(body as never)).toThrow(OpError);
    }
    expect(client.pending).toEqual([]);
    const circular: Record<string, unknown> = { type: 'batch' };
    circular.ops = [circular];
    expect(() => client.submit(circular as never)).toThrow(/JSON/);
  });

  it('moves undefined patch values to unset, as core would treat them', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, applyOp(base(), patchPerson('p1', { placeholder: true }), { actor: OWNER, now: 0 }).state, 1);
    const op = client.submit({ type: 'batch', ops: [patchPerson('p1', { placeholder: undefined, sex: 'other' })] });
    expect(op).toMatchObject({ type: 'batch', ops: [{ type: 'entity.patch', patch: { sex: 'other' }, unset: ['placeholder'] }] });
    expect(client.state.persons.p1?.placeholder).toBeUndefined();
  });

  it('copies the body so later caller mutations do not leak into the queue', async () => {
    const { client } = await scripted();
    const body = putPerson('p9');
    const op = client.submit(body);
    (body as { value: { sex: string } }).value.sex = 'female';
    expect((op as unknown as { value: { sex: string } }).value.sex).toBe('unknown');
    expect(client.state.persons.p9?.sex).toBe('unknown');
  });

  it('refuses an op too large for one message', async () => {
    const { client } = await scripted();
    const huge = 'x'.repeat(10_000);
    const ops = Array.from({ length: 120 }, (_, i) => ({ type: 'entity.put', entity: 'note', value: { id: `big${i}`, body: huge, authorUserId: OWNER, createdAt: 0 } }));
    expect(() => client.submit({ type: 'batch', ops } as never)).toThrow(/bytes/);
  });

  it('refuses an op that fits in a message but not once the server adds its seq', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1); // the notes' person exists, so only the size can fail
    const envelope = { opId: '00000000-0000-4000-8000-000000000000', actor: OWNER, hlc: `${'0'.repeat(11)}:0000:dev-1` };
    // Fills a client `ops` message to the byte: the server could not send it back with "seq" added.
    const body = batchOfSize(MAX_MESSAGE_BYTES - utf8ByteLength('{"t":"ops","ops":[]}'), (b) => utf8ByteLength(JSON.stringify({ ...b, ...envelope })));
    expect(() => client.submit(body)).toThrow(/bytes/);
    expect(client.pending).toEqual([]);
  });

  it('validates its options', () => {
    const common = { treeId: TREE, storage: new MemoryStorage(), transport: new ScriptedTransport() };
    expect(() => new SyncClient({ ...common, userId: OWNER, nodeId: 'has space' })).toThrow(RangeError);
    expect(() => new SyncClient({ ...common, userId: '', nodeId: 'd' })).toThrow(RangeError);
    expect(() => new SyncClient({ ...common, treeId: '', userId: OWNER, nodeId: 'd' })).toThrow(RangeError);
    expect(() => new SyncClient({ ...common, userId: OWNER, nodeId: 'd', historyLimit: -1 })).toThrow(RangeError);
    const c = new SyncClient({ ...common, userId: OWNER, nodeId: 'd', newOpId: () => 'not-a-uuid' });
    expect(() => c.submit(putPerson('p9'))).toThrow(RangeError);
  });
});

function putPersonValue(id: string): Record<string, unknown> {
  return { id, sex: 'male', living: 'living', createdBy: OWNER, createdAt: 0 };
}

describe('undo', () => {
  it('undoes a pending op by submitting its inverse', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const before = client.state;
    const op = client.submit(patchPerson('p1', { sex: 'other' }));
    const inv = client.undo(op.opId);
    expect(inv).not.toBeNull();
    expect(inv).toMatchObject({ type: 'entity.patch', entity: 'person', id: 'p1', patch: { sex: 'male' } });
    expect(client.state).toEqual(before);
    expect(client.pending).toHaveLength(2);
  });

  it('undoes a confirmed op with the inverse computed when it was applied', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const before = client.state;
    transport.emit({ t: 'ops', ops: [seqOp({ type: 'entity.delete', entity: 'name', id: 'n1' }, OTHER, 2)] });
    const inv = client.undo(OTHER);
    expect(inv).toMatchObject({ type: 'entity.restore', entity: 'name', id: 'n1' });
    expect(client.state).toEqual(before);
  });

  it('undoes a patch that added an optional key by unsetting it again', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const before = client.state;
    const added = client.submit(patchPerson('p1', { placeholder: true }));
    expect(client.undo(added.opId)).toMatchObject({ type: 'entity.patch', entity: 'person', id: 'p1', patch: {}, unset: ['placeholder'] });
    const founders = client.submit({ type: 'settings.patch', patch: { founderIds: ['p1'] } });
    expect(client.undo(founders.opId)).toMatchObject({ type: 'settings.patch', patch: {}, unset: ['founderIds'] });
    expect(client.state).toEqual(before);
  });

  it('wraps multi-body inverses in a batch', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const before = client.state;
    const op = client.submit({ type: 'batch', ops: [patchPerson('p1', { sex: 'other' }), patchPerson('p2', { living: 'deceased' })] });
    const inv = client.undo(op.opId) as Op & { ops?: unknown[] };
    expect(inv.type).toBe('batch');
    expect(inv.ops).toHaveLength(2);
    expect(client.state).toEqual(before);
  });

  it('returns null for unknown ops, no-ops and pending ops that do not apply', async () => {
    const { client, transport } = await scripted();
    expect(client.undo(OTHER)).toBeNull();
    const empty = client.submit({ type: 'batch', ops: [] });
    expect(client.undo(empty.opId)).toBeNull();
    const op = client.submit(putPerson('p1'));
    sendSnapshot(transport, base(), 1); // p1 now exists: the pending put no longer applies
    expect(client.skipped).toContain(op.opId);
    expect(client.undo(op.opId)).toBeNull();
  });

  it('throws OpError when the inverse no longer applies', async () => {
    const { client, transport } = await scripted();
    sendSnapshot(transport, base(), 1);
    const op = client.submit(putPerson('p9'));
    transport.emit({ t: 'ops', ops: [{ ...op, seq: 2 }] });
    transport.emit({ t: 'ops', ops: [seqOp({ type: 'entity.delete', entity: 'person', id: 'p9' }, OTHER, 3)] });
    expect(() => client.undo(op.opId)).toThrow(OpError);
  });

  it('forgets inverses beyond historyLimit', async () => {
    const transport = new ScriptedTransport();
    const client = new SyncClient({
      treeId: TREE,
      userId: OWNER,
      nodeId: 'dev-1',
      storage: new MemoryStorage(),
      transport,
      now: steppingClock(),
      newOpId: uuidGen(3),
      historyLimit: 2,
    });
    await client.start();
    transport.setStatus('open');
    sendSnapshot(transport, base(), 0);
    const ops = [putPerson('a1'), putPerson('a2'), putPerson('a3')].map((b) => client.submit(b));
    transport.emit({ t: 'ops', ops: ops.map((o, i) => ({ ...o, seq: i + 1 })) });
    expect(client.undo(ops[0]!.opId)).toBeNull();
    expect(client.undo(ops[2]!.opId)).not.toBeNull();
  });
});

describe('listeners', () => {
  it('unsubscribes', async () => {
    const { client } = await scripted();
    const seen: string[] = [];
    const off = client.subscribe((e) => seen.push(e.type));
    client.submit(putPerson('p9'));
    off();
    client.submit(putPerson('p8'));
    expect(seen).toEqual(['state']);
  });

  it('reports status changes once each', async () => {
    const { transport, events } = await scripted({ open: false });
    transport.setStatus('connecting');
    transport.setStatus('open');
    transport.setStatus('open');
    transport.setStatus('closed');
    expect(events.filter((e) => e.type === 'status').map((e) => (e as { status: string }).status)).toEqual(['connecting', 'open', 'closed']);
  });
});

describe('persisted seq sentinel', () => {
  it('uses UNSYNCED_SEQ before the first snapshot', async () => {
    const { client, storage } = await scripted({ open: false });
    client.submit(putPerson('p9'));
    await client.flush();
    expect(storage.peek(TREE)?.seq).toBe(UNSYNCED_SEQ);
  });
});
