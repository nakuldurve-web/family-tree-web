/**
 * GET /me/google-photo: the signed-in user's own Google picture, fetched by the
 * server. Outbound fetch is a stub; addresses and bytes are made up.
 */
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { googlePictureUrl, largerPicture } from '../src/auth/google-photo';
import { RATE_LIMITS } from '../src/auth/policy';
import { call, signIn, type SignedIn } from './helpers';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);
const PIC = 'https://lh3.googleusercontent.com/a/fictional=s96-c';
const LARGE = 'https://lh3.googleusercontent.com/a/fictional=s512-c';

afterEach(() => vi.restoreAllMocks());

function stubFetch(handler: (url: string) => Response): string[] {
  const urls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    return handler(url);
  });
  return urls;
}

const image = () => new Response(JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });

async function withPicture(url: string | null = PIC): Promise<SignedIn> {
  const who = await signIn();
  await env.DB.prepare("INSERT INTO user_identities (provider, subject, user_id, email, picture_url, created_at) VALUES ('google', ?, ?, NULL, ?, 1)")
    .bind(crypto.randomUUID(), who.user.id, url)
    .run();
  return who;
}

describe('the picture claim', () => {
  it('only a Google photo address is kept, and asked for in a larger size', () => {
    expect(googlePictureUrl(PIC)).toBe(PIC);
    expect(googlePictureUrl('https://drive.google.com/uc?id=1')).toBeNull();
    expect(googlePictureUrl('javascript:alert(1)')).toBeNull();
    expect(googlePictureUrl(null)).toBeNull();
    expect(largerPicture(PIC)).toBe(LARGE);
    expect(largerPicture('https://lh3.googleusercontent.com/a/x=s96')).toBe('https://lh3.googleusercontent.com/a/x=s512');
    expect(largerPicture('https://lh3.googleusercontent.com/a/x')).toBe('https://lh3.googleusercontent.com/a/x');
  });
});

describe('GET /me/google-photo', () => {
  it('answers the caller’s own picture, uncached; nobody else’s', async () => {
    const asha = await withPicture();
    const ravi = await withPicture(null);
    const none = await signIn();
    const urls = stubFetch(image);
    const r = await call('googlePhoto', { auth: asha.web });
    expect(r.status, r.text).toBe(200);
    expect(r.headers.get('Content-Type')).toBe('image/jpeg');
    expect(r.headers.get('Cache-Control')).toBe('private, no-store');
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(r.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(urls).toEqual([LARGE]);

    (await call('googlePhoto', { auth: ravi.web })).error('not-found');
    (await call('googlePhoto', { auth: none.web })).error('not-found');
    (await call('googlePhoto', {})).error('unauthorized');
    expect(urls).toHaveLength(1);
    expect((await call('me', { auth: ravi.web })).ok()).not.toHaveProperty('hasGooglePhoto');
    expect((await call('me', { auth: asha.web })).ok().hasGooglePhoto).toBe(true);
  });

  it('falls back to the address as given when the larger size fails', async () => {
    const who = await withPicture();
    const urls = stubFetch((url) => (url === LARGE ? new Response('no', { status: 400 }) : image()));
    expect((await call('googlePhoto', { auth: who.web })).status).toBe(200);
    expect(urls).toEqual([LARGE, PIC]);
  });

  it('says plainly when the picture is gone or cannot be fetched, without its address', async () => {
    const who = await withPicture();
    stubFetch(() => new Response('gone', { status: 404 }));
    const gone = await call('googlePhoto', { auth: who.web });
    gone.error('gone');
    expect(gone.text).toContain('sign in with Google again');
    vi.restoreAllMocks();
    stubFetch(() => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const page = await call('googlePhoto', { auth: who.web });
    page.error('unavailable');
    vi.restoreAllMocks();
    stubFetch(() => new Response(null, { status: 302, headers: { Location: 'https://evil.example/x.jpg' } }));
    const away = await call('googlePhoto', { auth: who.web });
    away.error('unavailable');
    for (const r of [gone, page, away]) expect(r.text).not.toMatch(/googleusercontent|old|evil/);
  });

  it('is rate-limited per user', async () => {
    const who = await withPicture();
    stubFetch(image);
    expect((await call('googlePhoto', { auth: who.web })).status).toBe(200);
    await env.DB.prepare('UPDATE rate_limits SET count = ?').bind(RATE_LIMITS.googlePhotoPerUser.limit).run();
    (await call('googlePhoto', { auth: who.web })).error('rate-limited');
  });
});
