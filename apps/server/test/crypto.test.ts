/**
 * Small primitives: one-time codes without modulo bias, constant-time
 * comparison, tokens, client buckets for rate limits, locale negotiation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64url, hexToBytes, randomDigits, randomToken, sha256Hex, timingSafeEqual } from '../src/auth/crypto';
import { ipBucket } from '../src/auth/rate-limit';
import { preferredLocale } from '../src/auth/locale';

afterEach(() => vi.restoreAllMocks());

describe('randomDigits', () => {
  it('returns zero-padded decimal codes of the requested length', () => {
    for (let i = 0; i < 200; i++) expect(randomDigits(6)).toMatch(/^\d{6}$/);
  });

  it('rejects draws above the largest multiple of 10^n (no modulo bias)', () => {
    const limit = Math.floor(2 ** 32 / 1e6) * 1e6; // 4_294_000_000
    const draws = [2 ** 32 - 1, limit, limit - 1];
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(arr: T): T => {
      (arr as unknown as Uint32Array)[0] = draws.shift() as number;
      return arr;
    });
    expect(randomDigits(6)).toBe(String((limit - 1) % 1e6).padStart(6, '0'));
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('pads small values', () => {
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(arr: T): T => {
      (arr as unknown as Uint32Array)[0] = 42;
      return arr;
    });
    expect(randomDigits(6)).toBe('000042');
  });

  it('is roughly uniform over the first digit', () => {
    const counts = new Array<number>(10).fill(0);
    for (let i = 0; i < 5000; i++) counts[Number(randomDigits(6)[0])]! += 1;
    for (const c of counts) expect(c).toBeGreaterThan(350);
  });
});

describe('timingSafeEqual', () => {
  it('compares bytes', () => {
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([]), new Uint8Array([]))).toBe(true);
  });
});

describe('tokens and hashes', () => {
  it('makes 32-byte URL-safe tokens', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const t = randomToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
      seen.add(t);
    }
    expect(seen.size).toBe(100);
  });

  it('encodes base64url and hex', async () => {
    expect(base64url(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe('-__-');
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect([...hexToBytes('00ff10')]).toEqual([0, 255, 16]);
  });
});

describe('ipBucket', () => {
  it('keeps IPv4 addresses and groups IPv6 by /64', () => {
    expect(ipBucket('203.0.113.7')).toBe('203.0.113.7');
    expect(ipBucket('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(ipBucket('2001:DB8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(ipBucket('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipBucket('::1')).toBe('0:0:0:0::/64');
    expect(ipBucket('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(ipBucket('')).toBe('unknown');
    expect(ipBucket('garbage')).toBe('unknown');
  });
});

describe('preferredLocale', () => {
  it('picks the most preferred valid tag, canonicalised', () => {
    expect(preferredLocale('mr-IN,mr;q=0.9,en;q=0.8')).toBe('mr-IN');
    expect(preferredLocale('en;q=0.5, hi-in;q=0.9')).toBe('hi-IN');
    expect(preferredLocale('*')).toBe('en');
    expect(preferredLocale('')).toBe('en');
    expect(preferredLocale(null)).toBe('en');
    expect(preferredLocale('not a locale!!')).toBe('en');
    expect(preferredLocale('fr;q=0')).toBe('en');
  });
});
