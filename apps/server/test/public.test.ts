/**
 * Public removal requests (plan §7.6) and the checkout stub (phase 4 adds
 * payment providers). Requesters and family members are fictional.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import type { RouteRequest } from '@ft/api-contract';
import { RATE_LIMITS } from '../src/auth/policy';
import { call, randomIp, sentEmails, signIn } from './helpers';
import { WAIT, addMember, auditRows, createTree, stubOf } from './tree-helpers';

const request = (treeHint: string, extra: Partial<RouteRequest<'removalRequest'>> = {}): RouteRequest<'removalRequest'> => ({
  treeHint,
  personDescription: 'My late grandmother (fictional)',
  requesterName: 'Meera Fictional',
  requesterContact: 'meera.fictional@example.com',
  reason: 'She did not want her photos shared.',
  ...extra,
});

/** Removal notices sent to an address (sign-in emails left out). */
async function notices(email: string) {
  return (await sentEmails(email)).filter((m) => /removal/i.test(m.subject));
}

async function row(id: string) {
  return env.DB.prepare('SELECT id, tree_hint, tree_id, person_description, requester_name, requester_contact, reason, status, created_at, due_at FROM removal_requests WHERE id = ?')
    .bind(id)
    .first<{ id: string; tree_hint: string; tree_id: string | null; requester_contact: string; status: string; due_at: number | null }>();
}

describe('removalRequest', () => {
  it('is stored, audited and sent to the admins of the tree an invite code names', async () => {
    const owner = await signIn();
    const admin = await signIn();
    const editor = await signIn();
    const id = await createTree(owner, { name: 'Fictional Patil family' });
    await addMember(id, admin, 'admin');
    await addMember(id, editor, 'editor');
    const { code } = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer' } })).ok();

    const res = (await call('removalRequest', { body: request(code) })).ok();
    const stored = await row(res.requestId);
    expect(stored).toMatchObject({ tree_id: id, status: 'open', requester_contact: 'meera.fictional@example.com' });
    expect(stored?.tree_hint).not.toContain(code); // the code is a credential: never stored
    expect(stored?.due_at).toBeGreaterThan(Date.now());
    const audit = await auditRows('removal.requested', id);
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]?.detail_json ?? '{}')).toMatchObject({ requestId: res.requestId });

    await vi.waitFor(async () => {
      expect(await notices(owner.email)).toHaveLength(1);
      expect(await notices(admin.email)).toHaveLength(1);
    }, WAIT);
    const mail = (await notices(admin.email))[0];
    expect(mail?.text).toContain('Fictional Patil family');
    expect(mail?.text).toContain(res.requestId);
    expect(mail?.text).not.toContain('meera.fictional@example.com');
    expect(await notices(editor.email)).toHaveLength(0); // editors are not notified
  });

  it('resolves a tree id too, and answers the same when nothing matches', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const byId = (await call('removalRequest', { body: request(id) })).ok();
    expect((await row(byId.requestId))?.tree_id).toBe(id);
    await vi.waitFor(async () => expect(await notices(owner.email)).toHaveLength(1), WAIT);

    const before = await auditRows('removal.requested');
    const unknown = await call('removalRequest', { body: request('Unknown-hint-123456') });
    const body = unknown.ok();
    expect(Object.keys(body)).toEqual(['requestId']);
    expect(await row(body.requestId)).toMatchObject({ tree_id: null, tree_hint: 'Unknown-hint-123456', status: 'open' });
    expect((await auditRows('removal.requested')).length).toBe(before.length + 1);

    // A deleted tree is not identified either.
    (await call('deleteTree', { auth: owner.web, params: { id } })).ok();
    const gone = (await call('removalRequest', { body: request(id) })).ok();
    expect((await row(gone.requestId))?.tree_id).toBeNull();
  });

  it('is rate-limited per client address and validated', async () => {
    const ip = randomIp();
    for (let i = 0; i < RATE_LIMITS.removalPerIp.limit; i++) expect((await call('removalRequest', { body: request(`hint-${i}-abcdef`), ip })).status).toBe(200);
    (await call('removalRequest', { body: request('hint-x-abcdef'), ip })).error('rate-limited');
    (await call('removalRequest', { body: { ...request('abcdef12'), reason: ' ' } })).error('validation-failed');
  });
});

describe('checkout', () => {
  const body: RouteRequest<'checkout'> = { plan: 'family', provider: 'razorpay', period: 'year' };

  it('is for the owner only and says payments are not configured yet', async () => {
    const owner = await signIn();
    const admin = await signIn();
    const stranger = await signIn();
    const id = await createTree(owner);
    await addMember(id, admin, 'admin');
    const e = (await call('checkout', { auth: owner.web, params: { id }, body })).error('unavailable');
    expect(e.error.message).toMatch(/not configured/);
    (await call('checkout', { auth: admin.web, params: { id }, body })).error('forbidden');
    (await call('checkout', { auth: stranger.web, params: { id }, body })).error('not-found');
    (await call('checkout', { auth: owner.web, params: { id }, body: { ...body, plan: 'free' as 'family' } })).error('validation-failed');
  });

  it('refuses a tree that is already on the family plan', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    expect(await stubOf(id).setPlan('family')).toBe(true);
    (await call('checkout', { auth: owner.web, params: { id }, body })).error('conflict');
  });
});
