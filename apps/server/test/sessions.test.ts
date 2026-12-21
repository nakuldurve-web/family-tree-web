/**
 * Session lifetime and the sync sockets a session opened:
 * - an absolute lifetime (SESSION_MAX_AGE_MS from sign-in, whatever the renewals);
 * - "sign out everywhere" (authLogoutAll);
 * - logout, logout-all, session expiry and account deletion close the sync
 *   sockets of the sessions they end, in every tree the user belongs to (the
 *   socket's attachment carries its session id, never the token).
 * All data is fictional.
 */
import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { SESSION_MAX_AGE_DAYS, syncCloseCode } from '@ft/api-contract';
import { SESSION_MAX_AGE_MS, SESSION_TTL_MS } from '../src/auth/policy';
import { advanceTime, call, freezeTime, restoreTime, sessionCookieOf, sha256Hex, signIn } from './helpers';
import { DO_SYNC_URL, INTERNAL_SESSION_EXPIRES_HEADER, INTERNAL_SESSION_HEADER, INTERNAL_USER_HEADER } from '../src/tree/types';
import { addMember, createTree, inside, RawSocket, rawOp, stubOf } from './tree-helpers';

afterEach(() => restoreTime());

const DAY = 24 * 3600_000;

async function sessionRow(token: string) {
  return env.DB.prepare('SELECT id, created_at, expires_at FROM sessions WHERE id = ?').bind(await sha256Hex(token)).first<{ id: string; created_at: number; expires_at: number }>();
}

/** Waits for the socket to be closed by the server and checks it was told why first. */
async function expectSignedOut(s: RawSocket): Promise<void> {
  const err = await s.next((m) => m.t === 'error');
  expect(err).toMatchObject({ t: 'error', code: 'unauthorized' });
  expect((await s.waitClosed()).code).toBe(syncCloseCode('unauthorized'));
}

/** True when the socket still works: an op is answered (ack or reject, by role) and the socket stays open. */
async function stillOpen(s: RawSocket, userId: string): Promise<void> {
  const op = rawOp({ type: 'entity.put', entity: 'person', value: { id: `p-${crypto.randomUUID()}`, sex: 'unknown', living: 'living', createdBy: userId, createdAt: Date.now() } }, userId);
  s.send({ t: 'ops', ops: [op] });
  expect(await s.next((m) => (m.t === 'ack' || m.t === 'reject' || m.t === 'suggested') && m.opId === op.opId)).toBeTruthy();
  expect(s.closed).toBeNull();
}

describe('absolute session lifetime', () => {
  it(`ends a session ${SESSION_MAX_AGE_DAYS} days after sign-in, however often it was renewed`, async () => {
    expect(SESSION_MAX_AGE_MS).toBe(SESSION_MAX_AGE_DAYS * DAY);
    const t0 = freezeTime(Date.UTC(2027, 5, 1, 12));
    const s = await signIn();
    // Used every 14 days: each request past half the lifetime renews it.
    for (let t = 14 * DAY; t < SESSION_MAX_AGE_MS - 20 * DAY; t += 14 * DAY) {
      freezeTime(t0 + t);
      const r = await call('me', { auth: s.web });
      expect(r.status, `day ${t / DAY}`).toBe(200);
      (await call('me', { auth: s.native })).ok();
    }
    // A renewal never extends a session beyond the absolute limit, in storage or in the cookie.
    freezeTime(t0 + SESSION_MAX_AGE_MS - 10 * DAY);
    const late = await call('me', { auth: s.web });
    late.ok();
    (await call('me', { auth: s.native })).ok();
    expect((await sessionRow(s.cookieToken))!.expires_at).toBe(t0 + SESSION_MAX_AGE_MS);
    const cookie = sessionCookieOf(late.headers);
    expect(cookie?.attributes['max-age']).toBe(String(10 * 24 * 3600));
    freezeTime(t0 + SESSION_MAX_AGE_MS - 60_000);
    (await call('me', { auth: s.web })).ok();
    (await call('me', { auth: s.native })).ok();
    freezeTime(t0 + SESSION_MAX_AGE_MS);
    (await call('me', { auth: s.web })).error('unauthorized');
    (await call('me', { auth: s.native })).error('unauthorized');
  });

  it('still lets an unused session lapse after the sliding lifetime', async () => {
    freezeTime(Date.UTC(2027, 6, 1, 12));
    const s = await signIn();
    advanceTime(SESSION_TTL_MS);
    (await call('me', { auth: s.web })).error('unauthorized');
  });
});

describe('sign out everywhere', () => {
  it('ends every session of the user and clears the cookie, and nobody else is signed out', async () => {
    const s = await signIn();
    const other = await signIn();
    const r = await call('authLogoutAll', { auth: s.native });
    expect(r.ok()).toEqual({ ok: true });
    expect(r.headers.getSetCookie()).toEqual([]);
    expect(await sessionRow(s.token)).toBeNull();
    expect(await sessionRow(s.cookieToken)).toBeNull();
    (await call('me', { auth: s.web })).error('unauthorized');
    (await call('me', { auth: s.native })).error('unauthorized');
    (await call('me', { auth: other.web })).ok();

    const again = await signIn(s.email);
    const w = await call('authLogoutAll', { auth: again.web });
    w.ok();
    expect(sessionCookieOf(w.headers)?.value).toBe('');
    (await call('me', { auth: again.native })).error('unauthorized');
  });

  it('needs a session', async () => {
    (await call('authLogoutAll')).error('unauthorized');
  });
});

describe('sync sockets follow their session', () => {
  it("keeps the session id in the socket's attachment, never the token", async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const sock = await RawSocket.open(id, owner, { as: 'native' });
    await sock.hello();
    const attachments = await inside(id, (d) => d.ctx.getWebSockets().map((ws) => JSON.stringify(ws.deserializeAttachment())));
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toContain(await sha256Hex(owner.token));
    expect(attachments[0]).not.toContain(owner.token);
    expect(attachments[0]).not.toContain(owner.cookieToken);
    sock.close();
  });

  it("logout closes that session's sockets in every tree, and only those", async () => {
    const owner = await signIn();
    const member = await signIn();
    const a = await createTree(owner);
    const b = await createTree(owner);
    await addMember(b, member, 'editor');
    const memberOwn = await createTree(member);
    const webA = await RawSocket.open(a, owner);
    const webB = await RawSocket.open(b, owner);
    const nativeA = await RawSocket.open(a, owner, { as: 'native' });
    const memberB = await RawSocket.open(b, member);
    const memberOwnSock = await RawSocket.open(memberOwn, member);
    for (const s of [webA, webB, nativeA, memberB, memberOwnSock]) await s.hello();

    (await call('authLogout', { auth: owner.web })).ok();

    await expectSignedOut(webA);
    await expectSignedOut(webB);
    await stillOpen(nativeA, owner.user.id);
    await stillOpen(memberB, member.user.id);
    await stillOpen(memberOwnSock, member.user.id);
    for (const s of [nativeA, memberB, memberOwnSock]) s.close();
  });

  it("logout-all closes every socket of the user in every tree they belong to", async () => {
    const owner = await signIn();
    const member = await signIn();
    const a = await createTree(owner);
    const b = await createTree(owner);
    await addMember(a, member, 'viewer');
    await addMember(b, member, 'editor');
    const sockets = [await RawSocket.open(a, member), await RawSocket.open(a, member, { as: 'native' }), await RawSocket.open(b, member)];
    const ownerSock = await RawSocket.open(a, owner);
    for (const s of [...sockets, ownerSock]) await s.hello();

    (await call('authLogoutAll', { auth: member.native })).ok();

    for (const s of sockets) await expectSignedOut(s);
    await stillOpen(ownerSock, owner.user.id);
    ownerSock.close();
    // A new sign-in connects again.
    const back = await signIn(member.email);
    const s2 = await RawSocket.open(b, back);
    await s2.hello();
    s2.close();
  });

  it('account deletion closes every socket of the account', async () => {
    const owner = await signIn();
    const member = await signIn();
    const a = await createTree(owner);
    await addMember(a, member, 'editor');
    const s = await RawSocket.open(a, member);
    await s.hello();
    (await call('deleteAccount', { auth: member.native })).ok();
    await s.next((m) => m.t === 'error');
    expect(s.closed ?? (await s.waitClosed())).toBeTruthy();
  });

  it('a socket whose session has expired is closed when it next sends or is sent something', async () => {
    const t0 = freezeTime(Date.UTC(2028, 1, 1, 12));
    const owner = await signIn();
    const member = await signIn();
    const id = await createTree(owner);
    await addMember(id, member, 'editor');
    const sending = await RawSocket.open(id, member);
    const receiving = await RawSocket.open(id, member, { as: 'native' });
    await sending.hello();
    await receiving.hello();
    freezeTime(t0 + SESSION_TTL_MS + 60_000);
    // The member's sessions have expired (never renewed); the owner signs in afresh.
    const ownerAgain = await signIn(owner.email);
    const op = rawOp({ type: 'settings.patch', patch: { name: 'Fictional renamed' } }, member.user.id);
    sending.send({ t: 'ops', ops: [op] });
    await expectSignedOut(sending);
    // The op was not processed.
    expect(sending.messages.some((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === op.opId)).toBe(false);
    // A commit by someone else reaches the other expired socket: it is closed instead of sent the op.
    const o = await RawSocket.open(id, ownerAgain);
    await o.hello();
    await stillOpen(o, owner.user.id);
    await expectSignedOut(receiving);
    expect(receiving.messages.some((m) => m.t === 'ops')).toBe(false);
    o.close();
  });

  it('a handshake authenticated just before logout that reaches the tree after the logout closed its sockets is closed too', async () => {
    const owner = await signIn();
    const member = await signIn();
    const id = await createTree(owner);
    await addMember(id, member, 'editor');
    const sid = await sha256Hex(member.cookieToken);
    const expiresAt = (await sessionRow(member.cookieToken))?.expires_at ?? 0;
    // The Worker authenticated the upgrade; logout then ended the session and closed its sockets
    // (none yet in this tree) before the Worker's request reached the TreeDO.
    (await call('authLogout', { auth: member.web })).ok();
    const late = RawSocket.fromResponse(
      await stubOf(id).fetch(DO_SYNC_URL, {
        headers: { Upgrade: 'websocket', [INTERNAL_USER_HEADER]: member.user.id, [INTERNAL_SESSION_HEADER]: sid, [INTERNAL_SESSION_EXPIRES_HEADER]: String(expiresAt) },
      }),
    );
    await expectSignedOut(late);
    expect(late.messages.some((m) => m.t === 'welcome' || m.t === 'snapshot')).toBe(false);
    // A live session still connects the same way.
    const native = await sessionRow(member.token);
    const ok = RawSocket.fromResponse(
      await stubOf(id).fetch(DO_SYNC_URL, {
        headers: { Upgrade: 'websocket', [INTERNAL_USER_HEADER]: member.user.id, [INTERNAL_SESSION_HEADER]: native?.id ?? '', [INTERNAL_SESSION_EXPIRES_HEADER]: String(native?.expires_at ?? 0) },
      }),
    );
    await ok.hello();
    await stillOpen(ok, member.user.id);
    ok.close();
  });

  it('the alarm closes sockets whose session ended in D1 (deleted or expired)', async () => {
    const owner = await signIn();
    const member = await signIn();
    const id = await createTree(owner);
    await addMember(id, member, 'editor');
    const gone = await RawSocket.open(id, member);
    const kept = await RawSocket.open(id, member, { as: 'native' });
    await gone.hello();
    await kept.hello();
    // The session ends without the tree being told (e.g. the memberships mirror had not caught up).
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256Hex(member.cookieToken)).run();
    await runDurableObjectAlarm(stubOf(id));
    await expectSignedOut(gone);
    await stillOpen(kept, member.user.id);
    kept.close();
  });
});
