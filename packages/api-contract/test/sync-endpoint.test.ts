import { describe, expect, it } from 'vitest';
import {
  findRoute,
  matchPath,
  parseSyncProtocols,
  SessionTokenSchema,
  SYNC_BEARER_PROTOCOL_PREFIX,
  SYNC_CLOSE_CODES,
  SYNC_PATH,
  SYNC_PING_TEXT,
  SYNC_PONG_TEXT,
  SYNC_PROTOCOL,
  encodeMessage,
  parseClientMessage,
  parseServerMessage,
  syncCloseCode,
  syncPath,
  syncProtocols,
  WS_ERROR_CODES,
} from '../src/index';

const token = 'A'.repeat(20) + '_-' + 'b'.repeat(21); // 43 URL-safe base64 characters

describe('sync endpoint', () => {
  it('names the WebSocket path, outside the JSON route table', () => {
    expect(SYNC_PATH).toBe('/trees/:id/sync');
    expect(syncPath('tree-1')).toBe('/trees/tree-1/sync');
    expect(matchPath(SYNC_PATH, '/trees/tree-1/sync')).toEqual({ id: 'tree-1' });
    // No JSON route answers it, so a server can serve the upgrade before its contract dispatcher.
    expect(findRoute('GET', '/trees/tree-1/sync')).toBeNull();
    expect(() => syncPath('..')).toThrow();
    expect(syncPath('a b')).toBe('/trees/a%20b/sync');
  });

  it('builds the subprotocol list: the plain protocol first, then the bearer token', () => {
    expect(syncProtocols()).toEqual([SYNC_PROTOCOL]);
    expect(syncProtocols(token)).toEqual([SYNC_PROTOCOL, `${SYNC_BEARER_PROTOCOL_PREFIX}${token}`]);
    expect(SYNC_PROTOCOL).toBe('ft.sync');
    expect(SYNC_BEARER_PROTOCOL_PREFIX).toBe('ft.bearer.');
    // RFC 6455 subprotocols are HTTP tokens: no separators, so a session token fits as is.
    for (const p of syncProtocols(token)) expect(p).toMatch(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/);
    expect(() => syncProtocols('not a token')).toThrow();
  });

  it('parses offered subprotocols', () => {
    expect(parseSyncProtocols(null)).toEqual({ ok: true, offered: false, bearer: null });
    expect(parseSyncProtocols('')).toEqual({ ok: true, offered: false, bearer: null });
    expect(parseSyncProtocols('ft.sync')).toEqual({ ok: true, offered: true, bearer: null });
    expect(parseSyncProtocols(`ft.sync, ft.bearer.${token}`)).toEqual({ ok: true, offered: true, bearer: token });
    expect(parseSyncProtocols(`  ft.bearer.${token} ,ft.sync  `)).toEqual({ ok: true, offered: true, bearer: token });
    // Unknown protocols are ignored (the server just does not select them).
    expect(parseSyncProtocols('chat, ft.sync')).toEqual({ ok: true, offered: true, bearer: null });
    expect(parseSyncProtocols('chat')).toEqual({ ok: true, offered: false, bearer: null });
  });

  it('refuses ambiguous or malformed bearer subprotocols', () => {
    // A bearer token without the plain protocol: the server could select nothing but the token.
    expect(parseSyncProtocols(`ft.bearer.${token}`)).toMatchObject({ ok: false });
    expect(parseSyncProtocols(`ft.sync, ft.bearer.${token}, ft.bearer.${token}`)).toMatchObject({ ok: false });
    expect(parseSyncProtocols('ft.sync, ft.bearer.short')).toMatchObject({ ok: false });
    expect(parseSyncProtocols('ft.sync, ft.bearer.')).toMatchObject({ ok: false });
    expect(parseSyncProtocols(`ft.sync, ft.bearer.${'x'.repeat(300)}`)).toMatchObject({ ok: false });
    expect(parseSyncProtocols('ft.sync,, chat')).toMatchObject({ ok: false });
    expect(parseSyncProtocols('ft.sync, a b')).toMatchObject({ ok: false });
    expect(parseSyncProtocols('x'.repeat(5000))).toMatchObject({ ok: false });
    const bad = parseSyncProtocols(`ft.bearer.${token}`);
    // The error never echoes the token.
    if (!bad.ok) expect(bad.message).not.toContain(token);
    expect(SessionTokenSchema.safeParse(token).success).toBe(true);
  });

  it('fixes the keep-alive texts to what the message encoder produces', () => {
    const ping = encodeMessage({ t: 'ping' });
    expect(ping.ok && ping.raw).toBe(SYNC_PING_TEXT);
    expect(JSON.stringify({ t: 'pong' })).toBe(SYNC_PONG_TEXT);
    expect(parseClientMessage(SYNC_PING_TEXT)).toEqual({ ok: true, msg: { t: 'ping' } });
    expect(parseServerMessage(SYNC_PONG_TEXT)).toEqual({ ok: true, msg: { t: 'pong' } });
  });

  it('maps every connection error code to an application close code', () => {
    for (const code of WS_ERROR_CODES) {
      const close = SYNC_CLOSE_CODES[code];
      expect(close).toBeGreaterThanOrEqual(4000);
      expect(close).toBeLessThanOrEqual(4999);
      expect(syncCloseCode(code)).toBe(close);
    }
    expect(SYNC_CLOSE_CODES.forbidden).toBe(4403);
    expect(SYNC_CLOSE_CODES['not-found']).toBe(4404);
    expect(SYNC_CLOSE_CODES.internal).toBe(4500);
    expect(syncCloseCode(undefined)).toBe(1000);
  });
});
