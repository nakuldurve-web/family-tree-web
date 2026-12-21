/**
 * Released claims (core): removing a member releases their approved claims, so
 * their node is unclaimed and can be invited again, while what they kept to
 * themselves on it stays private (it no longer falls back to the admins). The
 * server's flows must work with that:
 * - member removal over the socket, and the D1 mirror;
 * - a released node can be the node of a new invite, for the same person or
 *   another, and the claim is approved;
 * - account deletion of a member removed earlier still erases their self-only
 *   data, so whoever claims the node next never receives it, and leaves other
 *   people's private data alone.
 * All data is fictional.
 */
import { describe, expect, it } from 'vitest';
import type { OpBody, TreeState } from '@ft/core';
import { call, signIn, type SignedIn } from './helpers';
import { addMember, addPerson, createTree, engineOf, membershipRow, projectedFor, RawSocket, rawOp, serverOp, WAIT } from './tree-helpers';
import { vi } from 'vitest';

const secret = (label: string): string => `SECRET-${label}-${crypto.randomUUID()}`;
const leaks = (state: unknown, secrets: string[]): string[] => secrets.filter((s) => JSON.stringify(state).includes(s));

/** A member who claimed `personId` (approved by the owner) and wrote a special-category value about themselves. */
async function claimantWithSecret(treeId: string, owner: SignedIn, personId: string, value: string): Promise<SignedIn> {
  const member = await signIn();
  await addMember(treeId, member, 'editor');
  const claimId = `claim-${personId}-${member.user.id}`;
  expect(await serverOp(treeId, member.user.id, { type: 'claim.request', claim: { id: claimId, personId, userId: member.user.id, status: 'pending', requestedAt: Date.now() } })).toMatchObject({ kind: 'applied' });
  expect(await serverOp(treeId, owner.user.id, { type: 'claim.decide', id: claimId, status: 'approved' })).toMatchObject({ kind: 'applied' });
  const special: OpBody = { type: 'entity.put', entity: 'attribute', value: { id: `a-${personId}`, personId, key: 'india.gotra', value, sensitivity: 'special' } };
  expect(await serverOp(treeId, member.user.id, special)).toMatchObject({ kind: 'applied' });
  return member;
}

async function removeOverSocket(treeId: string, admin: SignedIn, userId: string): Promise<void> {
  const sock = await RawSocket.open(treeId, admin);
  await sock.hello();
  const op = rawOp({ type: 'member.remove', userId }, admin.user.id);
  sock.send({ t: 'ops', ops: [op] });
  expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId)).toMatchObject({ t: 'ack' });
  sock.close();
}

describe('released claims', () => {
  it('member removal releases the node; the private data stays hidden from admins; the node can be invited again', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p-me', { given: 'Fictional' });
    const gotra = secret('gotra');
    const member = await claimantWithSecret(id, owner, 'p-me', gotra);
    await removeOverSocket(id, owner, member.user.id);

    const s = await engineOf(id, (e) => ({ p: e.state.persons['p-me'], m: e.state.members[member.user.id], c: Object.values(e.state.claims).filter((c) => c.userId === member.user.id) }));
    expect(s.p?.claimedBy).toBeUndefined();
    expect(s.m?.personId).toBeUndefined();
    expect(s.c.map((c) => c.status)).toEqual(['revoked']);
    await vi.waitFor(async () => expect(await membershipRow(id, member.user.id)).toMatchObject({ person_id: null, removed_at: expect.any(Number) as number }), WAIT);
    expect(leaks(await projectedFor(id, owner.user.id), [gotra])).toEqual([]);

    // The node can be the node of a new invite (preview shows it), and its claim is approved.
    const inv = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer', personId: 'p-me', autoApprove: true } })).ok();
    expect((await call('previewInvite', { params: { code: inv.code } })).ok().personLabel).toContain('Fictional');
    const accepted = (await call('acceptInvite', { auth: member.web, params: { code: inv.code } })).ok();
    expect(accepted.claimId).toBeDefined();
    const after = await engineOf(id, (e) => ({ p: e.state.persons['p-me'], m: e.state.members[member.user.id], c: e.state.claims[accepted.claimId as string] }));
    expect(after.p?.claimedBy).toBe(member.user.id);
    expect(after.m).toMatchObject({ role: 'viewer', personId: 'p-me' });
    expect(after.c?.status).toBe('approved');
    // Back on their node, they see what they kept to themselves; the admins still do not.
    expect(leaks(await projectedFor(id, member.user.id), [gotra])).toEqual([gotra]);
    expect(leaks(await projectedFor(id, owner.user.id), [gotra])).toEqual([]);
  });

  it('a removed member who then deletes their account takes their private data with them', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p-x', { given: 'Leaver' });
    await addPerson(id, owner.user.id, 'p-y', { given: 'Other' });
    const mine = secret('mine');
    const theirs = secret('theirs');
    const leaver = await claimantWithSecret(id, owner, 'p-x', mine);
    const other = await claimantWithSecret(id, owner, 'p-y', theirs);
    // Both are removed: both nodes are released, both secrets hidden from everyone.
    await removeOverSocket(id, owner, leaver.user.id);
    await removeOverSocket(id, owner, other.user.id);
    expect(leaks(await engineOf(id, (e) => e.state), [mine, theirs]).sort()).toEqual([mine, theirs].sort());

    (await call('deleteAccount', { auth: leaver.web })).ok();

    const full: TreeState = await engineOf(id, (e) => e.state);
    // The leaver's value is erased from the tree, not just hidden …
    expect(leaks(full, [mine])).toEqual([]);
    expect(full.attributes['a-p-x']?.deletedAt).toBeDefined();
    // … the other removed member's is untouched (their own deletion would erase it) …
    expect(leaks(full, [theirs])).toEqual([theirs]);
    expect(full.attributes['a-p-y']?.deletedAt).toBeUndefined();
    // … and whoever claims the leaver's node next never receives it.
    const next = await signIn();
    const inv = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer', personId: 'p-x', autoApprove: true } })).ok();
    expect((await call('acceptInvite', { auth: next.web, params: { code: inv.code } })).ok().claimId).toBeDefined();
    expect(await engineOf(id, (e) => e.state.persons['p-x']?.claimedBy)).toBe(next.user.id);
    expect(leaks(await projectedFor(id, next.user.id), [mine, theirs])).toEqual([]);
    const sock = await RawSocket.open(id, next);
    const { state } = await sock.hello();
    expect(leaks(state, [mine, theirs])).toEqual([]);
    sock.close();
  });
});
