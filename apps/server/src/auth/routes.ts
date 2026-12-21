/** authEmailStart, authEmailVerify, authLogout, authLogoutAll. */
import { CLIENT_KIND_HEADER, NATIVE_CLIENT_KIND } from '@ft/api-contract';
import { sessionSecret } from '../config';
import { findOrCreateUser, meUser } from '../db/users';
import { createEmailSender, signInCodeEmail } from '../email';
import { ApiError } from '../http/errors';
import type { ApiRouter } from '../http/router';
import { consumeCode, issueCode } from './email-codes';
import { preferredLocale } from './locale';
import { RATE_LIMITS } from './policy';
import { enforceRateLimits, ipBucket } from './rate-limit';
import { closeSessionSockets } from './session-sockets';
import { clearSessionCookie, createSession, deleteSession, deleteUserSessions, sessionCookie } from './sessions';

/** The two-letter country Cloudflare derived from the client address, if usable. */
function requestCountry(req: Request): string | null {
  const cf = (req as Request & { cf?: { country?: unknown } }).cf;
  const country = cf?.country;
  // XX: unknown; T1: Tor.
  return typeof country === 'string' && /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'T1' ? country : null;
}

/**
 * A native app asks for the token in the body with CLIENT_KIND_HEADER and sends
 * no Origin. Anything with an Origin header is a browser and gets the cookie.
 */
function wantsBearerToken(req: Request): boolean {
  return req.headers.get(CLIENT_KIND_HEADER)?.trim().toLowerCase() === NATIVE_CLIENT_KIND && !req.headers.has('Origin');
}

export function registerAuthRoutes(api: ApiRouter): void {
  /**
   * Always { ok: true } for a well-formed address (unless rate-limited or email
   * is down): no account lookup happens, so the answer and the email are the
   * same whether or not an account exists.
   */
  api.on('authEmailStart', async ({ env, body, ip, now, req }) => {
    const secret = sessionSecret(env);
    await enforceRateLimits(
      env.DB,
      secret,
      [
        { rule: RATE_LIMITS.startPerEmail, subject: body.email },
        { rule: RATE_LIMITS.startPerIp, subject: ipBucket(ip) },
      ],
      now,
    );
    const sender = createEmailSender(env, req.url);
    const code = await issueCode(env.DB, secret, body.email, now);
    await sender.send({ to: body.email, ...signInCodeEmail(code) });
    return { ok: true as const };
  });

  api.on('authEmailVerify', async ({ c, env, body, ip, now, req, auth }) => {
    const secret = sessionSecret(env);
    await enforceRateLimits(
      env.DB,
      secret,
      [
        { rule: RATE_LIMITS.verifyPerEmail, subject: body.email },
        { rule: RATE_LIMITS.verifyPerEmailDaily, subject: body.email },
        { rule: RATE_LIMITS.verifyPerIp, subject: ipBucket(ip) },
      ],
      now,
    );
    if (!(await consumeCode(env.DB, secret, body.email, body.code, now))) {
      throw new ApiError('invalid-code', 'the code is wrong or has expired; ask for a new one if needed');
    }
    const { user } = await findOrCreateUser(
      env.DB,
      body.email,
      { locale: preferredLocale(req.headers.get('Accept-Language')), country: requestCountry(req), ...(body.displayName !== undefined ? { displayName: body.displayName } : {}) },
      now,
    );
    // The browser's previous session (if any) is replaced, not left behind (nor its sockets).
    if (auth?.session.via === 'cookie') {
      await deleteSession(env.DB, auth.session.id);
      await closeSessionSockets(env, auth.user.id, [auth.session.id]);
    }
    const session = await createSession(env.DB, user.id, now, req.headers.get('User-Agent'));
    if (wantsBearerToken(req)) return { user: meUser(user), session: { token: session.token, expiresAt: session.expiresAt } };
    c.header('Set-Cookie', sessionCookie(session.token));
    return { user: meUser(user) };
  });

  /** Ends this session and closes the sync sockets it opened, in every tree. */
  api.on('authLogout', async ({ c, env, auth }) => {
    await deleteSession(env.DB, auth.session.id);
    await closeSessionSockets(env, auth.user.id, [auth.session.id]);
    if (auth.session.via === 'cookie') c.header('Set-Cookie', clearSessionCookie());
    return { ok: true as const };
  });

  /** "Sign out everywhere": ends every session of the user and closes all their sync sockets. */
  api.on('authLogoutAll', async ({ c, env, auth, now }) => {
    const ended = await deleteUserSessions(env.DB, auth.user.id);
    await closeSessionSockets(env, auth.user.id, null);
    await env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, NULL, 'sessions.ended', ?)")
      .bind(now, auth.user.id, JSON.stringify({ sessions: ended }))
      .run();
    if (auth.session.via === 'cookie') c.header('Set-Cookie', clearSessionCookie());
    return { ok: true as const };
  });
}
