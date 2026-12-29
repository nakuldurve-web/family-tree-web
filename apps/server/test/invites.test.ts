/**
 * Invites (plan §7.2): creation by admins, the public preview, acceptance
 * (atomic use counting in D1, then server ops in the TreeDO), revocation, and
 * the HTML landing page with Open Graph tags. All people and names are fictional.
 */
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { InviteCodeSchema, type RouteRequest, type ServerMessage } from '@ft/api-contract';
import { RATE_LIMITS } from '../src/auth/policy';
import { APP_ORIGIN, BASE, advanceTime, call, freezeTime, raw, randomIp, restoreTime, sha256Hex, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, addPerson, auditRows, commitLog, createTree, engineOf, membershipRow, rawOp, serverOp } from './tree-helpers';

const DAY = 24 * 3600_000;

async function invite(who: SignedIn, treeId: string, body: RouteRequest<'createInvite'> = { role: 'viewer' }) {
  return (await call('createInvite', { auth: who.web, params: { id: treeId }, body })).ok();
}

async function inviteRow(code: string) {
  return env.DB.prepare('SELECT id, tree_id, person_id, role, created_by, expires_at, max_uses, uses, auto_approve, revoked_at FROM invites WHERE code_hash = ?')
    .bind(await sha256Hex(code))
    .first<{ id: string; tree_id: string; person_id: string | null; role: string; created_by: string; expires_at: number; max_uses: number; uses: number; auto_approve: number; revoked_at: number | null }>();
}

afterEach(() => restoreTime());

describe('createInvite', () => {
  it('gives admins and the owner a random code, stored only as a hash, with a link to the app', async () => {
    const now = freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    const res = await invite(owner, id, { role: 'editor', expiresInDays: 3, maxUses: 2 });
    expect(InviteCodeSchema.safeParse(res.code).success).toBe(true);
    expect(res.code.length).toBeGreaterThanOrEqual(22); // at least 128 bits of base64url
    expect(res.url).toBe(`${APP_ORIGIN}/invite/${res.code}`);
    expect(res.expiresAt).toBe(now + 3 * DAY);
    expect(res.inviteId).toBeTruthy();

    const row = await inviteRow(res.code);
    expect(row).toMatchObject({ id: res.inviteId, tree_id: id, person_id: null, role: 'editor', created_by: owner.user.id, max_uses: 2, uses: 0, auto_approve: 0, revoked_at: null });
    const all = await env.DB.prepare('SELECT * FROM invites WHERE tree_id = ?').bind(id).all();
    expect(JSON.stringify(all.results)).not.toContain(res.code);

    const other = await invite(owner, id);
    expect(other.code).not.toBe(res.code);

    const audit = await auditRows('invite.created', id);
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ actor_user_id: owner.user.id });
    expect(audit[0]?.detail_json).not.toContain(res.code);

    const admin = await signIn();
    await addMember(id, admin, 'admin');
    expect((await call('createInvite', { auth: admin.native, params: { id }, body: { role: 'admin' } })).status).toBe(200);
  });

  it('refuses editors and viewers, and tells non-members nothing', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const editor = await signIn();
    const viewer = await signIn();
    const stranger = await signIn();
    await addMember(id, editor, 'editor');
    await addMember(id, viewer, 'viewer');
    (await call('createInvite', { auth: editor.web, params: { id }, body: { role: 'viewer' } })).error('forbidden');
    (await call('createInvite', { auth: viewer.web, params: { id }, body: { role: 'viewer' } })).error('forbidden');
    const a = (await call('createInvite', { auth: stranger.web, params: { id }, body: { role: 'viewer' } })).error('not-found');
    const b = (await call('createInvite', { auth: stranger.web, params: { id: 'no-such-tree' }, body: { role: 'viewer' } })).error('not-found');
    expect(a).toEqual(b);
    (await call('createInvite', { params: { id }, body: { role: 'viewer' } })).error('unauthorized');
    (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'owner' as 'admin' } })).error('validation-failed');
  });

  it('checks the node: unknown, deleted and placeholder people are refused, claimed ones conflict', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p-ok', { given: 'Asha' });
    await addPerson(id, owner.user.id, 'p-ph', { placeholder: true });
    await addPerson(id, owner.user.id, 'p-del', { given: 'Gone' });
    await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'person', id: 'p-del' });
    for (const personId of ['p-none', 'p-ph', 'p-del']) {
      const e = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer', personId } })).error('validation-failed');
      expect(e.error.issues?.[0]?.path).toEqual(['personId']);
    }
    const claimant = await signIn();
    await addMember(id, claimant, 'viewer');
    await serverOp(id, claimant.user.id, { type: 'claim.request', claim: { id: 'c-ok', personId: 'p-ok', userId: claimant.user.id, status: 'pending', requestedAt: Date.now() } });
    await serverOp(id, owner.user.id, { type: 'claim.decide', id: 'c-ok', status: 'approved' });
    (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer', personId: 'p-ok' } })).error('conflict');
  });

  it("never ties an account to a minor's node: no invite, claim or approval for a child (plan §6.3)", async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const year = new Date().getUTCFullYear();
    const birth = (personId: string, y: number) =>
      serverOp(id, owner.user.id, { type: 'entity.put', entity: 'event', value: { id: `${personId}-birth`, personId, type: 'birth', date: { parts: { calendar: 'gregorian', year: y, month: 1, day: 1 } } } });
    await addPerson(id, owner.user.id, 'p-kid', { given: 'Chinu', birthYear: year - 8 });
    await addPerson(id, owner.user.id, 'p-parent', { given: 'Parent' });
    await serverOp(id, owner.user.id, {
      type: 'entity.put',
      entity: 'person',
      value: { id: 'p-ward', sex: 'male', living: 'living', managedBy: ['p-parent'], createdBy: owner.user.id, createdAt: Date.now() },
    });
    for (const personId of ['p-kid', 'p-ward']) {
      const e = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer', personId, autoApprove: true } })).error('validation-failed');
      expect(e.error.issues?.[0]?.path).toEqual(['personId']);
      expect(e.error.message).toMatch(/minor/);
    }

    // A member cannot ask for a child's node, and admins cannot approve a claim on one.
    const member = await signIn();
    await addMember(id, member, 'editor');
    const ms = await RawSocket.open(id, member);
    await ms.hello();
    for (const personId of ['p-kid', 'p-ward']) {
      const req = rawOp({ type: 'claim.request', claim: { id: `c-${personId}`, personId, userId: member.user.id, status: 'pending', requestedAt: Date.now() } }, member.user.id);
      ms.send({ t: 'ops', ops: [req] });
      expect(await ms.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === req.opId)).toMatchObject({ t: 'reject', code: 'forbidden' });
    }
    ms.close();
    await addPerson(id, owner.user.id, 'p-teen', { given: 'Teen' });
    await serverOp(id, member.user.id, { type: 'claim.request', claim: { id: 'c-teen', personId: 'p-teen', userId: member.user.id, status: 'pending', requestedAt: Date.now() } });
    await birth('p-teen', year - 15);
    const os = await RawSocket.open(id, owner);
    await os.hello();
    const approve = rawOp({ type: 'claim.decide', id: 'c-teen', status: 'approved' }, owner.user.id);
    os.send({ t: 'ops', ops: [approve] });
    expect(await os.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === approve.opId)).toMatchObject({ t: 'reject', code: 'forbidden' });
    // Turning such a request down still works.
    const reject = rawOp({ type: 'claim.decide', id: 'c-teen', status: 'rejected' }, owner.user.id);
    os.send({ t: 'ops', ops: [reject] });
    expect(await os.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === reject.opId)).toMatchObject({ t: 'ack' });
    os.close();

    // An invite made before the node was known to be a child still lets the person join, without the node.
    await addPerson(id, owner.user.id, 'p-later', { given: 'Later' });
    const { code } = await invite(owner, id, { role: 'viewer', personId: 'p-later', autoApprove: true });
    await birth('p-later', year - 5);
    const guest = await signIn();
    const res = (await call('acceptInvite', { auth: guest.web, params: { code } })).ok();
    expect(res.claimId ?? null).toBeNull();
    const s = await engineOf(id, (e) => ({
      member: e.state.members[guest.user.id],
      claims: Object.values(e.state.claims).filter((c) => c.userId !== undefined && c.status !== 'rejected'),
      persons: ['p-kid', 'p-ward', 'p-teen', 'p-later'].map((pid) => e.state.persons[pid]?.claimedBy),
    }));
    expect(s.member).toMatchObject({ role: 'viewer' });
    expect(s.member?.removedAt).toBeUndefined();
    expect(s.member?.personId).toBeUndefined();
    expect(s.claims).toEqual([]);
    expect(s.persons).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe('previewInvite', () => {
  it('shows only the tree name, the inviter, the role, the expiry and the node as an invitee would see it', async () => {
    const owner = await signIn();
    const id = await createTree(owner, { name: 'Fictional Joshi family' });
    await addPerson(id, owner.user.id, 'p1', { given: 'Asha', surname: 'Joshi', birthYear: 1980 });
    const { code } = await invite(owner, id, { role: 'viewer', personId: 'p1' });
    const p = (await call('previewInvite', { params: { code } })).ok();
    expect(p).toEqual({ treeName: 'Fictional Joshi family', inviterName: owner.user.displayName, personLabel: expect.stringContaining('Asha') as string, role: 'viewer', expired: false });
    expect(p.personLabel).toContain('Joshi');
    // Without a node there is no label.
    const plain = await invite(owner, id, { role: 'editor' });
    expect((await call('previewInvite', { params: { code: plain.code } })).ok()).toEqual({ treeName: 'Fictional Joshi family', inviterName: owner.user.displayName, role: 'editor', expired: false });
  });

  it('omits the label for minors and for people the invited role may not see', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'kid', { given: 'Chhotu' });
    await addPerson(id, owner.user.id, 'quiet', { given: 'Hidden', privacy: { names: 'admins' } });
    // No invite can be made for a known minor, but a node can turn out to be one after its invite was made.
    const kid = await invite(owner, id, { role: 'viewer', personId: 'kid' });
    await serverOp(id, owner.user.id, {
      type: 'entity.put',
      entity: 'event',
      value: { id: 'kid-birth', personId: 'kid', type: 'birth', date: { parts: { calendar: 'gregorian', year: new Date().getUTCFullYear() - 8, month: 1, day: 1 } } },
    });
    const kidPreview = (await call('previewInvite', { params: { code: kid.code } })).ok();
    expect(kidPreview.personLabel).toBeUndefined();
    expect(JSON.stringify(kidPreview)).not.toContain('Chhotu');

    const asViewer = await invite(owner, id, { role: 'viewer', personId: 'quiet' });
    expect((await call('previewInvite', { params: { code: asViewer.code } })).ok().personLabel).toBeUndefined();
    const asAdmin = await invite(owner, id, { role: 'admin', personId: 'quiet' });
    expect((await call('previewInvite', { params: { code: asAdmin.code } })).ok().personLabel).toBe('Hidden');
  });

  it('reports expired and used-up invites; revoked and unknown codes are not found', async () => {
    freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1', { given: 'Asha' });
    const old = await invite(owner, id, { role: 'viewer', expiresInDays: 1, personId: 'p1' });
    const once = await invite(owner, id, { role: 'viewer', maxUses: 1 });
    const revoked = await invite(owner, id, { role: 'viewer' });
    (await call('acceptInvite', { auth: (await signIn()).web, params: { code: once.code } })).ok();
    expect((await call('previewInvite', { params: { code: once.code } })).ok().expired).toBe(true);
    (await call('revokeInvite', { auth: owner.web, params: { id, inviteId: revoked.inviteId as string } })).ok();
    advanceTime(2 * DAY);
    const p = (await call('previewInvite', { params: { code: old.code } })).ok();
    expect(p.expired).toBe(true);
    expect(p.personLabel).toBeUndefined();
    const a = (await call('previewInvite', { params: { code: revoked.code } })).error('not-found');
    const b = (await call('previewInvite', { params: { code: 'Unknown-code-123456789' } })).error('not-found');
    expect(a).toEqual(b);
    (await call('previewInvite', { params: { code: 'bad!' } })).error('validation-failed');
  });

  it('is rate-limited per client address', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const { code } = await invite(owner, id);
    const ip = randomIp();
    for (let i = 0; i < RATE_LIMITS.invitePreviewPerIp.limit; i++) expect((await call('previewInvite', { params: { code }, ip })).status).toBe(200);
    const limited = await call('previewInvite', { params: { code }, ip });
    limited.error('rate-limited');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await call('previewInvite', { params: { code } })).status).toBe(200); // another address
  });
});

describe('acceptInvite', () => {
  it('adds the member and files a pending claim with logged, broadcast server ops', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1', { given: 'Asha' });
    const { code, inviteId } = await invite(owner, id, { role: 'editor', personId: 'p1' });
    const sock = await RawSocket.open(id, owner);
    const { seq } = await sock.hello();

    const guest = await signIn();
    const res = (await call('acceptInvite', { auth: guest.web, params: { code } })).ok();
    expect(res.treeId).toBe(id);
    expect(res.claimId).toBeTruthy();

    const state = await engineOf(id, (e) => ({ member: e.state.members[guest.user.id], claim: e.state.claims[res.claimId as string], person: e.state.persons.p1 }));
    expect(state.member).toMatchObject({ userId: guest.user.id, role: 'editor', displayName: guest.user.displayName });
    expect(state.claim).toMatchObject({ personId: 'p1', userId: guest.user.id, status: 'pending' });
    expect(state.person?.claimedBy).toBeUndefined();

    const log = (await commitLog(id)).filter((c) => c.seq > seq);
    expect(log.map((c) => [c.source, c.actor, c.type])).toEqual([
      ['server', guest.user.id, 'member.put'],
      ['server', guest.user.id, 'claim.request'],
    ]);
    // Broadcast live to the connected owner.
    const ops = await sock.next((m) => m.t === 'ops' && m.ops.some((o) => o.type === 'claim.request'));
    expect((ops as Extract<ServerMessage, { t: 'ops' }>).ops.at(-1)?.seq).toBe(seq + 2);
    sock.close();

    expect((await inviteRow(code))?.uses).toBe(1);
    expect(await membershipRow(id, guest.user.id)).toMatchObject({ role: 'editor', removed_at: null });
    expect((await call('getTree', { auth: guest.native, params: { id } })).ok()).toMatchObject({ id, role: 'editor' });
    expect((await call('me', { auth: guest.web })).ok().trees.map((t) => t.id)).toEqual([id]);
    const audit = await auditRows('invite.accepted', id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_user_id: guest.user.id });
    expect(JSON.parse(audit[0]?.detail_json ?? '{}')).toMatchObject({ inviteId, claimId: res.claimId, role: 'editor' });
    expect(await auditRows('claim.pending', id)).toHaveLength(1);
  });

  it('auto-approves the claim when the invite says so, as the inviter', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1', { given: 'Asha' });
    const { code } = await invite(owner, id, { role: 'viewer', personId: 'p1', autoApprove: true });
    const guest = await signIn();
    const res = (await call('acceptInvite', { auth: guest.native, params: { code } })).ok();
    const s = await engineOf(id, (e) => ({ claim: e.state.claims[res.claimId as string], person: e.state.persons.p1, member: e.state.members[guest.user.id] }));
    expect(s.claim).toMatchObject({ status: 'approved', decidedBy: owner.user.id });
    expect(s.person?.claimedBy).toBe(guest.user.id);
    expect(s.member?.personId).toBe('p1');
    const log = await commitLog(id);
    expect(log.at(-1)).toMatchObject({ source: 'server', actor: owner.user.id, type: 'claim.decide' });
    await expect.poll(async () => (await membershipRow(id, guest.user.id))?.person_id).toBe('p1');
    expect(await auditRows('claim.approved', id)).toHaveLength(1);
  });

  it('is idempotent for an existing member and consumes no use', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1', { given: 'Asha' });
    const { code } = await invite(owner, id, { role: 'contributor', personId: 'p1', maxUses: 2 });
    const guest = await signIn();
    const first = (await call('acceptInvite', { auth: guest.web, params: { code } })).ok();
    const again = (await call('acceptInvite', { auth: guest.web, params: { code } })).ok();
    expect(again).toEqual(first);
    expect((await inviteRow(code))?.uses).toBe(1);
    // The owner is a member too: accepting changes nothing.
    expect((await call('acceptInvite', { auth: owner.web, params: { code } })).ok()).toEqual({ treeId: id });
    expect(await engineOf(id, (e) => e.state.members[owner.user.id]?.role)).toBe('owner');
    expect((await inviteRow(code))?.uses).toBe(1);
    // The second use is still there.
    const second = await signIn();
    expect((await call('acceptInvite', { auth: second.web, params: { code } })).ok().treeId).toBe(id);
    expect((await inviteRow(code))?.uses).toBe(2);
  });

  it('refuses expired, used-up, revoked and unknown invites, and anonymous callers', async () => {
    freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    const old = await invite(owner, id, { role: 'viewer', expiresInDays: 1 });
    const once = await invite(owner, id, { role: 'viewer', maxUses: 1 });
    const revoked = await invite(owner, id, { role: 'viewer' });
    const guest = await signIn();
    (await call('acceptInvite', { auth: (await signIn()).web, params: { code: once.code } })).ok();
    (await call('acceptInvite', { auth: guest.web, params: { code: once.code } })).error('conflict');
    (await call('revokeInvite', { auth: owner.web, params: { id, inviteId: revoked.inviteId as string } })).ok();
    (await call('acceptInvite', { auth: guest.web, params: { code: revoked.code } })).error('not-found');
    (await call('acceptInvite', { auth: guest.web, params: { code: 'Unknown-code-123456789' } })).error('not-found');
    (await call('acceptInvite', { params: { code: old.code } })).error('unauthorized');
    advanceTime(DAY + 1);
    (await call('acceptInvite', { auth: guest.web, params: { code: old.code } })).error('gone');
    expect(await engineOf(id, (e) => e.state.members[guest.user.id])).toBeUndefined();
    expect((await inviteRow(old.code))?.uses).toBe(0);
  });

  it('never exceeds max uses when many accept at once', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const { code } = await invite(owner, id, { role: 'viewer', maxUses: 3 });
    const guests = await Promise.all(Array.from({ length: 8 }, () => signIn()));
    const results = await Promise.all(guests.map((g) => call('acceptInvite', { auth: g.web, params: { code } })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    for (const r of results.filter((x) => x.status !== 200)) r.error('conflict');
    expect((await inviteRow(code))?.uses).toBe(3);
    const joined = await engineOf(id, (e) => guests.filter((g) => e.state.members[g.user.id]).length);
    expect(joined).toBe(3);
  });

  it('gives the use back when the tree refuses the member (editor limit)', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    for (let i = 0; i < 9; i++) await addMember(id, `editor-${i}-${id}`, 'editor');
    const { code } = await invite(owner, id, { role: 'editor', maxUses: 2 });
    const guest = await signIn();
    (await call('acceptInvite', { auth: guest.web, params: { code } })).error('quota-exceeded');
    expect((await inviteRow(code))?.uses).toBe(0);
    expect(await engineOf(id, (e) => e.state.members[guest.user.id])).toBeUndefined();
    // A viewer invite still works.
    const v = await invite(owner, id, { role: 'viewer' });
    expect((await call('acceptInvite', { auth: guest.web, params: { code: v.code } })).status).toBe(200);
  });

  it('never lets the editor limit stop someone claiming their own node: they join without editing rights', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    for (let i = 0; i < 9; i++) await addMember(id, `editor-${i}-${id}`, 'editor');
    await addPerson(id, owner.user.id, 'p-full', { given: 'Fictional' });
    const { code, inviteId } = await invite(owner, id, { role: 'editor', personId: 'p-full', autoApprove: true });
    const guest = await signIn();
    const res = (await call('acceptInvite', { auth: guest.web, params: { code } })).ok();
    expect(res.claimId).toBeDefined();
    const s = await engineOf(id, (e) => ({ m: e.state.members[guest.user.id], p: e.state.persons['p-full'], c: e.state.claims[res.claimId as string] }));
    // Joined as a contributor (not counted against the limit), with the node claimed.
    expect(s.m).toMatchObject({ role: 'contributor', personId: 'p-full' });
    expect(s.p?.claimedBy).toBe(guest.user.id);
    expect(s.c?.status).toBe('approved');
    expect((await inviteRow(code))?.uses).toBe(1);
    const audit = (await auditRows('invite.accepted', id)).map((a) => JSON.parse(a.detail_json) as { inviteId: string; role: string });
    expect(audit).toContainEqual(expect.objectContaining({ inviteId, role: 'contributor' }));
    // Editing their own profile is never limited either.
    const sock = await RawSocket.open(id, guest);
    const { welcome } = await sock.hello();
    expect(welcome).toMatchObject({ role: 'contributor', personId: 'p-full' });
    const op = rawOp({ type: 'entity.put', entity: 'attribute', value: { id: 'a-own', personId: 'p-full', key: 'india.village', value: 'Fictional village', sensitivity: 'normal' } }, guest.user.id);
    sock.send({ t: 'ops', ops: [op] });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject' || m.t === 'suggested') && m.opId === op.opId)).toMatchObject({ t: 'ack' });
    sock.close();
    // Without a node there is nothing to claim: the editor invite is still refused at the limit.
    const plain = await invite(owner, id, { role: 'editor' });
    (await call('acceptInvite', { auth: (await signIn()).web, params: { code: plain.code } })).error('quota-exceeded');
  });

  it('does not let a removed member back in through an invite made before their removal', async () => {
    freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    // A family group link: many uses, shared widely.
    const group = await invite(owner, id, { role: 'editor', maxUses: 20, expiresInDays: 90 });
    const unused = await invite(owner, id, { role: 'viewer' });
    const member = await signIn();
    (await call('acceptInvite', { auth: member.web, params: { code: group.code } })).ok();
    advanceTime(60_000);
    expect(await serverOp(id, owner.user.id, { type: 'member.remove', userId: member.user.id })).toMatchObject({ kind: 'applied' });
    advanceTime(60_000);

    // Neither the link they joined with nor another older one brings them back.
    for (const code of [group.code, unused.code]) {
      const e = (await call('acceptInvite', { auth: member.web, params: { code } })).error('forbidden');
      expect(e.error.message).toMatch(/removed/);
    }
    expect((await engineOf(id, (e) => e.state.members[member.user.id]))?.removedAt).toBeDefined();
    expect((await inviteRow(group.code))?.uses).toBe(1);
    expect((await inviteRow(unused.code))?.uses).toBe(0);
    (await call('getTree', { auth: member.web, params: { id } })).error('not-found');
    // Others still use the group link.
    expect((await call('acceptInvite', { auth: (await signIn()).web, params: { code: group.code } })).status).toBe(200);

    // An admin can invite them again on purpose, with a new invite.
    advanceTime(60_000);
    const fresh = await invite(owner, id, { role: 'viewer' });
    expect((await call('acceptInvite', { auth: member.web, params: { code: fresh.code } })).ok()).toEqual({ treeId: id });
    expect(await engineOf(id, (e) => ({ role: e.state.members[member.user.id]?.role, removed: e.state.members[member.user.id]?.removedAt }))).toEqual({ role: 'viewer', removed: undefined });
  });

  it('stops working once the inviter is no longer an admin', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const admin = await signIn();
    await addMember(id, admin, 'admin');
    const { code } = await invite(admin, id, { role: 'viewer' });
    await serverOp(id, owner.user.id, { type: 'member.patch', userId: admin.user.id, patch: { role: 'viewer' } });
    const guest = await signIn();
    (await call('acceptInvite', { auth: guest.web, params: { code } })).error('gone');
    expect((await inviteRow(code))?.uses).toBe(0);
  });
});

describe('listInvites and revokeInvite', () => {
  it('lets admins list and revoke invites, without codes', async () => {
    freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1', { given: 'Asha' });
    const a = await invite(owner, id, { role: 'viewer', personId: 'p1', autoApprove: true });
    advanceTime(1000);
    const b = await invite(owner, id, { role: 'editor', maxUses: 5 });
    const list = (await call('listInvites', { auth: owner.web, params: { id } })).ok();
    expect(list.map((i) => i.id)).toEqual([b.inviteId, a.inviteId]);
    expect(list[1]).toMatchObject({ role: 'viewer', personId: 'p1', autoApprove: true, maxUses: 1, uses: 0, expired: false });
    expect(JSON.stringify(list)).not.toContain(a.code);

    const editor = await signIn();
    await addMember(id, editor, 'editor');
    (await call('listInvites', { auth: editor.web, params: { id } })).error('forbidden');
    (await call('revokeInvite', { auth: editor.web, params: { id, inviteId: a.inviteId as string } })).error('forbidden');
    (await call('revokeInvite', { auth: owner.web, params: { id, inviteId: a.inviteId as string } })).ok();
    (await call('revokeInvite', { auth: owner.web, params: { id, inviteId: a.inviteId as string } })).ok(); // idempotent
    (await call('revokeInvite', { auth: owner.web, params: { id, inviteId: 'no-such-invite' } })).error('not-found');
    expect((await call('listInvites', { auth: owner.web, params: { id } })).ok().map((i) => i.id)).toEqual([b.inviteId]);
    expect(await auditRows('invite.revoked', id)).toHaveLength(1);

    // An invite of another tree cannot be revoked through this one.
    const other = await createTree(owner);
    const c = await invite(owner, other, { role: 'viewer' });
    (await call('revokeInvite', { auth: owner.web, params: { id, inviteId: c.inviteId as string } })).error('not-found');
    expect((await inviteRow(c.code))?.revoked_at).toBeNull();
  });
});

describe('invite landing page', () => {
  it('renders Open Graph tags with the tree name and the inviter, escaped, and no tree data', async () => {
    const owner = await signIn();
    await env.DB.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind('Ravi "R" <b>Kaka</b>', owner.user.id).run();
    const ownerAgain = { ...owner, user: { ...owner.user, displayName: 'Ravi "R" <b>Kaka</b>' } };
    const id = await createTree(ownerAgain, { name: `<script>alert("x")</script> & 'Joshi'` });
    await addPerson(id, owner.user.id, 'p1', { given: 'Secretname' });
    const { code } = await invite(owner, id, { role: 'viewer', personId: 'p1' });

    const res = await raw(`/invite/${code}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toMatch(/^text\/html; charset=utf-8/i);
    const html = res.text;
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<b>Kaka</b>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;Joshi&#39;');
    expect(html).toContain('Ravi &quot;R&quot; &lt;b&gt;Kaka&lt;/b&gt;');
    expect(html).toMatch(/<meta property="og:title" content="[^"]*&lt;script&gt;/);
    expect(html).toMatch(/<meta property="og:description" content="[^"]*Ravi &quot;R&quot;/);
    expect(html).toContain(`href="${APP_ORIGIN}/?invite=${code}"`);
    expect(html).toContain('you sign in with the Google (Gmail) account you already use');
    expect(html).toContain(`href="${APP_ORIGIN}/?invite=${code}&amp;lang=mr">आमंत्रण उघडा</a>`);
    expect(html).not.toContain('Secretname');
    expect(html).not.toMatch(/<script/i);
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
  });

  it('sends a used-up or expired link on to the app instead of a dead end', async () => {
    const owner = await signIn();
    const id = await createTree(owner, { name: 'Fictional family' });
    const used = await invite(owner, id);
    const guest = await signIn();
    (await call('acceptInvite', { auth: guest.web, params: { code: used.code } })).ok();
    const late = await invite(owner, id);
    await env.DB.prepare('UPDATE invites SET expires_at = 1 WHERE id = ?').bind(late.inviteId as string).run();
    for (const { code } of [used, late]) {
      const res = await raw(`/invite/${code}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe(`${APP_ORIGIN}/?invite=${code}`);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
    // Whoever joined gets their tree again from the same link, also once it is spent; others do not.
    expect((await call('acceptInvite', { auth: guest.web, params: { code: used.code } })).ok().treeId).toBe(id);
    (await call('acceptInvite', { auth: (await signIn()).web, params: { code: used.code } })).error('conflict');
  });

  it('answers unknown, revoked and malformed codes with a page that reveals nothing', async () => {
    const owner = await signIn();
    const id = await createTree(owner, { name: 'Fictional Hidden family' });
    const { code, inviteId } = await invite(owner, id);
    (await call('revokeInvite', { auth: owner.web, params: { id, inviteId: inviteId as string } })).ok();
    for (const c of [code, 'Unknown-code-123456789', '%3Cscript%3E']) {
      const res = await raw(`/invite/${c}`);
      expect(res.status).toBe(404);
      expect(res.headers.get('Content-Type')).toMatch(/^text\/html/);
      expect(res.text).not.toContain('Fictional Hidden family');
      expect(res.text).not.toContain('<script>');
    }
    expect(new URL(`/invite/${code}`, BASE).pathname).toBe(`/invite/${code}`);
  });
});
