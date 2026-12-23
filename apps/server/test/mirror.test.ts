/**
 * The D1 mirror of each tree's governance (memberships, the tree's name and
 * owner, the audit log), written from the TreeDO's outbox: in order, idempotent
 * (updated_seq), and retried from the alarm when a flush fails. Fictional data.
 */
import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { call, signIn } from './helpers';
import { RawSocket, WAIT, addMember, createTree, headSeq, inside, membershipRow, rawOp, stubOf } from './tree-helpers';

async function outbox(treeId: string) {
  return inside(treeId, (d) =>
    d.ctx.storage.sql.exec<{ id: number; attempts: number; next_attempt_at: number }>('SELECT id, attempts, next_attempt_at FROM outbox ORDER BY id').toArray(),
  );
}

async function send(sock: RawSocket, body: Parameters<typeof rawOp>[0], actor: string) {
  const op = rawOp(body, actor);
  sock.send({ t: 'ops', ops: [op] });
  return sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId);
}

describe('membership mirror', () => {
  it('mirrors members added, role changes over the socket, claims and removals into D1', async () => {
    const owner = await signIn();
    const relative = await signIn();
    const id = await createTree(owner);
    expect(await membershipRow(id, owner.user.id)).toEqual({ role: 'owner', person_id: null, updated_seq: 0, removed_at: null });

    await addMember(id, relative, 'viewer');
    expect(await membershipRow(id, relative.user.id)).toEqual({ role: 'viewer', person_id: null, updated_seq: 1, removed_at: null });
    expect((await call('me', { auth: relative.web })).ok().trees.map((t) => t.role)).toEqual(['viewer']);

    const o = await RawSocket.open(id, owner);
    await o.hello();
    expect(await send(o, { type: 'member.patch', userId: relative.user.id, patch: { role: 'editor' } }, owner.user.id)).toMatchObject({ t: 'ack', seq: 2 });
    await vi.waitFor(async () => expect(await membershipRow(id, relative.user.id)).toMatchObject({ role: 'editor', updated_seq: 2 }), WAIT);
    expect((await call('getTree', { auth: relative.web, params: { id } })).ok().role).toBe('editor');

    // A claim, approved: the member's person shows up in the mirror.
    const r = await RawSocket.open(id, relative);
    await r.hello();
    expect(await send(o, { type: 'entity.put', entity: 'person', value: { id: 'p-rel', sex: 'female', living: 'living', createdBy: owner.user.id, createdAt: Date.now() } }, owner.user.id)).toMatchObject({ t: 'ack' });
    expect(await send(r, { type: 'claim.request', claim: { id: 'cl-1', personId: 'p-rel', userId: relative.user.id, status: 'pending', requestedAt: Date.now() } }, relative.user.id)).toMatchObject({ t: 'ack' });
    expect(await send(o, { type: 'claim.decide', id: 'cl-1', status: 'approved' }, owner.user.id)).toMatchObject({ t: 'ack' });
    await vi.waitFor(async () => expect(await membershipRow(id, relative.user.id)).toMatchObject({ role: 'editor', person_id: 'p-rel' }), WAIT);

    // Removal leaves a tombstone, and the tree leaves the member's lists.
    const removed = await send(o, { type: 'member.remove', userId: relative.user.id }, owner.user.id);
    expect(removed).toMatchObject({ t: 'ack' });
    await vi.waitFor(async () => expect((await membershipRow(id, relative.user.id))?.removed_at).toBeGreaterThan(0), WAIT);
    expect((await call('me', { auth: relative.web })).ok().trees).toEqual([]);
    expect((await call('listTrees', { auth: relative.web })).ok()).toEqual([]);
    expect((await call('getTree', { auth: owner.web, params: { id } })).ok().memberCount).toBe(1);
    expect((await call('listTrees', { auth: owner.web })).ok()[0]?.memberCount).toBe(1);

    const audit = await env.DB.prepare('SELECT action, actor_user_id, detail_json FROM audit_log WHERE tree_id = ? ORDER BY id').bind(id).all<{ action: string; actor_user_id: string; detail_json: string }>();
    // Removing the member also released their claim (core: member.remove revokes approved claims).
    expect(audit.results.map((a) => a.action)).toEqual(['tree.created', 'member.added', 'member.role', 'claim.pending', 'claim.approved', 'member.removed', 'claim.revoked']);
    expect(await membershipRow(id, relative.user.id)).toMatchObject({ person_id: null });
    expect(JSON.parse(audit.results[2]?.detail_json ?? '{}')).toMatchObject({ userId: relative.user.id, from: 'viewer', to: 'editor', seq: 2 });
    o.close();
    r.close();
  });

  it('a tree handed over belongs to the new owner everywhere, and the former one may delete their account', async () => {
    const owner = await signIn();
    const heir = await signIn();
    const id = await createTree(owner);
    await addMember(id, heir, 'viewer');
    const h = await RawSocket.open(id, heir);
    await h.hello();
    const swap = (from: string, to: string) => ({
      type: 'batch' as const,
      ops: [
        { type: 'member.patch' as const, userId: to, patch: { role: 'owner' as const } },
        { type: 'member.patch' as const, userId: from, patch: { role: 'admin' as const } },
      ],
    });
    expect(await send(h, swap(owner.user.id, heir.user.id), heir.user.id)).toMatchObject({ t: 'reject' });
    const o = await RawSocket.open(id, owner);
    await o.hello();
    expect(await send(o, swap(owner.user.id, heir.user.id), owner.user.id)).toMatchObject({ t: 'ack' });
    await vi.waitFor(async () => {
      const row = await env.DB.prepare('SELECT owner_user_id FROM trees WHERE id = ?').bind(id).first<{ owner_user_id: string }>();
      expect(row?.owner_user_id).toBe(heir.user.id);
      expect(await membershipRow(id, owner.user.id)).toMatchObject({ role: 'admin' });
    }, WAIT);
    // Not theirs to take back.
    expect(await send(o, swap(heir.user.id, owner.user.id), owner.user.id)).toMatchObject({ t: 'reject' });
    (await call('deleteTree', { auth: owner.web, params: { id } })).error('forbidden');
    (await call('deleteAccount', { auth: heir.web })).error('conflict');
    (await call('deleteAccount', { auth: owner.web })).ok();
    expect((await call('getTree', { auth: heir.web, params: { id } })).ok()).toMatchObject({ role: 'owner', memberCount: 1 });
    o.close();
    h.close();
  });

  it('mirrors renames into the tree directory', async () => {
    const owner = await signIn();
    const id = await createTree(owner, { name: 'Fictional old name' });
    const o = await RawSocket.open(id, owner);
    await o.hello();
    expect(await send(o, { type: 'settings.patch', patch: { name: 'Fictional new name' } }, owner.user.id)).toMatchObject({ t: 'ack' });
    await vi.waitFor(async () => expect((await call('listTrees', { auth: owner.web })).ok()[0]?.name).toBe('Fictional new name'), WAIT);
    expect((await call('getTree', { auth: owner.web, params: { id } })).ok().name).toBe('Fictional new name');
    o.close();
  });

  it('retries a failed flush from the alarm, in order, until D1 converges', async () => {
    const owner = await signIn();
    const relative = await signIn();
    const id = await createTree(owner);
    await addMember(id, relative, 'viewer');
    const o = await RawSocket.open(id, owner);
    await o.hello();

    // D1 is unreachable for the mirror.
    await inside(id, (d) => {
      (d as { writeMirror: unknown }).writeMirror = async () => {
        throw new Error('simulated D1 outage');
      };
    });
    expect(await send(o, { type: 'member.patch', userId: relative.user.id, patch: { role: 'editor' } }, owner.user.id)).toMatchObject({ t: 'ack', seq: 2 });
    expect(await send(o, { type: 'member.patch', userId: relative.user.id, patch: { role: 'admin' } }, owner.user.id)).toMatchObject({ t: 'ack', seq: 3 });
    await inside(id, (d) => d.flush());
    const pending = await outbox(id);
    expect(pending.length).toBe(2);
    expect(pending[0]?.attempts).toBeGreaterThanOrEqual(1);
    expect(await membershipRow(id, relative.user.id)).toMatchObject({ role: 'viewer', updated_seq: 1 });
    const alarm = await inside(id, (d) => d.ctx.storage.getAlarm());
    expect(alarm).not.toBeNull();
    expect(alarm as number).toBeLessThanOrEqual(pending[0]?.next_attempt_at as number);

    // A retry while D1 is still down changes nothing and backs off further.
    await runDurableObjectAlarm(stubOf(id));
    const again = await outbox(id);
    expect(again.length).toBe(2);
    expect(again[0]?.attempts).toBeGreaterThan(pending[0]?.attempts as number);

    // D1 is back: the alarm flushes everything, in order.
    await inside(id, (d) => {
      delete (d as { writeMirror?: unknown }).writeMirror;
    });
    await runDurableObjectAlarm(stubOf(id));
    expect(await outbox(id)).toEqual([]);
    expect(await membershipRow(id, relative.user.id)).toMatchObject({ role: 'admin', updated_seq: 3 });
    expect(await inside(id, (d) => d.ctx.storage.getAlarm())).not.toBeNull(); // the daily alarm stays
    o.close();
  });

  it('ignores stale writes: a mirror row is only replaced by a later seq', async () => {
    const owner = await signIn();
    const relative = await signIn();
    const id = await createTree(owner);
    await addMember(id, relative, 'editor');
    const o = await RawSocket.open(id, owner);
    await o.hello();
    await send(o, { type: 'member.remove', userId: relative.user.id }, owner.user.id);
    await vi.waitFor(async () => expect((await membershipRow(id, relative.user.id))?.removed_at).toBeGreaterThan(0), WAIT);
    // A delayed write of the state at seq 1 arrives late: it must not resurrect the member.
    await inside(id, (d) =>
      d.writeMirror({ seq: 1, at: Date.now(), actor: relative.user.id, members: [{ userId: relative.user.id, role: 'editor', personId: null, removed: false }], claims: [] }),
    );
    expect((await membershipRow(id, relative.user.id))?.removed_at).toBeGreaterThan(0);
    expect((await call('listTrees', { auth: relative.web })).ok()).toEqual([]);
    o.close();
  });

  it('does not let members be added except through the server (invites)', async () => {
    const owner = await signIn();
    const stranger = await signIn();
    const id = await createTree(owner);
    const o = await RawSocket.open(id, owner);
    await o.hello();
    const reply = await send(o, { type: 'member.put', member: { userId: stranger.user.id, role: 'admin', joinedAt: Date.now() } }, owner.user.id);
    expect(reply).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(await headSeq(id)).toBe(0);
    expect(await membershipRow(id, stranger.user.id)).toBeNull();
    expect((await call('listTrees', { auth: stranger.web })).ok()).toEqual([]);
    o.close();
  });
});
