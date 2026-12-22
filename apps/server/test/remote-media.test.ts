/**
 * fetch-remote (copying photos from the old family site): owner/admin only,
 * the allow-list on the first address and on every redirect, size and type
 * limits, magic-byte sniffing, rate limit, the loopback-only test override, and
 * that the address is never logged. Outbound fetch is a stub; addresses and
 * bytes are made up.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_REMOTE_MEDIA_BYTES, type RouteRequest } from '@ft/api-contract';
import { RATE_LIMITS } from '../src/auth/policy';
import { fetchRemotePhoto, testOrigins } from '../src/remote-media';
import { BASE, call, fetchWithEnv, signIn, type SignedIn } from './helpers';
import { addMember, createTree } from './tree-helpers';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const GOOD = 'https://lh3.googleusercontent.com/pw/fictional-photo=w2048';

type Handler = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

/** Replaces outbound fetch; records every address asked for and the init used. */
function stubFetch(handler: Handler): { urls: string[]; inits: (RequestInit | undefined)[] } {
  const seen = { urls: [] as string[], inits: [] as (RequestInit | undefined)[] };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seen.urls.push(url);
    seen.inits.push(init);
    return handler(url, init);
  });
  return seen;
}

afterEach(() => vi.restoreAllMocks());

const image = (bytes: Uint8Array, type = 'image/jpeg', extra: Record<string, string> = {}) =>
  new Response(bytes, { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(bytes.byteLength), ...extra } });

async function fetchAs(who: SignedIn, treeId: string, url: string) {
  return call('fetchRemoteMedia', { auth: who.web, params: { id: treeId }, body: { url } as RouteRequest<'fetchRemoteMedia'> });
}

describe('who may copy', () => {
  it('the owner and admins get the photo; editors, viewers, strangers and anonymous callers do not', async () => {
    const owner = await signIn();
    const admin = await signIn();
    const editor = await signIn();
    const viewer = await signIn();
    const stranger = await signIn();
    const id = await createTree(owner);
    await addMember(id, admin, 'admin');
    await addMember(id, editor, 'editor');
    await addMember(id, viewer, 'viewer');
    const seen = stubFetch(() => image(JPEG));

    const r = await fetchAs(owner, id, GOOD);
    expect(r.status, r.text).toBe(200);
    expect(r.headers.get('Content-Type')).toBe('image/jpeg');
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(r.headers.get('Cache-Control')).toBe('private, no-store');
    expect(r.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(seen.inits[0]?.redirect).toBe('manual');
    expect(new Headers(seen.inits[0]?.headers).get('Cookie')).toBeNull();
    expect((await fetchAs(admin, id, GOOD)).status).toBe(200);

    (await fetchAs(editor, id, GOOD)).error('forbidden');
    (await fetchAs(viewer, id, GOOD)).error('forbidden');
    (await fetchAs(stranger, id, GOOD)).error('not-found');
    (await call('fetchRemoteMedia', { params: { id }, body: { url: GOOD } })).error('unauthorized');
    expect(seen.urls).toHaveLength(2);
  });
});

describe('allow-list', () => {
  it.each([
    'http://lh3.googleusercontent.com/a',
    'https://lh3.googleusercontent.com.evil.com/a',
    'https://evil.example/lh3.googleusercontent.com/a',
    'https://lh3.googleusercontent.com@evil.example/a',
    'https://user:pw@lh3.googleusercontent.com/a',
    'https://127.0.0.1/a',
    'https://[::1]/a',
    'https://169.254.169.254/latest/meta-data/',
    'https://localhost:8787/media/file/x',
    'https://lh3.googleusercontent.com:8443/a',
    'file:///etc/passwd',
  ])('refuses %s without fetching it', async (url) => {
    const owner = await signIn();
    const id = await createTree(owner);
    const seen = stubFetch(() => image(JPEG));
    (await fetchAs(owner, id, url)).error('bad-request');
    expect(seen.urls).toEqual([]);
  });

  it('follows redirects between allowed hosts, re-checking each, at most three', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const start = 'https://drive.google.com/uc?export=download&id=fictional';
    const seen = stubFetch((url) => {
      if (url === start) return new Response(null, { status: 302, headers: { Location: 'https://drive.usercontent.google.com/download?id=fictional' } });
      if (url.startsWith('https://drive.usercontent.google.com/')) return image(PNG, 'image/png');
      return new Response('unexpected', { status: 500 });
    });
    const r = await fetchAs(owner, id, start);
    expect(r.status, r.text).toBe(200);
    expect(r.headers.get('Content-Type')).toBe('image/png');
    expect(seen.urls).toEqual([start, 'https://drive.usercontent.google.com/download?id=fictional']);
  });

  it('refuses a redirect to a host that is not allowed, and does not fetch it', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    for (const target of ['https://evil.example/x.jpg', 'http://lh3.googleusercontent.com/x', '//evil.example/x', 'https://10.0.0.1/x']) {
      const seen = stubFetch(() => new Response(null, { status: 301, headers: { Location: target } }));
      (await fetchAs(owner, id, GOOD)).error('bad-request');
      expect(seen.urls).toEqual([GOOD]);
      vi.restoreAllMocks();
    }
  });

  it('gives up after three redirects', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    let n = 0;
    const seen = stubFetch(() => new Response(null, { status: 302, headers: { Location: `https://lh4.googleusercontent.com/hop${++n}` } }));
    (await fetchAs(owner, id, GOOD)).error('unavailable');
    expect(seen.urls).toHaveLength(4);
  });
});

describe('what comes back', () => {
  it('refuses files over the size limit, by header or by body', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    stubFetch(() => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(MAX_REMOTE_MEDIA_BYTES + 1) } }));
    (await fetchAs(owner, id, GOOD)).error('payload-too-large');
    vi.restoreAllMocks();
    // No Content-Length: the body is cut off once it passes the limit.
    stubFetch(() => {
      let sent = 0;
      const chunk = new Uint8Array(1024 * 1024);
      chunk.set(JPEG);
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (sent > MAX_REMOTE_MEDIA_BYTES) return c.close();
          sent += chunk.byteLength;
          c.enqueue(chunk);
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'image/jpeg' } });
    });
    (await fetchAs(owner, id, GOOD)).error('payload-too-large');
  });

  it('types the answer by its first bytes and refuses anything that is not a photo', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    // Responses are made inside the stub: a body belongs to the request context that created it.
    const html = () => new TextEncoder().encode('<!doctype html><title>Sign in</title>');
    const cases: Array<[() => Response, number, string | null]> = [
      [() => image(PNG, 'image/jpeg'), 200, 'image/png'], // mislabelled: the bytes win
      [() => image(JPEG, 'application/octet-stream'), 200, 'image/jpeg'], // generic binary from a bucket
      [() => image(html(), 'text/html; charset=utf-8'), 415, null],
      [() => image(html(), 'image/jpeg'), 415, null],
      [() => image(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'image/svg+xml'), 415, null],
      [() => image(JPEG, 'application/json'), 415, null],
    ];
    for (const [res, status, type] of cases) {
      stubFetch(res);
      const r = await fetchAs(owner, id, GOOD);
      expect(r.status, r.text).toBe(status);
      if (type) expect(r.headers.get('Content-Type')).toBe(type);
      else r.error('unsupported-media-type');
      vi.restoreAllMocks();
    }
  });

  it('reports expired or private links as gone and remote failures as unavailable', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    for (const [status, code] of [
      [404, 'gone'],
      [403, 'gone'],
      [410, 'gone'],
      [500, 'unavailable'],
      [503, 'unavailable'],
    ] as const) {
      stubFetch(() => new Response('no', { status }));
      (await fetchAs(owner, id, GOOD)).error(code);
      vi.restoreAllMocks();
    }
    stubFetch(() => {
      throw new TypeError(`network connection lost to ${GOOD}`);
    });
    const r = await fetchAs(owner, id, GOOD);
    r.error('unavailable');
    expect(r.text).not.toContain('googleusercontent');
  });

  it('never logs the address', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const logged: string[] = [];
    for (const k of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')));
    const secret = 'https://lh5.googleusercontent.com/very-secret-capability-link';
    stubFetch(() => {
      throw new Error(`boom ${secret}`);
    });
    await fetchAs(owner, id, secret);
    vi.mocked(globalThis.fetch).mockRestore();
    stubFetch(() => new Response(null, { status: 302, headers: { Location: 'https://evil.example/very-secret-capability-link' } }));
    await fetchAs(owner, id, secret);
    expect(logged.join('\n')).not.toContain('very-secret-capability-link');
  });
});

describe('rate limit', () => {
  it('stops one user after the hourly limit', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    stubFetch(() => image(JPEG));
    const limit = RATE_LIMITS.fetchRemotePerUser.limit;
    // Refused addresses still count: the limit is checked before the address.
    for (let done = 0; done < limit; done += 50) {
      const batch = await Promise.all(Array.from({ length: Math.min(50, limit - done) }, () => fetchAs(owner, id, 'https://evil.example/a.jpg')));
      for (const r of batch) expect(r.status).toBe(400);
    }
    const over = await fetchAs(owner, id, GOOD);
    over.error('rate-limited');
    expect(Number(over.headers.get('Retry-After'))).toBeGreaterThan(0);
    // 600 requests: several seconds even on an idle machine.
  }, 30_000);
});

describe('local test override', () => {
  it('adds loopback origins only for requests that arrive on a loopback host', () => {
    const vars = { REMOTE_MEDIA_TEST_ORIGINS: 'http://127.0.0.1:8899, https://evil.example, http://localhost:9000/, http://10.0.0.1:80' };
    expect(testOrigins(vars, 'http://localhost:8787/trees/t/media/fetch-remote')).toEqual(['http://127.0.0.1:8899', 'http://localhost:9000']);
    expect(testOrigins(vars, 'https://family-tree.example.workers.dev/trees/t/media/fetch-remote')).toEqual([]);
    expect(testOrigins({}, 'http://localhost:8787/x')).toEqual([]);
  });

  it('lets a local stack copy from its test server, and a public host never', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    stubFetch(() => image(JPEG));
    const path = `/trees/${id}/media/fetch-remote`;
    const body = JSON.stringify({ url: 'http://127.0.0.1:8899/old-site/photo-1.jpg' });
    const headers = { Cookie: (owner.web as { cookie: string }).cookie, 'Content-Type': 'application/json', Origin: 'http://localhost:5173' };
    const local = await fetchWithEnv({ REMOTE_MEDIA_TEST_ORIGINS: 'http://127.0.0.1:8899' }, path, { method: 'POST', body, headers: { ...headers, Origin: new URL(BASE).origin } });
    expect(local.status, await local.clone().text()).toBe(200);
    const publicBase = 'https://family-tree.example.workers.dev';
    const remote = await fetchWithEnv({ REMOTE_MEDIA_TEST_ORIGINS: 'http://127.0.0.1:8899' }, path, { method: 'POST', body, headers: { ...headers, Origin: publicBase }, base: publicBase });
    expect(remote.status, await remote.clone().text()).toBe(400);
    expect(await remote.json()).toMatchObject({ error: { code: 'bad-request' } });
    // Without the variable, even a loopback request cannot.
    expect((await fetchAs(owner, id, 'http://127.0.0.1:8899/old-site/photo-1.jpg')).status).toBe(400);
  });

  it('fetchRemotePhoto refuses loopback addresses unless they are listed', async () => {
    const fetcher = (async () => image(JPEG)) as unknown as typeof fetch;
    await expect(fetchRemotePhoto('http://127.0.0.1:8899/a.jpg', { fetcher })).rejects.toMatchObject({ code: 'bad-request' });
    await expect(fetchRemotePhoto('http://127.0.0.1:8899/a.jpg', { fetcher, extraOrigins: ['http://127.0.0.1:8899'] })).resolves.toMatchObject({ type: 'image/jpeg' });
  });
});
