/**
 * Account deletion (plan §7.8), end to end: refused while the user owns a
 * tree; otherwise the user leaves every tree through server ops (their node
 * becomes unclaimed, what they wrote stays), their sessions, codes and
 * memberships go and the account row is scrubbed. Fictional people only.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { call, requestCode, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, addPerson, auditRows, commitLog, createTree, engineOf, inside, membershipRow, rawOp, serverOp, stubOf } from './tree-helpers';

/** The op id of the tree's last commit (what every client's history shows for it). */
async function lastOpId(treeId: string): Promise<string> {
  return inside(treeId, (d) => d.ctx.storage.sql.exec<{ op_id: string }>('SELECT op_id FROM commits ORDER BY seq DESC LIMIT 1').one().op_id);
}

async function userRow(id: string) {
  return env.DB.prepare('SELECT id, email, display_name, locale, country, deleted_at FROM users WHERE id = ?')
    .bind(id)
    .first<{ id: string; email: string; display_name: string; locale: string; country: string | null; deleted_at: number | null }>();
}

async function count(sql: string, ...binds: unknown[]): Promise<number> {
  return (await env.DB.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? -1;
}

/** A member who claimed a node, wrote a note and created an invite. */
async function activeMember(owner: SignedIn, treeId: string, role: 'admin' | 'editor' = 'admin') {
  const member = await signIn();
  await addMember(treeId, member, role);
  await addPerson(treeId, owner.user.id, 'p-self', { given: 'Leaving' });
  await serverOp(treeId, member.user.id, { type: 'claim.request', claim: { id: 'c-self', personId: 'p-self', userId: member.user.id, status: 'pending', requestedAt: Date.now() } });
  await serverOp(treeId, owner.user.id, { type: 'claim.decide', id: 'c-self', status: 'approved' });
  await serverOp(treeId, member.user.id, { type: 'entity.put', entity: 'note', value: { id: 'note-1', personId: 'p-self', body: 'A fictional family story.', authorUserId: member.user.id, createdAt: Date.now() } });
  return member;
}

describe('deleteAccount', () => {
  it('is refused while the user owns a tree', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const e = (await call('deleteAccount', { auth: owner.web })).error('conflict');
    expect(e.error.message).toMatch(/own/);
    expect((await userRow(owner.user.id))?.deleted_at).toBeNull();
    expect((await call('me', { auth: owner.web })).ok().trees.map((t) => t.id)).toEqual([id]);
  });

  it('removes the user from every tree, unclaims their node, keeps their content and erases their data', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const member = await activeMember(owner, id);
    const second = await createTree(owner);
    await addMember(second, member, 'viewer');
    const own = await createTree(member);
    const { code } = (await call('createInvite', { auth: member.web, params: { id }, body: { role: 'viewer' } })).ok();
    await requestCode(member.email); // a pending sign-in code

    // Owning a tree blocks deletion until that tree is deleted.
    (await call('deleteAccount', { auth: member.native })).error('conflict');
    (await call('deleteTree', { auth: member.web, params: { id: own } })).ok();

    const sock = await RawSocket.open(id, member);
    await sock.hello();
    const res = await call('deleteAccount', { auth: member.web });
    expect(res.ok()).toEqual({ ok: true });
    // The browser's cookie is cleared.
    expect(res.headers.getSetCookie().some((c) => c.includes('Max-Age=0'))).toBe(true);

    // In the tree: removed, unclaimed, name gone; their note stays with their (now meaningless) id.
    const s = await engineOf(id, (e) => ({ m: e.state.members[member.user.id], p: e.state.persons['p-self'], c: e.state.claims['c-self'], n: e.state.notes['note-1'] }));
    expect(s.m?.removedAt).toBeDefined();
    expect(s.m?.displayName).toBeUndefined();
    expect(s.m?.personId).toBeUndefined();
    expect(s.p?.claimedBy).toBeUndefined();
    expect(s.c?.status).toBe('revoked');
    expect(s.n).toMatchObject({ body: 'A fictional family story.', authorUserId: member.user.id });
    expect((await engineOf(second, (e) => e.state.members[member.user.id]))?.removedAt).toBeDefined();
    const log = await commitLog(id);
    expect(log.at(-1)).toMatchObject({ source: 'server', type: 'batch' });
    // Their open socket is closed by the engine.
    expect((await sock.waitClosed()).code).toBeGreaterThanOrEqual(4000);

    // Sessions, codes and memberships are gone; the account row is scrubbed.
    (await call('me', { auth: member.web })).error('unauthorized');
    (await call('me', { auth: member.native })).error('unauthorized');
    expect(await count('SELECT count(*) AS n FROM sessions WHERE user_id = ?', member.user.id)).toBe(0);
    expect(await count('SELECT count(*) AS n FROM email_codes WHERE email = ?', member.email)).toBe(0);
    expect(await count('SELECT count(*) AS n FROM memberships WHERE user_id = ?', member.user.id)).toBe(0);
    const u = await userRow(member.user.id);
    expect(u?.deleted_at).not.toBeNull();
    expect(u?.email).not.toContain(member.email.split('@')[0] as string);
    expect(u?.display_name).toBe('');
    expect(u?.country).toBeNull();
    expect(JSON.stringify(u)).not.toContain(member.email);
    // Their invites stop working.
    (await call('previewInvite', { params: { code } })).error('not-found');
    // Audited.
    const audit = await auditRows('account.deleted');
    expect(audit.filter((a) => a.actor_user_id === member.user.id)).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(member.email);
    expect(await auditRows('member.removed', id)).toHaveLength(1);

    // The address can sign up again, as a new account with no trees.
    const again = await signIn(member.email);
    expect(again.user.id).not.toBe(member.user.id);
    expect((await call('me', { auth: again.web })).ok().trees).toEqual([]);
    expect(await membershipRow(id, again.user.id)).toBeNull();
  });

  it('also cleans up trees the user had already left', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const member = await activeMember(owner, id, 'editor');
    await serverOp(id, owner.user.id, { type: 'member.remove', userId: member.user.id });
    // Removal already released the node (core: member.remove revokes approved claims).
    expect(await engineOf(id, (e) => e.state.persons['p-self']?.claimedBy)).toBeUndefined();
    (await call('deleteAccount', { auth: member.web })).ok();
    const s = await engineOf(id, (e) => ({ m: e.state.members[member.user.id], p: e.state.persons['p-self'] }));
    expect(s.p?.claimedBy).toBeUndefined();
    expect(s.m?.displayName).toBeUndefined();
  });

  it('cannot be undone: no admin can bring back a deleted account, its name or its claim', async () => {
    const owner = await signIn();
    const admin = await signIn();
    const id = await createTree(owner);
    await addMember(id, admin, 'admin');
    const member = await activeMember(owner, id, 'editor');
    (await call('deleteAccount', { auth: member.web })).ok();
    const log = await commitLog(id);
    const removal = log.at(-1);
    expect(removal).toMatchObject({ source: 'server', type: 'batch', actor: member.user.id });
    const opId = await lastOpId(id);

    // The removal reaches every member's history as an op; the owner and admins may undo ops by others.
    for (const who of [owner, admin]) {
      const sock = await RawSocket.open(id, who);
      await sock.hello();
      const undoOpId = crypto.randomUUID();
      sock.send({ t: 'undo', opId, undoOpId });
      expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === undoOpId)).toMatchObject({ t: 'reject', code: 'forbidden' });
      sock.close();
    }
    const s = await engineOf(id, (e) => ({ m: e.state.members[member.user.id], p: e.state.persons['p-self'], c: e.state.claims['c-self'] }));
    expect(s.m?.removedAt).toBeDefined();
    expect(s.m?.displayName).toBeUndefined();
    expect(s.p?.claimedBy).toBeUndefined();
    expect(s.c?.status).toBe('revoked');
    // Nor can a client put the departed account back in other ways.
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    const op = rawOp({ type: 'member.patch', userId: member.user.id, patch: { displayName: 'Restored name' } }, owner.user.id);
    sock.send({ t: 'ops', ops: [op] });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId)).toMatchObject({ t: 'reject', code: 'forbidden' });
    sock.close();
    expect((await engineOf(id, (e) => e.state.members[member.user.id]))?.displayName).toBeUndefined();
    // Ordinary work on their former node goes on: merging it moves their closed claim along.
    await addPerson(id, owner.user.id, 'p-dup', { given: 'Leaving' });
    const merge = rawOp({ type: 'person.merge', keepId: 'p-dup', mergeId: 'p-self' }, owner.user.id);
    const s2 = await RawSocket.open(id, owner);
    await s2.hello();
    s2.send({ t: 'ops', ops: [merge] });
    expect(await s2.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === merge.opId)).toMatchObject({ t: 'ack' });
    s2.close();
    expect(await engineOf(id, (e) => e.state.claims['c-self'])).toMatchObject({ personId: 'p-dup', status: 'revoked' });
  });

  it('a deletion that did not finish does not freeze a user who later joins again', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const member = await activeMember(owner, id, 'editor');
    // The tree took the user out, then the deletion stopped (another tree was unreachable): the account is still live.
    expect(await stubOf(id).removeUser(member.user.id)).toMatchObject({ ok: true, changed: true });
    const { code } = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer' } })).ok();
    (await call('acceptInvite', { auth: member.web, params: { code } })).ok();
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    const op = rawOp({ type: 'member.patch', userId: member.user.id, patch: { role: 'contributor' } }, owner.user.id);
    sock.send({ t: 'ops', ops: [op] });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId)).toMatchObject({ t: 'ack' });
    sock.close();
    expect((await engineOf(id, (e) => e.state.members[member.user.id]))?.role).toBe('contributor');
  });

  it('needs a session, and with the cookie an Origin (CSRF)', async () => {
    const u = await signIn();
    (await call('deleteAccount', {})).error('unauthorized');
    (await call('deleteAccount', { auth: u.web, origin: null })).error('forbidden');
    expect((await userRow(u.user.id))?.deleted_at).toBeNull();
  });
});
