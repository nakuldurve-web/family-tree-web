import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, parseRetryAfter } from '../src/api/client';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const USER = { id: 'u1', email: 'asha@example.com', displayName: 'Asha', locale: 'en' };

describe('api client', () => {
  it('sends JSON with the session cookie to the contract path and validates the answer', async () => {
    const fetch = vi.fn(async () => json(200, { treeId: 'tree-1' }));
    const api = createApi({ fetch });
    const r = await api.call('createTree', { body: { name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' } });
    expect(r).toEqual({ treeId: 'tree-1' });
    expect(fetch).toHaveBeenCalledWith('/trees', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' }),
      credentials: 'same-origin',
    });
  });

  it('fills path parameters (encoded) and sends no body for GET', async () => {
    const fetch = vi.fn(async () => json(200, []));
    await createApi({ fetch }).call('listInvites', { params: { id: 'tree-1' } });
    expect(fetch).toHaveBeenCalledWith('/trees/tree-1/invites', expect.objectContaining({ method: 'GET', body: undefined }));
  });

  it('turns error bodies into ApiError with code, status and Retry-After', async () => {
    const fetch = vi.fn(async () => json(429, { error: { code: 'rate-limited', message: 'too many sign-in attempts' } }, { 'Retry-After': '120' }));
    const err = await createApi({ fetch })
      .call('authEmailStart', { body: { email: 'asha@example.com' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'rate-limited', status: 429, retryAfter: 120, message: 'too many sign-in attempts' });
  });

  it('maps statuses without a contract body, network failures and malformed answers', async () => {
    const a = createApi({ fetch: async () => new Response('nope', { status: 503 }) });
    await expect(a.call('me', {})).rejects.toMatchObject({ code: 'unavailable', status: 503 });
    const b = createApi({ fetch: async () => Promise.reject(new TypeError('Failed to fetch')) });
    await expect(b.call('me', {})).rejects.toMatchObject({ code: 'network', status: 0 });
    const c = createApi({ fetch: async () => json(200, { user: { id: 'u1' } }) });
    await expect(c.call('me', {})).rejects.toMatchObject({ code: 'bad-response' });
  });

  it('meOrNull answers null when signed out', async () => {
    const api = createApi({ fetch: async () => json(401, { error: { code: 'unauthorized', message: 'sign in' } }) });
    expect(await api.meOrNull()).toBeNull();
    const ok = createApi({ fetch: async () => json(200, { user: USER, trees: [] }) });
    expect(await ok.meOrNull()).toEqual({ user: USER, trees: [] });
  });

  it('authMethods falls back to email only on an older server', async () => {
    const old = createApi({ fetch: async () => json(404, { error: { code: 'not-found', message: 'no route' } }) });
    expect(await old.authMethods()).toEqual({ email: true, testCodes: false, google: false });
    const now = createApi({ fetch: async () => json(200, { email: false, testCodes: true, google: true }) });
    expect(await now.authMethods()).toEqual({ email: false, testCodes: true, google: true });
  });

  it('returns a test code from the email start answer', async () => {
    const api = createApi({ fetch: async () => json(200, { ok: true, testCode: '123456' }) });
    expect(await api.call('authEmailStart', { body: { email: 'asha@example.com', testKey: 'k' } })).toEqual({ ok: true, testCode: '123456' });
  });

  it('parses Retry-After as seconds or an HTTP date', () => {
    expect(parseRetryAfter('30')).toBe(30);
    expect(parseRetryAfter(new Date(Date.UTC(2026, 0, 1, 0, 1)).toUTCString(), Date.UTC(2026, 0, 1))).toBe(60);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
});
