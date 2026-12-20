/**
 * GET /me: the signed-in user and their trees (from the trees table and the
 * memberships mirror). All data is fictional.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { call, signIn } from './helpers';

let n = 0;
async function addTree(owner: string, name: string, opts: { status?: string; plan?: string; createdAt?: number } = {}): Promise<string> {
  n += 1;
  const id = `tree-${n}-${Math.random().toString(36).slice(2, 8)}`;
  await env.DB.prepare('INSERT INTO trees (id, name, owner_user_id, plan, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, name, owner, opts.plan ?? 'free', opts.status ?? 'active', opts.createdAt ?? Date.now() + n)
    .run();
  return id;
}

async function addMember(treeId: string, userId: string, role: string, personId: string | null = null) {
  await env.DB.prepare('INSERT INTO memberships (tree_id, user_id, role, person_id, updated_seq) VALUES (?, ?, ?, ?, 1)').bind(treeId, userId, role, personId).run();
}

describe('me', () => {
  it('lists the trees the user belongs to, with role, plan and member count', async () => {
    const owner = await signIn();
    const relative = await signIn();
    const outsider = await signIn();
    const t1 = await addTree(owner.user.id, 'Fictional Joshi family', { createdAt: 1000 });
    const t2 = await addTree(relative.user.id, 'Fictional Kulkarni family', { plan: 'family', createdAt: 2000 });
    const unrelated = await addTree(outsider.user.id, 'Someone else');
    await addMember(t1, owner.user.id, 'owner');
    await addMember(t1, relative.user.id, 'viewer', 'p-1');
    await addMember(t2, relative.user.id, 'owner');
    await addMember(t2, owner.user.id, 'contributor');
    await addMember(t2, outsider.user.id, 'editor');
    await addMember(unrelated, outsider.user.id, 'owner');

    const me = (await call('me', { auth: owner.web })).ok();
    expect(me.user).toEqual(owner.user);
    expect(me.trees).toEqual([
      { id: t1, name: 'Fictional Joshi family', role: 'owner', plan: 'free', memberCount: 2 },
      { id: t2, name: 'Fictional Kulkarni family', role: 'contributor', plan: 'family', memberCount: 3 },
    ]);
    const viaToken = (await call('me', { auth: owner.native })).ok();
    expect(viaToken).toEqual(me);
  });

  it('leaves out deleted trees but keeps suspended ones', async () => {
    const s = await signIn();
    const live = await addTree(s.user.id, 'Live', { createdAt: 1 });
    const suspended = await addTree(s.user.id, 'Suspended', { status: 'suspended', createdAt: 2 });
    const gone = await addTree(s.user.id, 'Gone', { status: 'deleted', createdAt: 3 });
    for (const t of [live, suspended, gone]) await addMember(t, s.user.id, 'owner');
    const me = (await call('me', { auth: s.web })).ok();
    expect(me.trees.map((t) => t.id)).toEqual([live, suspended]);
  });

  it('reflects profile changes stored on the account', async () => {
    const s = await signIn();
    await env.DB.prepare('UPDATE users SET display_name = ?, locale = ?, country = ? WHERE id = ?').bind('Asha J.', 'hi-IN', 'IN', s.user.id).run();
    const me = (await call('me', { auth: s.web })).ok();
    expect(me.user).toEqual({ id: s.user.id, email: s.email, displayName: 'Asha J.', locale: 'hi-IN', country: 'IN' });
  });
});
