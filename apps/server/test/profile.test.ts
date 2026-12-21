/**
 * The user's own profile: the neutral default display name (never derived from
 * the email address), a display name chosen at the first sign-in, updateMe
 * (POST /me) for the display name and locale, and display-name changes
 * reaching the member records of the user's trees as server ops that members
 * see. All data is fictional.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DISPLAY_NAME } from '@ft/api-contract';
import { call, requestCode, signIn, uniqueEmail } from './helpers';
import { addMember, commitLog, createTree, engineOf, RawSocket, serverOp } from './tree-helpers';

describe('default display name', () => {
  it('never comes from the email address', async () => {
    const phone = `98${Math.floor(Math.random() * 1e8)
      .toString()
      .padStart(8, '0')}@example.com`;
    const fullName = uniqueEmail('asha.fictional-joshi');
    for (const email of [phone, fullName]) {
      const s = await signIn(email);
      expect(s.user.displayName).toBe(DEFAULT_DISPLAY_NAME);
      const row = await env.DB.prepare('SELECT display_name FROM users WHERE id = ?').bind(s.user.id).first<{ display_name: string }>();
      expect(row?.display_name).toBe(DEFAULT_DISPLAY_NAME);
    }
  });

  it('a first sign-in may choose the name; later sign-ins cannot change it', async () => {
    const email = uniqueEmail();
    const first = await call('authEmailVerify', { body: { email, code: await requestCode(email), displayName: '  Asha Fictional  ' } });
    expect(first.ok().user.displayName).toBe('Asha Fictional');
    const again = await call('authEmailVerify', { body: { email, code: await requestCode(email), displayName: 'Someone Else' } });
    expect(again.ok().user.displayName).toBe('Asha Fictional');
  });

  it('refuses a malformed first-sign-in name without using the code', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    (await call('authEmailVerify', { rawBody: { email, code, displayName: 'bad\u202Ename' } })).error('validation-failed');
    expect((await call('authEmailVerify', { body: { email, code } })).ok().user.displayName).toBe(DEFAULT_DISPLAY_NAME);
  });
});

describe('updateMe', () => {
  it('changes the display name and the locale (canonicalised), and GET /me shows them', async () => {
    const s = await signIn();
    const r = (await call('updateMe', { auth: s.web, body: { displayName: ' Asha Fictional ', locale: 'hi-in' } })).ok();
    expect(r.user).toEqual({ ...s.user, displayName: 'Asha Fictional', locale: 'hi-IN' });
    expect((await call('me', { auth: s.native })).ok().user).toEqual(r.user);
    const onlyLocale = (await call('updateMe', { auth: s.native, body: { locale: 'mr' } })).ok();
    expect(onlyLocale.user).toMatchObject({ displayName: 'Asha Fictional', locale: 'mr' });
  });

  it('is strict and needs a session', async () => {
    const s = await signIn();
    (await call('updateMe', { auth: s.web, rawBody: {} })).error('validation-failed');
    (await call('updateMe', { auth: s.web, rawBody: { email: 'other@example.com' } })).error('validation-failed');
    (await call('updateMe', { auth: s.web, rawBody: { displayName: 'Ok', country: 'IN' } })).error('validation-failed');
    (await call('updateMe', { auth: s.web, rawBody: { locale: 'xx-!!' } })).error('validation-failed');
    (await call('updateMe', { auth: s.web, rawBody: { displayName: 'a\nb' } })).error('validation-failed');
    (await call('updateMe', { body: { displayName: 'Nobody' } })).error('unauthorized');
    // A cookie request from another site is refused (CSRF).
    (await call('updateMe', { auth: s.web, origin: 'https://evil.example', body: { displayName: 'Hijacked' } })).error('forbidden');
    expect((await call('me', { auth: s.web })).ok().user.displayName).toBe(DEFAULT_DISPLAY_NAME);
  });

  it('renames the user in every tree they belong to, as a server op members see', async () => {
    const owner = await signIn();
    const member = await signIn();
    const a = await createTree(owner);
    const b = await createTree(owner);
    const left = await createTree(owner);
    await addMember(a, member, 'editor', { displayName: DEFAULT_DISPLAY_NAME });
    await addMember(b, member, 'viewer', { displayName: DEFAULT_DISPLAY_NAME });
    await addMember(left, member, 'viewer', { displayName: DEFAULT_DISPLAY_NAME });
    expect(await serverOp(left, owner.user.id, { type: 'member.remove', userId: member.user.id })).toMatchObject({ kind: 'applied' });
    const watcher = await RawSocket.open(a, owner);
    await watcher.hello();
    const leftSeq = await engineOf(left, (e) => e.seq);

    (await call('updateMe', { auth: member.web, body: { displayName: 'Asha Fictional' } })).ok();

    for (const t of [a, b]) {
      expect(await engineOf(t, (e) => e.state.members[member.user.id]?.displayName)).toBe('Asha Fictional');
      const last = (await commitLog(t)).at(-1);
      expect(last).toMatchObject({ source: 'server', type: 'member.patch', actor: member.user.id });
    }
    // Members see the change live (as ops, or a snapshot when the engine decides so).
    await watcher.next((m) => (m.t === 'ops' || m.t === 'snapshot' || m.t === 'snapshot-chunk') && JSON.stringify(m).includes('Asha Fictional'));
    watcher.close();
    // A tree they left is not touched.
    expect(await engineOf(left, (e) => e.seq)).toBe(leftSeq);
    expect(await engineOf(left, (e) => e.state.members[member.user.id]?.displayName)).toBe(DEFAULT_DISPLAY_NAME);
    // The owner's own name reaches the tree they own (an invite's landing page shows it).
    (await call('updateMe', { auth: owner.native, body: { displayName: 'Ravi Fictional' } })).ok();
    expect(await engineOf(a, (e) => e.state.members[owner.user.id]?.displayName)).toBe('Ravi Fictional');
  });

  it('commits nothing when only the locale changes or the name is unchanged', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const seq = await engineOf(id, (e) => e.seq);
    (await call('updateMe', { auth: owner.web, body: { locale: 'en-IN' } })).ok();
    (await call('updateMe', { auth: owner.web, body: { displayName: owner.user.displayName } })).ok();
    expect(await engineOf(id, (e) => e.seq)).toBe(seq);
  });
});
