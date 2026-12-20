/**
 * The tree sync endpoint: a WebSocket at SYNC_PATH carrying the protocol in
 * messages.ts. It is not in the REST route table (it has no JSON body or
 * response), so servers serve it before their contract dispatcher.
 *
 * Handshake: `GET /trees/:id/sync` with `Upgrade: websocket`.
 * - Authentication, never in the URL (URLs end up in logs and histories):
 *   - browsers: the session cookie (SESSION_COOKIE_NAME), sent automatically;
 *   - native apps: the bearer token as a WebSocket subprotocol, offering
 *     `syncProtocols(token)` = [SYNC_PROTOCOL, "ft.bearer.<token>"]. The server
 *     selects SYNC_PROTOCOL and never echoes the token back. Clients that can
 *     set headers may send `Authorization: Bearer <token>` instead (it wins
 *     over a cookie, as on REST routes; a bearer subprotocol wins over both).
 * - Clients should offer SYNC_PROTOCOL; it is required alongside a bearer
 *   subprotocol (otherwise the server could only select the token). The server
 *   selects SYNC_PROTOCOL whenever it is offered and no subprotocol otherwise.
 * - Cross-site WebSocket hijacking: a handshake with an Origin header (every
 *   browser sends one) must come from the web app's origin (or the API's own);
 *   any other Origin is refused. A cookie-authenticated handshake must carry an
 *   Origin. Requests without Origin (native apps) must use a bearer token.
 * - Refusals before the upgrade are REST error bodies (API_ERROR_STATUS):
 *   400 'bad-request' (not a WebSocket upgrade, malformed subprotocols),
 *   401 'unauthorized', 403 'forbidden' (foreign Origin), 404 'not-found' (no
 *   such tree, a deleted tree, or not a member: the three are indistinguishable,
 *   so tree ids cannot be probed), 503 'unavailable'.
 * - After the upgrade the server closes the socket after an `error` frame with
 *   the close code SYNC_CLOSE_CODES[code] and the code as the close reason.
 * - Keep-alive: clients send `{"t":"ping"}` (exactly that text, as
 *   JSON.stringify gives it) and get `{"t":"pong"}`; servers may answer pings
 *   without waking the tree (Durable Object auto-response), so the reply can
 *   arrive before frames sent earlier by the tree.
 */
import { buildPath, SessionTokenSchema } from './rest';
import type { WsErrorCode } from './messages';

export const SYNC_PATH = '/trees/:id/sync';

/** The subprotocol a sync client offers and the server selects. */
export const SYNC_PROTOCOL = 'ft.sync';

/** Prefix of the subprotocol that carries a native client's bearer token: "ft.bearer.<token>". */
export const SYNC_BEARER_PROTOCOL_PREFIX = 'ft.bearer.';

/** The exact keep-alive frames (servers may auto-respond to the ping text without parsing it). */
export const SYNC_PING_TEXT = '{"t":"ping"}';
export const SYNC_PONG_TEXT = '{"t":"pong"}';

/** Longest Sec-WebSocket-Protocol value a server parses. */
export const MAX_SYNC_PROTOCOLS_HEADER = 2048;

/** The path of a tree's sync endpoint. */
export function syncPath(treeId: string): string {
  return buildPath(SYNC_PATH, { id: treeId });
}

/** Subprotocols a client offers: SYNC_PROTOCOL, plus the bearer token for native clients. */
export function syncProtocols(token?: string): string[] {
  if (token === undefined) return [SYNC_PROTOCOL];
  if (!SessionTokenSchema.safeParse(token).success) throw new Error('not a session token');
  return [SYNC_PROTOCOL, `${SYNC_BEARER_PROTOCOL_PREFIX}${token}`];
}

export type SyncProtocolsResult =
  /** `offered`: the client offered SYNC_PROTOCOL; `bearer`: the token from a bearer subprotocol. */
  | { ok: true; offered: boolean; bearer: string | null }
  | { ok: false; message: string };

/** RFC 7230 token characters (what a subprotocol may consist of). */
const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Parses a Sec-WebSocket-Protocol request header (a comma-separated list, as
 * the Fetch API joins repeated headers). Unknown subprotocols are ignored.
 * Errors never echo the offered values.
 */
export function parseSyncProtocols(header: string | null | undefined): SyncProtocolsResult {
  if (header === null || header === undefined || header.trim() === '') return { ok: true, offered: false, bearer: null };
  if (header.length > MAX_SYNC_PROTOCOLS_HEADER) return { ok: false, message: 'Sec-WebSocket-Protocol is too long' };
  let offered = false;
  let bearer: string | null = null;
  for (const raw of header.split(',')) {
    const p = raw.trim();
    if (!TOKEN_RE.test(p)) return { ok: false, message: 'Sec-WebSocket-Protocol must be a comma-separated list of tokens' };
    if (p === SYNC_PROTOCOL) offered = true;
    else if (p.startsWith(SYNC_BEARER_PROTOCOL_PREFIX)) {
      if (bearer !== null) return { ok: false, message: 'more than one bearer subprotocol' };
      const token = p.slice(SYNC_BEARER_PROTOCOL_PREFIX.length);
      if (!SessionTokenSchema.safeParse(token).success) return { ok: false, message: 'the bearer subprotocol does not carry a valid session token' };
      bearer = token;
    }
  }
  if (bearer !== null && !offered) return { ok: false, message: `a bearer subprotocol must be offered together with "${SYNC_PROTOCOL}"` };
  return { ok: true, offered, bearer };
}

/** WebSocket close code the server uses after an `error` frame with each code (application range, after HTTP statuses). */
export const SYNC_CLOSE_CODES: { readonly [C in WsErrorCode]: number } = {
  'bad-message': 4400,
  'too-large': 4413,
  'unsupported-protocol': 4426,
  'hello-required': 4400,
  unauthorized: 4401,
  forbidden: 4403,
  'not-found': 4404,
  'rate-limited': 4429,
  'snapshot-too-large': 4413,
  internal: 4500,
};

/** The close code for an `error` code; 1000 (normal closure) without one. */
export function syncCloseCode(code: WsErrorCode | undefined): number {
  return code === undefined ? 1000 : SYNC_CLOSE_CODES[code];
}
