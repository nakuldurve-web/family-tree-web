/**
 * Recovery paths of a TreeDO: hibernated sockets whose attachment is malformed
 * or out of step with the log when the object wakes, and D1 mirror flushes cut
 * off between the D1 write and the outbox delete (as an eviction would), which
 * must converge without duplicates. Fictional data only.
 */
import { env, evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { syncCloseCode, type ServerMessage } from '@ft/api-contract';
import type { ConnectionMeta } from '@ft/tree-engine';
import { signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, addPerson, createTree, engineOf, headSeq, inside, liveClient, membershipRow, projectedFor, rawOp, settled, stubOf } from './tree-helpers';
import { writeMirrorPayload, type MirrorPayload } from '../src/tree/mirror';
import { jsonEqual } from '@ft/tree-engine';

/** Replaces the attachment of `who`'s (only) hibernatable socket on the tree, then evicts the object. */
async function setAttachment(treeId: string, who: SignedIn, f: (meta: ConnectionMeta) => unknown): Promise<void> {
  await inside(treeId, (d) => {
    const [ws] = d.ctx.getWebSockets(`u:${who.user.id}`);
    if (!ws) throw new Error('no socket for that user');
    ws.serializeAttachment(f(ws.deserializeAttachment() as ConnectionMeta));
  });
  await evictDurableObject(stubOf(treeId));
}

async function person(sock: RawSocket, by: SignedIn, id: string) {
  const op = rawOp({ type: 'entity.put', entity: 'person', value: { id, sex: 'unknown', living: 'living', createdBy: by.user.id, createdAt: Date.now() } }, by.user.id);
  sock.send({ t: 'ops', ops: [op] });
  return sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId);
}

describe('hibernated sockets with bad attachments', () => {
  for (const [label, bad] of [
    ['garbage', () => ({ hello: 'world' })],
    ['null', () => null],
    ['a negative sentSeq', (m: ConnectionMeta) => ({ ...m, sentSeq: -3 })],
    ['a fractional sentSeq', (m: ConnectionMeta) => ({ ...m, sentSeq: 1.5 })],
  ] as const) {
    it(`closes a socket whose attachment is ${label} when the object wakes, and nobody else's`, async () => {
      const owner = await signIn();
      const editor = await signIn();
      const id = await createTree(owner);
      await addMember(id, editor, 'editor');
      const broken = await RawSocket.open(id, editor);
      await broken.hello();
      const fine = await RawSocket.open(id, owner);
      await fine.hello();
      await setAttachment(id, editor, bad);

      // Any event wakes the object: the broken socket is refused, the other keeps syncing.
      expect(await person(fine, owner, 'p-1')).toMatchObject({ t: 'ack' });
      const err = (await broken.next((m) => m.t === 'error')) as Extract<ServerMessage, { t: 'error' }>;
      expect(err.code).toBe('bad-message');
      expect((await broken.waitClosed()).code).toBe(syncCloseCode('bad-message'));
      expect(await person(fine, owner, 'p-2')).toMatchObject({ t: 'ack' });
      expect(await engineOf(id, (e) => e.internalErrors)).toEqual([]);
      fine.close();
    });
  }

  it('sends a snapshot to a socket whose attachment is ahead of the log', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    await addPerson(id, owner.user.id, 'p-1', { given: 'Fictional' });
    const c = await liveClient(id, viewer);
    await settled(c);
    // Say a restore put the tree back to an earlier seq than the client was sent.
    await setAttachment(id, viewer, (m) => ({ ...m, sentSeq: (m.sentSeq ?? 0) + 5 }));
    await addPerson(id, owner.user.id, 'p-2', { given: 'Fictional' });
    const head = await headSeq(id);
    await settled(c, head);
    expect(jsonEqual(c.client.confirmed, await projectedFor(id, viewer.user.id))).toBe(true);
    expect(await engineOf(id, (e) => e.stats.snapshots['catch-up'])).toBeGreaterThanOrEqual(1);
    c.stop();
  });

  it('closes a restored socket from an older protocol', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const s = await RawSocket.open(id, owner);
    await s.hello();
    await setAttachment(id, owner, (m) => ({ ...m, protocol: (m.protocol ?? 1) - 1 }));
    await headSeq(id); // wake
    expect(await s.next((m) => m.t === 'error')).toMatchObject({ t: 'error', code: 'unsupported-protocol' });
    await s.waitClosed();
  });

  it('keeps a socket that hibernated before hello: it can still say hello', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p-1');
    const s = await RawSocket.open(id, owner);
    await evictDurableObject(stubOf(id));
    const { state, seq } = await s.hello();
    expect(seq).toBe(await headSeq(id));
    expect(state?.persons['p-1']).toBeDefined();
    s.close();
  });
});

describe('mirror flushes cut off midway', () => {
  it('converges without duplicate rows when D1 was written but the outbox row was not deleted', async () => {
    const owner = await signIn();
    const relative = await signIn();
    const id = await createTree(owner);
    // Every write reaches D1, then the object "dies" before deleting the outbox row (twice per row).
    await inside(id, (d) => {
      let calls = 0;
      (d as { writeMirror: unknown }).writeMirror = async (p: MirrorPayload) => {
        await writeMirrorPayload(env.DB, id, p);
        calls += 1;
        if (calls % 3 !== 0) throw new Error('evicted after the D1 write');
      };
    });
    await addMember(id, relative, 'viewer');
    const o = await RawSocket.open(id, owner);
    await o.hello();
    for (const role of ['editor', 'admin', 'viewer'] as const) {
      const op = rawOp({ type: 'member.patch', userId: relative.user.id, patch: { role } }, owner.user.id);
      o.send({ t: 'ops', ops: [op] });
      expect(await o.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId)).toMatchObject({ t: 'ack' });
    }
    // The object is evicted with rows still in its outbox; the next alarm finishes the job.
    await evictDurableObject(stubOf(id));
    for (let i = 0; i < 6 && (await inside(id, (d) => d.ctx.storage.sql.exec<{ n: number }>('SELECT count(*) AS n FROM outbox').one().n)) > 0; i++) {
      await runDurableObjectAlarm(stubOf(id));
    }
    expect(await inside(id, (d) => d.ctx.storage.sql.exec<{ n: number }>('SELECT count(*) AS n FROM outbox').one().n)).toBe(0);
    expect(await membershipRow(id, relative.user.id)).toMatchObject({ role: 'viewer', updated_seq: await headSeq(id), removed_at: null });
    const audit = await env.DB.prepare('SELECT action, dedupe_key FROM audit_log WHERE tree_id = ? AND dedupe_key IS NOT NULL ORDER BY id').bind(id).all<{ action: string; dedupe_key: string }>();
    const keys = audit.results.map((a) => a.dedupe_key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(audit.results.map((a) => a.action)).toEqual(['member.added', 'member.role', 'member.role', 'member.role']);
    o.close();
  });
});
