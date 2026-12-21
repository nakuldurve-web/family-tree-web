/**
 * The fetch-remote allow-list (SSRF defence), magic-byte sniffing, the mediaUrl
 * variant query and the new MediaItem fields. Addresses are made up.
 */
import { describe, expect, it } from 'vitest';
import { SOURCE_HASH_PATTERN } from '@ft/core';
import {
  checkRemoteMediaUrl,
  ENTITY_SCHEMAS,
  FetchRemoteMediaRequestSchema,
  isAllowedRemoteHost,
  MAX_REMOTE_URL_LENGTH,
  MediaUrlQuerySchema,
  REMOTE_MEDIA_EXACT_HOSTS,
  ROUTES,
  SourceHashSchema,
  sniffImageType,
} from '../src/index';

describe('allow-list', () => {
  it.each([
    'https://lh3.googleusercontent.com/pw/AP1GczN-fictional=w2400',
    'https://lh6.googleusercontent.com/abc',
    'https://LH4.GoogleUserContent.com/abc',
    'https://bn1305files.storage.live.com/y4mFictional?width=100',
    'https://a.b.storage.live.com/x',
    'https://pub-28a67be5a6df4bdda0720da3a12612d1.r2.dev/photos/x.jpg',
    'https://drive.google.com/uc?export=download&id=fictional',
    'https://drive.usercontent.google.com/download?id=fictional',
    'https://lh3.googleusercontent.com:443/abc',
  ])('allows %s', (u) => {
    expect(checkRemoteMediaUrl(u).ok).toBe(true);
  });

  it.each([
    ['http://lh3.googleusercontent.com/abc', 'not-https'],
    ['https://lh3.googleusercontent.com.evil.com/abc', 'host'],
    ['https://evil.com/lh3.googleusercontent.com/abc', 'host'],
    ['https://lh3.googleusercontent.com@evil.com/abc', 'credentials'],
    ['https://user@lh3.googleusercontent.com/abc', 'credentials'],
    ['https://user:pw@lh3.googleusercontent.com/abc', 'credentials'],
    ['https://lh3.googleusercontent.com:8443/abc', 'port'],
    ['https://lh3.googleusercontent.com./abc', 'host'],
    ['https://lh33.googleusercontent.com/abc', 'host'],
    ['https://lhx.googleusercontent.com/abc', 'host'],
    ['https://googleusercontent.com/abc', 'host'],
    ['https://doc-0s-docs.googleusercontent.com/abc', 'host'],
    ['https://storage.live.com/abc', 'host'],
    ['https://evil-storage.live.com/abc', 'host'],
    ['https://x.storage.live.com.evil.com/abc', 'host'],
    ['https://127.0.0.1/abc', 'host'],
    ['https://[::1]/abc', 'host'],
    ['https://169.254.169.254/latest/meta-data', 'host'],
    ['https://2130706433/abc', 'host'],
    ['https://0x7f.0.0.1/abc', 'host'],
    ['https://localhost/abc', 'host'],
    ['https://pub-other.r2.dev/x.jpg', 'host'],
    ['file:///etc/passwd', 'not-https'],
    ['javascript:alert(1)', 'not-https'],
    ['data:image/png;base64,AAAA', 'not-https'],
    ['ftp://lh3.googleusercontent.com/abc', 'not-https'],
    ['not a url', 'malformed'],
    ['', 'malformed'],
  ])('refuses %s (%s)', (u, reason) => {
    expect(checkRemoteMediaUrl(u)).toEqual({ ok: false, reason });
  });

  it('refuses URLs that are too long', () => {
    expect(checkRemoteMediaUrl(`https://lh3.googleusercontent.com/${'a'.repeat(MAX_REMOTE_URL_LENGTH)}`)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('resolves redirect targets against the previous address before checking them', () => {
    const base = new URL('https://drive.google.com/uc?id=x');
    expect(checkRemoteMediaUrl('/other', { base }).ok).toBe(true);
    expect(checkRemoteMediaUrl('//evil.com/x', { base })).toEqual({ ok: false, reason: 'host' });
    expect(checkRemoteMediaUrl('https://drive.usercontent.google.com/d', { base }).ok).toBe(true);
  });

  it('accepts extra origins only exactly as given', () => {
    const extraOrigins = ['http://127.0.0.1:8899'];
    expect(checkRemoteMediaUrl('http://127.0.0.1:8899/a.jpg', { extraOrigins }).ok).toBe(true);
    expect(checkRemoteMediaUrl('http://127.0.0.1:8898/a.jpg', { extraOrigins }).ok).toBe(false);
    expect(checkRemoteMediaUrl('http://u@127.0.0.1:8899/a.jpg', { extraOrigins }).ok).toBe(false);
    expect(checkRemoteMediaUrl('http://127.0.0.1:8899/a.jpg').ok).toBe(false);
  });

  it('lists exact hosts in lower case', () => {
    for (const h of REMOTE_MEDIA_EXACT_HOSTS) {
      expect(h).toBe(h.toLowerCase());
      expect(isAllowedRemoteHost(h)).toBe(true);
    }
  });
});

describe('sniffing', () => {
  const b = (...xs: number[]) => new Uint8Array(xs);
  it('recognises JPEG, PNG, GIF and WebP by their first bytes', () => {
    expect(sniffImageType(b(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffImageType(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
    expect(sniffImageType(new TextEncoder().encode('GIF89a...'))).toBe('image/gif');
    expect(sniffImageType(new TextEncoder().encode('GIF87a...'))).toBe('image/gif');
    expect(sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
  });
  it('refuses anything else', () => {
    expect(sniffImageType(new TextEncoder().encode('<!doctype html>'))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WAVEfmt '))).toBeNull();
    expect(sniffImageType(b(0xff, 0xd8))).toBeNull();
    expect(sniffImageType(b())).toBeNull();
    expect(sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
  });
});

describe('route and schemas', () => {
  it('fetch-remote takes one URL and answers a file', () => {
    expect(ROUTES.fetchRemoteMedia).toMatchObject({ method: 'POST', path: '/trees/:id/media/fetch-remote', auth: 'session', responseType: 'file' });
    expect(FetchRemoteMediaRequestSchema.safeParse({ url: 'https://lh3.googleusercontent.com/a' }).success).toBe(true);
    expect(FetchRemoteMediaRequestSchema.safeParse({ url: '' }).success).toBe(false);
    expect(FetchRemoteMediaRequestSchema.safeParse({ url: 'x', extra: 1 }).success).toBe(false);
  });

  it('mediaUrl defaults to the full file and accepts the thumbnail variant', () => {
    expect(MediaUrlQuerySchema.parse({})).toEqual({ variant: 'full' });
    expect(MediaUrlQuerySchema.parse({ variant: 'thumb' })).toEqual({ variant: 'thumb' });
    expect(MediaUrlQuerySchema.safeParse({ variant: 'original' }).success).toBe(false);
  });

  it('MediaItem carries thumb, profileFor and sourceHash, strictly', () => {
    const base = { id: 'm1', kind: 'photo', storageKey: 'trees/t/media/m1', mime: 'image/jpeg', bytes: 10, personIds: ['p1'], uploadedBy: 'u1', createdAt: 1 };
    const full = { ...base, thumb: { storageKey: 'trees/t/media/m2', mime: 'image/jpeg', bytes: 2 }, profileFor: ['p1'], sourceHash: `sha256:${'0'.repeat(64)}` };
    expect(ENTITY_SCHEMAS.media.safeParse(full).success).toBe(true);
    expect(ENTITY_SCHEMAS.media.safeParse({ ...full, thumb: { ...full.thumb, url: 'https://x' } }).success).toBe(false);
    expect(ENTITY_SCHEMAS.media.safeParse({ ...full, profileFor: ['p1', 'p1'] }).success).toBe(false);
    expect(ENTITY_SCHEMAS.media.safeParse({ ...full, sourceHash: 'https://lh3.googleusercontent.com/a' }).success).toBe(false);
  });

  it('the source hash format matches core', () => {
    expect(SourceHashSchema.safeParse(`sha256:${'a'.repeat(64)}`).success).toBe(SOURCE_HASH_PATTERN.test(`sha256:${'a'.repeat(64)}`));
    for (const s of [`sha256:${'a'.repeat(63)}`, `sha256:${'A'.repeat(64)}`, `sha1:${'a'.repeat(64)}`, `sha256:${'a'.repeat(64)} `]) {
      expect(SourceHashSchema.safeParse(s).success).toBe(false);
      expect(SOURCE_HASH_PATTERN.test(s)).toBe(false);
    }
  });
});
