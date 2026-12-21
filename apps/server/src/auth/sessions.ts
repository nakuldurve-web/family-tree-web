/**
 * Sessions: an opaque 32-byte token (URL-safe base64) that only the client
 * holds; D1 keeps its SHA-256 as the session id. Web clients carry it in the
 * cookie SESSION_COOKIE_NAME, native apps as `Authorization: Bearer <token>`
 * (see SESSION_COOKIE_NAME in @ft/api-contract for the transport rules).
 *
 * Lifetime: SESSION_TTL_MS, renewed while in use, but never past
 * SESSION_MAX_AGE_MS after the sign-in (created_at). A session's id also
 * names the sync sockets it opened (TreeDO attachments), so ending a session
 * (logout, logout-all, expiry, account deletion) closes them too
 * (closeSessionSockets).
 */
import { SESSION_COOKIE_NAME, SessionTokenSchema } from '@ft/api-contract';
import type { AppContext } from '../env';
import { ApiError } from '../http/errors';
import { userFromRow, type UserRecord, type UserRow } from '../db/users';
import { randomToken, sha256Hex } from './crypto';
import { LAST_SEEN_RESOLUTION_MS, SESSION_MAX_AGE_MS, SESSION_RENEW_BELOW_MS, SESSION_TTL_MS } from './policy';

export interface SessionInfo {
  /** SHA-256 of the token (hex). */
  id: string;
  expiresAt: number;
  /** When it was created (the sign-in): it ends SESSION_MAX_AGE_MS later at the latest. */
  createdAt: number;
  /** How the request presented it. */
  via: 'cookie' | 'bearer';
}

/** The authenticated caller. */
export interface Auth {
  user: UserRecord;
  session: SessionInfo;
}

/** Credentials a request presents; `token` is null when present but malformed. */
export interface Credentials {
  via: 'cookie' | 'bearer';
  token: string | null;
}

const MAX_USER_AGENT = 256;
const COOKIE_ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Lax';

/** The Set-Cookie value for a session token, living `maxAgeMs` (default: a full lifetime). */
export function sessionCookie(token: string, maxAgeMs: number = SESSION_TTL_MS): string {
  return `${SESSION_COOKIE_NAME}=${token}; Max-Age=${Math.max(0, Math.floor(maxAgeMs / 1000))}; ${COOKIE_ATTRIBUTES}`;
}

/** The latest a session created at `createdAt` may expire. */
export function sessionDeadline(createdAt: number): number {
  return createdAt + SESSION_MAX_AGE_MS;
}

/** The Set-Cookie value that removes the session cookie. */
export function clearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Max-Age=0; ${COOKIE_ATTRIBUTES}`;
}

function cookieValue(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq >= 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

function validToken(t: string | undefined): string | null {
  return t !== undefined && SessionTokenSchema.safeParse(t).success ? t : null;
}

/**
 * What the request presents. An Authorization header decides alone (its
 * scheme must be Bearer); otherwise the session cookie, if any.
 */
export function readCredentials(req: Request): Credentials | null {
  const authz = req.headers.get('Authorization');
  if (authz !== null) {
    const m = /^Bearer +(\S+) *$/i.exec(authz);
    return { via: 'bearer', token: validToken(m?.[1]) };
  }
  const cookie = cookieValue(req.headers.get('Cookie'), SESSION_COOKIE_NAME);
  if (cookie === undefined) return null;
  return { via: 'cookie', token: validToken(cookie) };
}

/** True when the request carries a session cookie (valid or not). */
export function hasSessionCookie(req: Request): boolean {
  return cookieValue(req.headers.get('Cookie'), SESSION_COOKIE_NAME) !== undefined;
}

interface SessionRow extends UserRow {
  session_id: string;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
}

/**
 * Looks a token up. Expired sessions (past expires_at, or SESSION_MAX_AGE_MS
 * after their sign-in) and sessions of deleted accounts do not authenticate.
 * Extends the session to a full lifetime, capped at its absolute deadline,
 * when less than half is left (`renewed`, only when that moves the expiry),
 * and records last_seen_at at most hourly.
 */
export async function authenticate(db: D1Database, token: string, via: Credentials['via'], now: number): Promise<{ auth: Auth; renewed: boolean } | null> {
  const id = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.created_at, s.expires_at, s.last_seen_at, u.id, u.email, u.display_name, u.locale, u.country
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ?1 AND s.expires_at > ?2 AND s.created_at > ?3 AND u.deleted_at IS NULL`,
    )
    .bind(id, now, now - SESSION_MAX_AGE_MS)
    .first<SessionRow>();
  if (!row) return null;
  const deadline = sessionDeadline(row.created_at);
  let expiresAt = Math.min(row.expires_at, deadline);
  let renewed = false;
  const extended = Math.min(now + SESSION_TTL_MS, deadline);
  if (expiresAt - now < SESSION_RENEW_BELOW_MS && extended > expiresAt) {
    expiresAt = extended;
    renewed = true;
    await db.prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE id = ?').bind(expiresAt, now, id).run();
  } else if (now - row.last_seen_at >= LAST_SEEN_RESOLUTION_MS) {
    await db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').bind(now, id).run();
  }
  return { auth: { user: userFromRow(row), session: { id, expiresAt, createdAt: row.created_at, via } }, renewed };
}

/** Starts a session; returns the token (give it to the client, never store it). */
export async function createSession(db: D1Database, userId: string, now: number, userAgent: string | null): Promise<{ token: string; id: string; expiresAt: number }> {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const expiresAt = now + SESSION_TTL_MS;
  await db
    .prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, userId, now, expiresAt, now, userAgent ? userAgent.slice(0, MAX_USER_AGENT) : null)
    .run();
  return { token, id, expiresAt };
}

export async function deleteSession(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
}

/** Ends every session of a user; returns how many there were. */
export async function deleteUserSessions(db: D1Database, userId: string): Promise<number> {
  const r = await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  return r.meta.changes ?? 0;
}

/**
 * Resolves the caller of a request. With `required`, a missing or unusable
 * session is 'unauthorized' (and a bad cookie is cleared); otherwise it is
 * null. A renewed cookie session gets its cookie re-sent.
 */
export async function resolveAuth(c: AppContext, now: number, required: boolean): Promise<Auth | null> {
  const creds = readCredentials(c.req.raw);
  const result = creds?.token ? await authenticate(c.env.DB, creds.token, creds.via, now) : null;
  if (!result || !creds?.token) {
    if (!required) return null;
    throw new ApiError('unauthorized', 'sign in first (no session, or it has expired)', creds?.via === 'cookie' ? { headers: { 'Set-Cookie': clearSessionCookie() } } : {});
  }
  if (result.renewed && creds.via === 'cookie') c.header('Set-Cookie', sessionCookie(creds.token, result.auth.session.expiresAt - now));
  return result.auth;
}
