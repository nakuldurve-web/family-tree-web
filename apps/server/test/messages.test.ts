/** "Message the admin": who may send, read and close, and when messages are erased. Fictional people only. */
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { RATE_LIMITS } from '../src/auth/policy';
import { ADMIN_MESSAGE_RETENTION_MS, sweepAccounts } from '../src/scheduled';
import { advanceTime, call, freezeTime, restoreTime, signIn } from './helpers';
import { addMember, auditRows, createTree } from './tree-helpers';

const stored = async (treeId: string) => (await env.DB.prepare('SELECT id FROM admin_messages WHERE tree_id = ?').bind(treeId).all()).results.length;

afterEach(() => restoreTime());

describe('messages to the admins', () => {
  it('any member can send one; only the owner and admins read and close it', async () => {
    freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    const viewer = await signIn();
    const admin = await signIn();
    await addMember(id, viewer, 'viewer');
    await addMember(id, admin, 'admin');
    const first = (await call('sendAdminMessage', { auth: viewer.web, params: { id }, body: { text: '  My surname is wrong ', personId: 'p1' } })).ok();
    advanceTime(1000);
    (await call('sendAdminMessage', { auth: viewer.web, params: { id }, body: { text: 'Second' } })).ok();

    for (const who of [owner, admin]) {
      const list = (await call('listAdminMessages', { auth: who.web, params: { id } })).ok();
      expect(list.map((m) => m.text)).toEqual(['My surname is wrong', 'Second']);
      expect(list[0]).toMatchObject({ id: first.messageId, fromUserId: viewer.user.id, fromEmail: viewer.email, personId: 'p1' });
    }
    (await call('listAdminMessages', { auth: viewer.web, params: { id } })).error('forbidden');
    (await call('closeAdminMessage', { auth: viewer.web, params: { id, messageId: first.messageId } })).error('forbidden');
    (await call('closeAdminMessage', { auth: admin.web, params: { id, messageId: first.messageId } })).ok();
    (await call('closeAdminMessage', { auth: admin.web, params: { id, messageId: first.messageId } })).error('not-found');
    expect((await call('listAdminMessages', { auth: owner.web, params: { id } })).ok().map((m) => m.text)).toEqual(['Second']);
    expect(JSON.stringify(await auditRows('message.sent', id))).not.toContain('surname');
  });

  it('tells outsiders nothing, keeps trees apart and refuses empty messages', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const stranger = await signIn();
    const theirs = await createTree(stranger);
    (await call('sendAdminMessage', { auth: stranger.web, params: { id }, body: { text: 'Hello' } })).error('not-found');
    (await call('listAdminMessages', { auth: stranger.web, params: { id } })).error('not-found');
    (await call('sendAdminMessage', { auth: owner.web, params: { id }, body: { text: '   ' } })).error('validation-failed');
    const m = (await call('sendAdminMessage', { auth: owner.web, params: { id }, body: { text: 'Note' } })).ok();
    // An admin of another tree cannot close it through theirs.
    (await call('closeAdminMessage', { auth: stranger.web, params: { id: theirs, messageId: m.messageId } })).error('not-found');
    expect(await stored(id)).toBe(1);
  });

  it('is limited per member', async () => {
    freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    for (let i = 0; i < RATE_LIMITS.adminMessagePerUser.limit; i++) (await call('sendAdminMessage', { auth: owner.web, params: { id }, body: { text: `n ${i}` } })).ok();
    (await call('sendAdminMessage', { auth: owner.web, params: { id }, body: { text: 'one more' } })).error('rate-limited');
  });

  it('goes with the sender’s account, with the tree, and by the sweep', async () => {
    const now = freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    const leaver = await signIn();
    await addMember(id, leaver, 'viewer');
    (await call('sendAdminMessage', { auth: leaver.web, params: { id }, body: { text: 'Bye' } })).ok();
    (await call('deleteAccount', { auth: leaver.web })).ok();
    expect(await stored(id)).toBe(0);

    const second = await createTree(owner);
    (await call('sendAdminMessage', { auth: owner.web, params: { id: second }, body: { text: 'Last' } })).ok();
    expect(await stored(second)).toBe(1);
    (await call('deleteTree', { auth: owner.web, params: { id: second } })).ok();
    expect(await stored(second)).toBe(0);

    // Last: the sweep also ends old sessions.
    (await call('sendAdminMessage', { auth: owner.web, params: { id }, body: { text: 'Old' } })).ok();
    await sweepAccounts(env.DB, now + ADMIN_MESSAGE_RETENTION_MS - 1);
    expect(await stored(id)).toBe(1);
    await sweepAccounts(env.DB, now + ADMIN_MESSAGE_RETENTION_MS);
    expect(await stored(id)).toBe(0);
  });
});
