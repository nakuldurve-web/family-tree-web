/**
 * The sync endpoint (SYNC_PATH, `GET /trees/:id/sync` with Upgrade: websocket;
 * see @ft/api-contract sync-endpoint.ts for the handshake rules).
 *
 * Checks, in order: a WebSocket upgrade with well-formed subprotocols (400);
 * an Origin, when sent, from the web app or this Worker (403: cross-site
 * WebSocket hijacking); credentials - a bearer subprotocol, else an
 * Authorization header, else the session cookie, which needs an Origin (403) -
 * that authenticate (401); a tree that exists and is not deleted (404). The
 * TreeDO then refuses non-members with the same 404. The request to the
 * TreeDO is built from scratch: only Upgrade, the authenticated user id
 * (INTERNAL_USER_HEADER), and the session's id and expiry reach it, never a client's headers. A token is never
 * read from the URL, and never echoed: the response selects SYNC_PROTOCOL
 * when it was offered and no subprotocol otherwise.
 */
import { parseSyncProtocols, SYNC_PROTOCOL, TreeParamsSchema } from '@ft/api-contract';
import type { Hono } from 'hono';
import { authenticate, clearSessionCookie, readCredentials, sessionCookie, type Credentials } from './auth/sessions';
import type { AppContext, AppEnv } from './env';
import { ApiError } from './http/errors';
import { isTrustedOrigin } from './http/security';
import { treeNotFound, treeStub } from './trees';
import { DO_SYNC_URL, INTERNAL_SESSION_EXPIRES_HEADER, INTERNAL_SESSION_HEADER, INTERNAL_USER_HEADER } from './tree/types';

export async function handleSync(c: AppContext): Promise<Response> {
  const req = c.req.raw;
  if (req.headers.get('Upgrade')?.trim().toLowerCase() !== 'websocket') {
    throw new ApiError('bad-request', 'expected a WebSocket upgrade (Upgrade: websocket)');
  }
  const protocols = parseSyncProtocols(req.headers.get('Sec-WebSocket-Protocol'));
  if (!protocols.ok) throw new ApiError('bad-request', protocols.message);

  const origin = req.headers.get('Origin');
  if (origin !== null && !isTrustedOrigin(origin, req.url, c.env)) throw new ApiError('forbidden', 'cross-site WebSocket handshakes are refused');

  const creds: Credentials | null = protocols.bearer !== null ? { via: 'bearer', token: protocols.bearer } : readCredentials(req);
  if (creds?.via === 'cookie' && origin === null) throw new ApiError('forbidden', 'a handshake with the session cookie must send an Origin header');
  const now = Date.now();
  const result = creds?.token ? await authenticate(c.env.DB, creds.token, creds.via, now) : null;
  if (!result || !creds?.token) {
    throw new ApiError('unauthorized', 'sign in first (no session, or it has expired)', creds?.via === 'cookie' ? { headers: { 'Set-Cookie': clearSessionCookie() } } : {});
  }

  const params = TreeParamsSchema.safeParse({ id: c.req.param('id') });
  if (!params.success) throw ApiError.validation(params.error, 'path parameters do not match the schema');
  const treeId = params.data.id;
  const row = await c.env.DB.prepare("SELECT 1 AS found FROM trees WHERE id = ? AND status <> 'deleted'").bind(treeId).first();
  if (!row) throw treeNotFound();

  const res = await treeStub(c.env, treeId).fetch(
    new Request(DO_SYNC_URL, {
      headers: {
        Upgrade: 'websocket',
        [INTERNAL_USER_HEADER]: result.auth.user.id,
        [INTERNAL_SESSION_HEADER]: result.auth.session.id,
        [INTERNAL_SESSION_EXPIRES_HEADER]: String(result.auth.session.expiresAt),
      },
    }),
  );
  if (res.status !== 101 || !res.webSocket) return res;
  const headers = new Headers();
  if (protocols.offered) headers.set('Sec-WebSocket-Protocol', SYNC_PROTOCOL);
  if (result.renewed && creds.via === 'cookie') headers.set('Set-Cookie', sessionCookie(creds.token, result.auth.session.expiresAt - now));
  return new Response(null, { status: 101, webSocket: res.webSocket, headers });
}

export function registerSyncRoute(app: Hono<AppEnv>): void {
  app.get('/trees/:id/sync', handleSync);
}
