/**
 * The TreeDO's SQLite persistence: state, seq, outcomes and undo survive
 * eviction; hibernated sockets keep syncing after the object wakes; catch-up
 * reads commits from SQLite beyond the in-memory history; trees over 1 MB are
 * stored one record per row and sent as chunked snapshots. Fictional data.
 */
import { evictDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import type { OpBody } from '@ft/core';
import { MAX_MESSAGE_BYTES } from '@ft/api-contract';
import { MemoryStorage } from '@ft/sync';
import { jsonEqual } from '@ft/sync/testing';
import { signIn } from './helpers';
import {
  RawSocket,
  WAIT,
  addMember,
  createTree,
  engineOf,
  frameBytes,
  headSeq,
  inside,
  liveClient,
  projectedFor,
  rawOp,
  settled,
  stubOf,
} from './tree-helpers';
import { checkPolicy } from '../src/tree/policy';
import { MAX_RECORD_BYTES, WAKE_HISTORY, encodeRecord, splitText } from '../src/tree/store';
import { PLAN_LIMITS } from '../src/tree/types';

const person = (id: string, by: string): OpBody => ({ type: 'entity.put', entity: 'person', value: { id, sex: 'unknown', living: 'living', createdBy: by, createdAt: Date.now() } });

describe('persistence across eviction', () => {
  it('keeps state, seq, outcomes and undo; hibernated sockets keep syncing', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    const o = await RawSocket.open(id, owner);
    await o.hello();
    const v = await RawSocket.open(id, viewer);
    await v.hello();

    const put = rawOp(person('p-1', owner.user.id), owner.user.id);
    o.send({ t: 'ops', ops: [put] });
    expect(await o.next((m) => m.t === 'ack' || m.t === 'reject')).toEqual({ t: 'ack', opId: put.opId, seq: 2 });
    const before = await engineOf(id, (e) => ({ seq: e.seq, state: e.state }));

    await evictDurableObject(stubOf(id));

    // The same op again over the same (hibernated) socket: the outcome comes from SQLite.
    o.send({ t: 'ops', ops: [put] });
    expect(await o.next((m) => m.t === 'ack' || m.t === 'reject')).toEqual({ t: 'ack', opId: put.opId, seq: 2 });
    const after = await engineOf(id, (e) => ({ seq: e.seq, state: e.state }));
    expect(after.seq).toBe(2);
    expect(jsonEqual(after.state, before.state)).toBe(true);

    // A new op is broadcast to the other hibernated socket.
    const patch = rawOp({ type: 'entity.patch', entity: 'person', id: 'p-1', patch: { sex: 'female' } }, owner.user.id);
    o.send({ t: 'ops', ops: [patch] });
    expect(await o.next((m) => m.t === 'ack')).toEqual({ t: 'ack', opId: patch.opId, seq: 3 });
    const live = await v.next((m) => m.t === 'ops' && m.ops.some((x) => x.seq === 3));
    expect(live).toMatchObject({ t: 'ops', ops: [{ opId: patch.opId, seq: 3 }] });

    // Undo an op from before the eviction, after another one.
    await evictDurableObject(stubOf(id));
    const undoOpId = crypto.randomUUID();
    o.send({ t: 'undo', opId: patch.opId, undoOpId });
    expect(await o.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === undoOpId)).toEqual({ t: 'ack', opId: undoOpId, seq: 4 });
    expect(await engineOf(id, (e) => e.state.persons['p-1']?.sex)).toBe('unknown');
    await v.next((m) => m.t === 'ops' && m.ops.some((x) => x.seq === 4));

    // And the undo itself can be undone after yet another eviction (redo).
    await evictDurableObject(stubOf(id));
    const redo = crypto.randomUUID();
    o.send({ t: 'undo', opId: undoOpId, undoOpId: redo });
    expect(await o.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === redo)).toEqual({ t: 'ack', opId: redo, seq: 5 });
    expect(await engineOf(id, (e) => e.state.persons['p-1']?.sex)).toBe('female');
    expect(await engineOf(id, (e) => e.outcome(put.opId))).toEqual({ kind: 'applied', seq: 2 });
    o.close();
    v.close();
  });

  it('rebuilds exactly the same state from the rows', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const a = await liveClient(id, owner);
    await settled(a);
    for (let i = 0; i < 5; i++) a.client.submit(person(`p-${i}`, owner.user.id));
    a.client.submit({ type: 'settings.patch', patch: { name: 'Fictional renamed family' } });
    a.client.submit({ type: 'entity.delete', entity: 'person', id: 'p-2' });
    await settled(a, 7);
    const before = await engineOf(id, (e) => e.state);
    await evictDurableObject(stubOf(id));
    const after = await engineOf(id, (e) => ({ state: e.state, seq: e.seq }));
    expect(after.seq).toBe(7);
    expect(jsonEqual(after.state, before)).toBe(true);
    a.stop();
  });
});

describe('catch-up from SQLite', () => {
  it('serves a catch-up older than the in-memory history from the commits table', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    const storage = new MemoryStorage();
    const v = await liveClient(id, viewer, { storage });
    await settled(v, 1);
    v.stop();
    await v.client.flush();

    const a = await liveClient(id, owner);
    await settled(a);
    const n = WAKE_HISTORY + 8;
    for (let i = 0; i < n; i++) a.client.submit(person(`p-${i}`, owner.user.id));
    await settled(a, 1 + n);
    a.stop();

    await evictDurableObject(stubOf(id));
    expect(await inside(id, (d) => d.loaderReads)).toBe(0);

    const v2 = await liveClient(id, viewer, { storage });
    await settled(v2, 1 + n);
    const kinds = v2.frames.map((f) => (JSON.parse(f) as { t: string }).t);
    expect(kinds[0]).toBe('welcome');
    expect(kinds).not.toContain('snapshot');
    expect(kinds).toContain('ops');
    expect(await inside(id, (d) => d.loaderReads)).toBeGreaterThan(0);
    expect(await engineOf(id, (e) => e.stats.snapshots['catch-up'])).toBe(0);
    expect(jsonEqual(v2.client.confirmed, await projectedFor(id, viewer.user.id))).toBe(true);
    v2.stop();
  });
});

describe('large trees', () => {
  it('stores a tree over 1 MB (commits split across rows) and sends it as a chunked snapshot', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const a = await liveClient(id, owner);
    await settled(a);
    a.client.submit(person('p-big', owner.user.id));
    const body = 'Fictional story. '.repeat(529); // 8,993 characters
    for (const batch of ['a', 'b']) {
      a.client.submit({
        type: 'batch',
        ops: Array.from({ length: 100 }, (_, i) => ({
          type: 'entity.put' as const,
          entity: 'note' as const,
          value: { id: `note-${batch}-${i}`, personId: 'p-big', body, authorUserId: owner.user.id, createdAt: Date.now() },
        })),
      });
    }
    await vi.waitFor(() => expect(a.client.pending).toEqual([]), { timeout: 20_000, interval: 20 });
    a.stop();
    const head = await headSeq(id);
    expect(head).toBe(3);
    const parts = await inside(id, (d) => d.ctx.storage.sql.exec<{ n: number }>('SELECT count(*) AS n FROM commit_parts').one().n);
    expect(parts).toBeGreaterThan(0);

    await evictDurableObject(stubOf(id));
    const b = await liveClient(id, owner);
    await vi.waitFor(() => expect(b.client.seq).toBe(head), { timeout: 20_000, interval: 20 });
    const chunked = b.frames.filter((f) => f.startsWith('{"t":"snapshot-chunk"'));
    expect(chunked.length).toBeGreaterThanOrEqual(2); // about 1.8 MB of notes
    for (const f of b.frames) expect(frameBytes(f)).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
    expect(Object.keys(b.client.confirmed.notes)).toHaveLength(200);
    expect(jsonEqual(b.client.confirmed, await projectedFor(id, owner.user.id))).toBe(true);

    // Undo of a batch whose commit was split across rows, after eviction.
    await evictDurableObject(stubOf(id));
    const batchOpId = await inside(id, (d) => d.ctx.storage.sql.exec<{ op_id: string }>('SELECT op_id FROM commits WHERE seq = 3').one().op_id);
    const sock = await RawSocket.open(id, owner);
    await sock.hello(head);
    const undoOpId = crypto.randomUUID();
    sock.send({ t: 'undo', opId: batchOpId, undoOpId });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === undoOpId, 20_000)).toMatchObject({ t: 'ack', seq: 4 });
    expect(await engineOf(id, (e) => Object.values(e.state.notes).filter((x) => !x.deletedAt).length)).toBe(100);
    sock.close();
    b.stop();
  }, 60_000);

  it('refuses to store a record over the row limit, with a clear error', () => {
    expect(MAX_RECORD_BYTES).toBeLessThan(2_000_000);
    expect(encodeRecord('note', 'n1', { id: 'n1', body: 'small' })).toBe('{"id":"n1","body":"small"}');
    expect(() => encodeRecord('note', 'n1', { id: 'n1', body: 'x'.repeat(MAX_RECORD_BYTES) })).toThrow(/note n1 .*bytes.*limit/);
    // Multi-byte text is measured in UTF-8 bytes, not characters.
    expect(() => encodeRecord('note', 'n2', { id: 'n2', body: '\u0928'.repeat(Math.ceil(MAX_RECORD_BYTES / 3) + 1) })).toThrow(/limit/);
  });

  it('rejects an op that would store an oversized record (policy), before it reaches storage', () => {
    const big = { id: 'n1', body: 'x'.repeat(MAX_RECORD_BYTES) };
    const verdict = checkPolicy(
      {
        source: 'server',
        entry: {} as never,
        actor: 'u1',
        before: {} as never,
        after: {} as never,
        changes: [{ entity: 'note', id: 'n1', value: big as never, previous: null }],
      },
      PLAN_LIMITS.free,
    );
    expect(verdict).toMatchObject({ code: 'invalid' });
    expect(verdict?.message).toMatch(/note n1 .*bytes.*limit/);
  });

  it('splits long text on code point boundaries', () => {
    const s = 'ab\u{1F600}cd\u{1F600}'.repeat(5);
    for (const size of [1, 2, 3, 4, 7]) {
      const parts = splitText(s, size);
      expect(parts.join('')).toBe(s);
      for (const p of parts) {
        expect(p.length).toBeGreaterThan(0);
        expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(p)).toBe(false);
      }
    }
    expect(splitText('', 10)).toEqual(['']);
  });
});
