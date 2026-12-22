/**
 * "Sign in with Google": OpenID Connect, authorization code flow with PKCE
 * (S256) and a nonce. Two plain browser routes (not JSON; see GOOGLE_START_PATH
 * in @ft/api-contract):
 *
 * - GET /auth/google/start?next=<app path>: makes a state, a PKCE verifier and
 *   a nonce, keeps them in a short-lived signed cookie (GOOGLE_STATE_COOKIE) and
 *   redirects to Google.
 * - GET /auth/google/callback: checks the state against the cookie, exchanges
 *   the code (with the verifier) at Google's token endpoint, checks the ID
 *   token's claims, finds or creates the account, starts a session (cookie) and
 *   sends the browser on to `next`.
 *
 * Failures redirect to "/?signin-error=<code>" (GOOGLE_SIGNIN_ERRORS). The state
 * cookie is cleared on every outcome. Nothing is logged about the person, the
 * code or the tokens.
 *
 * Configuration: the optional secrets GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET
 * (an OAuth client of type "Web application" whose authorized redirect URI is
 * APP_ORIGIN + GOOGLE_CALLBACK_PATH). Without both, the routes redirect with
 * 'unavailable' and GET /auth/methods reports google: false.
 */
import type { Hono } from 'hono';
import { EmailSchema, GOOGLE_CALLBACK_PATH, GOOGLE_START_PATH, ProfileNameSchema, type GoogleSignInError } from '@ft/api-contract';
import { appOrigin, sessionSecret } from '../config';
import { findOrCreateUser, type UserRecord, type UserRow, USER_COLUMNS, userFromRow } from '../db/users';
import type { AppContext, AppEnv, Env } from '../env';
import { internalError } from '../http/errors';
import { escapeHtml, LANDING_CSP } from '../invites';
import { base64url, hmacSha256Hex, randomToken, timingSafeEqual } from './crypto';
import { preferredLocale, requestCountry } from './locale';
import { googlePictureUrl } from './google-photo';
import { RATE_LIMITS } from './policy';
import { enforceRateLimits, ipBucket } from './rate-limit';
import { replacePreviousBrowserSession } from './session-sockets';
import { authenticate, createSession, readCredentials, sessionCookie } from './sessions';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
/** The issuers Google's ID tokens may name (OpenID Connect discovery lists the first; the second is also used). */
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
export const GOOGLE_SCOPE = 'openid email profile';

/** The state cookie: host-only (`__Host-`), so no subdomain can set or read it. */
export const GOOGLE_STATE_COOKIE = '__Host-ft_google';
/** How long a started sign-in may take at Google. */
export const GOOGLE_STATE_TTL_MS = 10 * 60_000;
const STATE_COOKIE_ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Lax';
/** Clock leeway for the ID token's expiry. */
const EXP_LEEWAY_MS = 60_000;
/** Longest `next` kept. */
const MAX_NEXT_LENGTH = 512;
/** How long the token exchange may take. */
const TOKEN_TIMEOUT_MS = 10_000;

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
}

/** Google sign-in's configuration, or null when either secret is unset or blank. */
export function googleConfig(env: Pick<Env, 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>): GoogleConfig | null {
  const clientId = typeof env.GOOGLE_CLIENT_ID === 'string' ? env.GOOGLE_CLIENT_ID.trim() : '';
  const clientSecret = typeof env.GOOGLE_CLIENT_SECRET === 'string' ? env.GOOGLE_CLIENT_SECRET.trim() : '';
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/**
 * A same-origin path to return to after sign-in, or "/". It must start with a
 * single "/" (so "//host" and "/\host", which browsers read as another host,
 * are refused) and use only URL characters without quotes, spaces, control
 * characters or backslashes.
 */
export function safeNext(next: string | null | undefined): string {
  if (typeof next !== 'string' || next.length > MAX_NEXT_LENGTH) return '/';
  return /^\/(?![/\\])[A-Za-z0-9\-._~!$&()*+,;=:@%/?#]*$/.test(next) ? next : '/';
}

/** The redirect URI registered with Google: always on APP_ORIGIN (in local dev the web app's dev server proxies to the Worker). */
export function googleRedirectUri(env: Pick<Env, 'APP_ORIGIN'>): string {
  return `${appOrigin(env)}${GOOGLE_CALLBACK_PATH}`;
}

// ───────────── state cookie ─────────────

interface StatePayload {
  /** state */
  s: string;
  /** PKCE code verifier */
  v: string;
  /** nonce */
  n: string;
  /** next */
  x: string;
  /** expiry (epoch ms) */
  e: number;
}

const encoder = new TextEncoder();

function b64urlEncodeText(s: string): string {
  return base64url(encoder.encode(s));
}

function b64urlDecodeText(s: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
  } catch {
    return null;
  }
}

function stateMac(secret: string, payload: string): Promise<string> {
  return hmacSha256Hex(secret, `google-state|${payload}`);
}

async function encodeState(secret: string, p: StatePayload): Promise<string> {
  const payload = b64urlEncodeText(JSON.stringify(p));
  return `${payload}.${await stateMac(secret, payload)}`;
}

/** The cookie's payload when its signature is right and it has not expired, else null. */
async function decodeState(secret: string, value: string | undefined, now: number): Promise<StatePayload | null> {
  if (!value) return null;
  const dot = value.indexOf('.');
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  if (!timingSafeEqual(encoder.encode(mac), encoder.encode(await stateMac(secret, payload)))) return null;
  const json = b64urlDecodeText(payload);
  if (json === null) return null;
  let p: unknown;
  try {
    p = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof p !== 'object' || p === null) return null;
  const { s, v, n, x, e } = p as Record<string, unknown>;
  if (typeof s !== 'string' || typeof v !== 'string' || typeof n !== 'string' || typeof x !== 'string' || typeof e !== 'number') return null;
  if (e <= now) return null;
  return { s, v, n, x, e };
}

function stateCookie(value: string): string {
  return `${GOOGLE_STATE_COOKIE}=${value}; Max-Age=${Math.floor(GOOGLE_STATE_TTL_MS / 1000)}; ${STATE_COOKIE_ATTRIBUTES}`;
}

function clearStateCookie(): string {
  return `${GOOGLE_STATE_COOKIE}=; Max-Age=0; ${STATE_COOKIE_ATTRIBUTES}`;
}

function cookieValue(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq >= 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
}

// ───────────── ID token ─────────────

/** The checked claims of an ID token. */
export interface GoogleIdentity {
  sub: string;
  /** Normalised (trimmed, lower-case). */
  email: string;
  name: string | undefined;
  /** Address of the profile picture (auth/google-photo.ts), null when there is no usable one. */
  picture: string | null;
}

class SignInFailure extends Error {
  constructor(
    readonly code: GoogleSignInError,
    /** What went wrong, for the log (never personal data or tokens). */
    readonly reason: string,
  ) {
    super(reason);
  }
}

/**
 * Checks an ID token's claims (OpenID Connect Core 3.1.3.7).
 *
 * The signature is NOT verified: the token was received directly from Google's
 * token endpoint over TLS, in exchange for the code and our client secret, so
 * TLS server validation authenticates the issuer, which Core 3.1.3.7 (6)
 * allows in place of checking the token's signature. Never use this for an ID
 * token obtained any other way (from the browser, say).
 */
export function checkIdToken(idToken: unknown, clientId: string, nonce: string, now: number): GoogleIdentity {
  if (typeof idToken !== 'string') throw new SignInFailure('failed', 'no id_token');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new SignInFailure('failed', 'malformed id_token');
  const json = b64urlDecodeText(parts[1] as string);
  let claims: Record<string, unknown>;
  try {
    const parsed: unknown = json === null ? null : JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
    claims = parsed as Record<string, unknown>;
  } catch {
    throw new SignInFailure('failed', 'unreadable id_token');
  }
  if (typeof claims.iss !== 'string' || !GOOGLE_ISSUERS.has(claims.iss)) throw new SignInFailure('failed', 'id_token issuer');
  const aud = claims.aud;
  const audOk = aud === clientId || (Array.isArray(aud) && aud.includes(clientId) && claims.azp === clientId);
  if (!audOk) throw new SignInFailure('failed', 'id_token audience');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 + EXP_LEEWAY_MS <= now) throw new SignInFailure('failed', 'id_token expired');
  if (typeof claims.nonce !== 'string' || !timingSafeEqual(encoder.encode(claims.nonce), encoder.encode(nonce))) throw new SignInFailure('failed', 'id_token nonce');
  if (typeof claims.sub !== 'string' || claims.sub.length === 0 || claims.sub.length > 255) throw new SignInFailure('failed', 'id_token subject');
  if (typeof claims.email !== 'string') throw new SignInFailure('failed', 'id_token has no email');
  if (claims.email_verified !== true) throw new SignInFailure('unverified-email', 'email not verified by Google');
  const email = EmailSchema.safeParse(claims.email);
  if (!email.success) throw new SignInFailure('failed', 'id_token email unusable');
  const name = ProfileNameSchema.safeParse(claims.name);
  return { sub: claims.sub, email: email.data, name: name.success ? name.data : undefined, picture: googlePictureUrl(claims.picture) };
}

/** Exchanges the authorization code at Google's token endpoint and returns the ID token. */
async function exchangeCode(config: GoogleConfig, code: string, verifier: string, redirectUri: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }).toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch (err) {
    throw new SignInFailure('failed', `token request failed (${err instanceof Error ? err.name : 'error'})`);
  }
  if (!res.ok) {
    // The body names the OAuth error (e.g. invalid_grant); it is not logged, to keep it simple to audit.
    await res.body?.cancel();
    throw new SignInFailure('failed', `token endpoint answered ${res.status}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new SignInFailure('failed', 'token response is not JSON');
  }
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>).id_token : undefined;
}

// ───────────── accounts ─────────────

async function userByIdentity(db: D1Database, sub: string): Promise<UserRecord | null> {
  const cols = USER_COLUMNS.split(', ')
    .map((c) => `u.${c}`)
    .join(', ');
  const row = await db
    .prepare(`SELECT ${cols} FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = 'google' AND i.subject = ? AND u.deleted_at IS NULL`)
    .bind(sub)
    .first<UserRow>();
  return row ? userFromRow(row) : null;
}

/**
 * The account a Google identity signs in to. A known identity (provider,
 * subject) signs in to its account even if its Google address changed since.
 * Otherwise the live account with the verified address is used, or created
 * (named from the Google profile when the name is usable), and the identity is
 * linked to it. The identity row keeps the latest address and profile picture.
 */
async function accountFor(env: Env, identity: GoogleIdentity, req: Request, now: number): Promise<UserRecord> {
  const db = env.DB;
  const known = await userByIdentity(db, identity.sub);
  if (known) {
    await db
      .prepare("UPDATE user_identities SET email = ?1, picture_url = ?2 WHERE provider = 'google' AND subject = ?3 AND (email IS NOT ?1 OR picture_url IS NOT ?2)")
      .bind(identity.email, identity.picture, identity.sub)
      .run();
    return known;
  }
  const { user } = await findOrCreateUser(
    db,
    identity.email,
    { locale: preferredLocale(req.headers.get('Accept-Language')), country: requestCountry(req), ...(identity.name !== undefined ? { displayName: identity.name } : {}) },
    now,
  );
  // A row left pointing at a deleted account (deletion removes them, so only if that was
  // interrupted) is taken over; a concurrent first sign-in's row wins (re-read below).
  await db
    .prepare(
      `INSERT INTO user_identities (provider, subject, user_id, email, picture_url, created_at) VALUES ('google', ?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (provider, subject) DO UPDATE SET user_id = excluded.user_id, email = excluded.email, picture_url = excluded.picture_url, created_at = excluded.created_at
       WHERE user_identities.user_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL)`,
    )
    .bind(identity.sub, user.id, identity.email, identity.picture, now)
    .run();
  const linked = await userByIdentity(db, identity.sub);
  if (!linked) throw new Error('could not link the Google identity');
  if (linked.id === user.id) {
    await db.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, NULL, 'identity.linked', ?)").bind(now, user.id, JSON.stringify({ provider: 'google' })).run();
  }
  return linked;
}

// ───────────── responses ─────────────

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers });
}

function errorRedirect(code: GoogleSignInError): Response {
  return redirect(`/?signin-error=${code}`, [clearStateCookie()]);
}

const PAGE_STYLE = 'body{font-family:system-ui,sans-serif;margin:0;padding:2rem 1rem;background:#f7f5f0;color:#222}main{max-width:32rem;margin:0 auto;background:#fff;padding:2rem;border-radius:12px}a{color:#2f5d50}';

/**
 * The signed-in answer: a tiny page that moves on to `next` at once (meta
 * refresh; no script, strict CSP) instead of a 302. The browser arrives here
 * from Google, and some browsers treat cookies set during a cross-site redirect
 * chain inconsistently; a page that loads on our own origin first and then
 * navigates is reliably same-site, so the new session cookie goes along.
 */
function signedInPage(next: string, cookies: string[]): Response {
  const url = escapeHtml(next);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta http-equiv="refresh" content="0;url=${url}">
<title>Signed in</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
<h1>You are signed in</h1>
<p><a href="${url}">Continue</a></p>
</main>
</body>
</html>
`;
  const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': LANDING_CSP, 'X-Robots-Tag': 'noindex' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(html, { status: 200, headers });
}

// ───────────── routes ─────────────

async function handleStart(c: AppContext): Promise<Response> {
  const unavailable = () => redirect('/?signin-error=unavailable', []);
  const config = googleConfig(c.env);
  if (!config) return unavailable();
  let secret: string;
  try {
    secret = sessionSecret(c.env);
  } catch {
    return unavailable();
  }
  const now = Date.now();
  const state: StatePayload = { s: randomToken(32), v: randomToken(32), n: randomToken(32), x: safeNext(c.req.query('next')), e: now + GOOGLE_STATE_TTL_MS };
  const auth = new URL(GOOGLE_AUTH_URL);
  auth.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: googleRedirectUri(c.env),
    response_type: 'code',
    scope: GOOGLE_SCOPE,
    state: state.s,
    nonce: state.n,
    code_challenge: await pkceChallenge(state.v),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  return redirect(auth.toString(), [stateCookie(await encodeState(secret, state))]);
}

async function handleCallback(c: AppContext): Promise<Response> {
  const env = c.env;
  const config = googleConfig(env);
  if (!config) return errorRedirect('unavailable');
  let secret: string;
  try {
    secret = sessionSecret(env);
  } catch {
    return errorRedirect('unavailable');
  }
  const now = Date.now();
  const req = c.req.raw;
  try {
    await enforceRateLimits(env.DB, secret, [{ rule: RATE_LIMITS.googleCallbackPerIp, subject: ipBucket(c.req.header('CF-Connecting-IP')?.trim() ?? '') }], now);
  } catch {
    return errorRedirect('failed');
  }

  const url = new URL(req.url);
  const error = url.searchParams.get('error');
  if (error !== null) return errorRedirect(error === 'access_denied' ? 'cancelled' : 'failed');

  const saved = await decodeState(secret, cookieValue(req.headers.get('Cookie'), GOOGLE_STATE_COOKIE), now);
  const state = url.searchParams.get('state');
  if (!saved || state === null || !timingSafeEqual(encoder.encode(state), encoder.encode(saved.s))) return errorRedirect('state');
  const code = url.searchParams.get('code');
  if (!code || code.length > 2048) return errorRedirect('failed');

  try {
    const identity = checkIdToken(await exchangeCode(config, code, saved.v, googleRedirectUri(env)), config.clientId, saved.n, now);
    const user = await accountFor(env, identity, req, now);

    // The browser's previous session (if any) is replaced, as with an email sign-in.
    const creds = readCredentials(req);
    const previous = creds?.via === 'cookie' && creds.token ? await authenticate(env.DB, creds.token, 'cookie', now) : null;
    await replacePreviousBrowserSession(env, previous ? { userId: previous.auth.user.id, sessionId: previous.auth.session.id, via: 'cookie' } : null);

    const session = await createSession(env.DB, user.id, now, req.headers.get('User-Agent'));
    return signedInPage(safeNext(saved.x), [clearStateCookie(), sessionCookie(session.token)]);
  } catch (err) {
    if (err instanceof SignInFailure) {
      console.warn(`[google] sign-in refused: ${err.reason}`);
      return errorRedirect(err.code);
    }
    internalError(err, 'GET /auth/google/callback');
    return errorRedirect('failed');
  }
}

/** Registers GOOGLE_START_PATH and GOOGLE_CALLBACK_PATH (before the contract dispatcher). */
export function registerGoogleRoutes(app: Hono<AppEnv>): void {
  app.get(GOOGLE_START_PATH, handleStart);
  app.get(GOOGLE_CALLBACK_PATH, handleCallback);
}
