/**
 * A tree of 5,000 fictional people (with a name, a birth event and a parent
 * link each, about 20,000 records): stored one record per row with every row
 * well under the SQLite limit, rebuilt after eviction within a time budget,
 * sent to a new client as a chunked snapshot whose frames all fit the message
 * limit, kept live with ops, and caught up from the commits table after the
 * object was evicted. The numbers asserted are budgets, not benchmarks.
 */
import { evictDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import type { OpBody } from '@ft/core';
import { MAX_MESSAGE_BYTES } from '@ft/api-contract';
import { MemoryStorage } from '@ft/sync';
import { jsonEqual } from '@ft/tree-engine';
import { signIn } from './helpers';
import { RawSocket, addMember, createTree, engineOf, frameBytes, headSeq, inside, liveClient, projectedFor, rawOp, serverOp, stubOf } from './tree-helpers';
import { COMMIT_PART_CHARS, MAX_RECORD_BYTES, WAKE_HISTORY } from '../src/tree/store';

const PEOPLE = 5000;
const PER_BATCH = 250;

function batchOf(from: number, to: number, by: string): OpBody {
  const ops: OpBody[] = [];
  for (let i = from; i < to; i++) {
    const p = `p-${i}`;
    ops.push({ type: 'entity.put', entity: 'person', value: { id: p, sex: i % 2 ? 'male' : 'female', living: i < 4000 ? 'deceased' : 'living', createdBy: by, createdAt: 1_700_000_000_000 } });
    ops.push({ type: 'entity.put', entity: 'name', value: { id: `n-${i}`, personId: p, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: `Fictional${i}` }, { type: 'surname', value: `Family${i % 97}` }], primary: true } });
    ops.push({ type: 'entity.put', entity: 'event', value: { id: `e-${i}`, personId: p, type: 'birth', date: { parts: { calendar: 'gregorian', year: 1850 + Math.floor(i / 30), month: 1 + (i % 12), day: 1 + (i % 28) } } } });
    if (i > 0) ops.push({ type: 'entity.put', entity: 'parentLink', value: { id: `l-${i}`, childId: p, parentId: `p-${Math.floor((i - 1) / 2)}`, kind: 'birth' } });
  }
  return { type: 'batch', ops };
}

describe('a tree of 5,000 people', () => {
  it('stores, reloads, snapshots, syncs and catches up within budget', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    for (let from = 0; from < PEOPLE; from += PER_BATCH) {
      expect(await serverOp(id, owner.user.id, batchOf(from, from + PER_BATCH, owner.user.id))).toMatchObject({ kind: 'applied' });
    }

    // Storage: one row per record, every row far below the 2 MB row limit.
    const rows = await inside(id, (d) => {
      const sql = d.ctx.storage.sql;
      const one = (q: string) => sql.exec<{ n: number }>(q).one().n;
      return {
        records: one('SELECT count(*) AS n FROM records'),
        maxRecord: one('SELECT max(length(json)) AS n FROM records'),
        maxCommit: one('SELECT max(length(json)) AS n FROM commits'),
        maxPart: one('SELECT coalesce(max(length(json)), 0) AS n FROM commit_parts'),
        bytes: sql.databaseSize,
      };
    });
    expect(rows.records).toBeGreaterThanOrEqual(4 * PEOPLE - 1);
    expect(rows.maxRecord).toBeLessThan(MAX_RECORD_BYTES / 100);
    expect(Math.max(rows.maxCommit, rows.maxPart)).toBeLessThanOrEqual(COMMIT_PART_CHARS);
    expect(rows.bytes).toBeLessThan(100 * 1024 * 1024);

    // Rebuild after eviction (the object's constructor loads every record).
    await evictDurableObject(stubOf(id));
    const t0 = performance.now();
    expect(await headSeq(id)).toBe(1 + PEOPLE / PER_BATCH);
    const loadMs = performance.now() - t0;
    expect(loadMs).toBeLessThan(10_000);
    expect(await engineOf(id, (e) => Object.keys(e.state.persons).length)).toBe(PEOPLE);

    // A new client gets the whole projection, in frames that all fit one message.
    const storage = new MemoryStorage();
    const v = await liveClient(id, viewer, { storage });
    await vi.waitFor(() => expect(v.client.synced).toBe(true), { timeout: 30_000, interval: 20 });
    for (const f of v.frames) expect(frameBytes(f)).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
    expect(Object.keys(v.client.confirmed.persons)).toHaveLength(PEOPLE);
    expect(jsonEqual(v.client.confirmed, await projectedFor(id, viewer.user.id))).toBe(true);

    // Live edits stay quick with the projection checked for every connected viewer.
    const o = await RawSocket.open(id, owner);
    await o.hello();
    const t1 = performance.now();
    const op = rawOp({ type: 'entity.patch', entity: 'person', id: 'p-4999', patch: { sex: 'unknown' } }, owner.user.id);
    o.send({ t: 'ops', ops: [op] });
    expect(await o.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId, 20_000)).toMatchObject({ t: 'ack' });
    expect(performance.now() - t1).toBeLessThan(5_000);
    await vi.waitFor(() => expect(v.client.confirmed.persons['p-4999']?.sex).toBe('unknown'), { timeout: 10_000, interval: 20 });

    // Offline for more ops than the in-memory history, then the object is evicted: catch-up from SQLite.
    v.stop();
    await v.client.flush();
    for (let i = 0; i < WAKE_HISTORY + 5; i++) {
      const next = rawOp({ type: 'entity.patch', entity: 'person', id: `p-${4000 + i}`, patch: { sex: 'unknown' } }, owner.user.id);
      o.send({ t: 'ops', ops: [next] });
      await o.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === next.opId, 20_000);
    }
    o.close();
    await evictDurableObject(stubOf(id));
    const v2 = await liveClient(id, viewer, { storage });
    const head = await headSeq(id);
    await vi.waitFor(() => expect(v2.client.seq).toBe(head), { timeout: 30_000, interval: 20 });
    expect(v2.frames.some((f) => f.startsWith('{"t":"snapshot'))).toBe(false);
    expect(await inside(id, (d) => d.loaderReads)).toBeGreaterThan(0);
    expect(jsonEqual(v2.client.confirmed, await projectedFor(id, viewer.user.id))).toBe(true);
    v2.stop();
  }, 120_000);
});
