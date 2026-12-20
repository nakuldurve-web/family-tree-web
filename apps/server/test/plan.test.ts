/**
 * Plan limits enforced by the TreeDO's policy hook: a free tree has at most 10
 * members who can edit others (owner, admins, editors); viewers, claims and
 * editing one's own profile are never limited; media bytes are capped.
 * Fictional data.
 */
import { describe, expect, it } from 'vitest';
import type { OpBody } from '@ft/core';
import { PLAN_LIMITS } from '../src/tree/types';
import { call, signIn } from './helpers';
import { RawSocket, addMember, createTree, engineOf, rawOp, serverOp, stubOf } from './tree-helpers';

async function send(sock: RawSocket, body: Parameters<typeof rawOp>[0], actor: string) {
  const op = rawOp(body, actor);
  sock.send({ t: 'ops', ops: [op] });
  return sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId);
}

describe('free plan editor limit', () => {
  it('rejects the 11th editor, but not a viewer, a claim or a self edit', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    // Owner + 9 = 10 members who can edit.
    for (let i = 0; i < 9; i++) expect(await addMember(id, `editor-${i}-${id}`, i % 3 === 0 ? 'admin' : 'editor')).toMatchObject({ kind: 'applied' });
    expect(await addMember(id, `editor-x-${id}`, 'editor')).toMatchObject({ kind: 'rejected', code: 'limit-exceeded' });
    expect(await addMember(id, `admin-x-${id}`, 'admin')).toMatchObject({ kind: 'rejected', code: 'limit-exceeded' });

    const viewer = await signIn();
    expect(await addMember(id, viewer, 'viewer')).toMatchObject({ kind: 'applied' });
    expect(await addMember(id, `contrib-${id}`, 'contributor')).toMatchObject({ kind: 'applied' });

    const o = await RawSocket.open(id, owner);
    await o.hello();
    // Promoting the viewer would make 11.
    const promote = await send(o, { type: 'member.patch', userId: viewer.user.id, patch: { role: 'editor' } }, owner.user.id);
    expect(promote).toMatchObject({ t: 'reject', code: 'limit-exceeded' });
    expect((promote as { message: string }).message).toMatch(/10/);

    // Claiming one's own node and editing one's own profile are never limited.
    expect(await send(o, { type: 'entity.put', entity: 'person', value: { id: 'p-v', sex: 'male', living: 'living', createdBy: owner.user.id, createdAt: Date.now() } }, owner.user.id)).toMatchObject({ t: 'ack' });
    const v = await RawSocket.open(id, viewer);
    await v.hello();
    expect(await send(v, { type: 'claim.request', claim: { id: 'claim-v', personId: 'p-v', userId: viewer.user.id, status: 'pending', requestedAt: Date.now() } }, viewer.user.id)).toMatchObject({ t: 'ack' });
    expect(await send(o, { type: 'claim.decide', id: 'claim-v', status: 'approved' }, owner.user.id)).toMatchObject({ t: 'ack' });
    expect(await send(v, { type: 'entity.patch', entity: 'person', id: 'p-v', patch: { sex: 'unknown' } }, viewer.user.id)).toMatchObject({ t: 'ack' });

    // Making room: demote one editor, then the promotion fits.
    expect(await send(o, { type: 'member.patch', userId: `editor-1-${id}`, patch: { role: 'viewer' } }, owner.user.id)).toMatchObject({ t: 'ack' });
    expect(await send(o, { type: 'member.patch', userId: viewer.user.id, patch: { role: 'editor' } }, owner.user.id)).toMatchObject({ t: 'ack' });
    const editors = await engineOf(id, (e) => Object.values(e.state.members).filter((m) => !m.removedAt && ['owner', 'admin', 'editor'].includes(m.role)).length);
    expect(editors).toBe(10);
    o.close();
    v.close();
  });

  it('lifts the limit on the family plan', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    expect(await stubOf(id).setPlan('family')).toBe(true);
    for (let i = 0; i < 11; i++) expect(await addMember(id, `fam-editor-${i}-${id}`, 'editor')).toMatchObject({ kind: 'applied' });
    expect((await stubOf(id).summary(owner.user.id))?.plan).toBe('family');
    expect((await call('listTrees', { auth: owner.web })).ok()[0]?.plan).toBe('family'); // the directory's copy
    // Back on the free plan, nothing is removed, but no one more can be made an editor.
    expect(await stubOf(id).setPlan('free')).toBe(true);
    expect(await addMember(id, `fam-editor-x-${id}`, 'editor')).toMatchObject({ kind: 'rejected', code: 'limit-exceeded' });
    expect(await addMember(id, `fam-viewer-${id}`, 'viewer')).toMatchObject({ kind: 'applied' });
  });
});

describe('free plan media limit', () => {
  it('refuses media that would take the tree over its bytes, but never a deletion', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const media = (mediaId: string, bytes: number): OpBody => ({
      type: 'entity.put',
      entity: 'media',
      value: { id: mediaId, kind: 'photo', storageKey: `trees/${id}/media/${mediaId}`, mime: 'image/jpeg', bytes, personIds: [], uploadedBy: owner.user.id, createdAt: Date.now() },
    });
    const max = PLAN_LIMITS.free.maxMediaBytes as number;
    expect(await serverOp(id, owner.user.id, media('m1', max - 1000))).toMatchObject({ kind: 'applied' });
    const over = await serverOp(id, owner.user.id, media('m2', 1001));
    expect(over).toMatchObject({ kind: 'rejected', code: 'limit-exceeded' });
    expect(await serverOp(id, owner.user.id, media('m3', 1000))).toMatchObject({ kind: 'applied' });
    expect(await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'media', id: 'm3' })).toMatchObject({ kind: 'applied' });
    expect(await serverOp(id, owner.user.id, media('m4', 1000))).toMatchObject({ kind: 'applied' });
  });
});

