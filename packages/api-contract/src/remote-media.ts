/**
 * Copying photos from the old family website: which addresses the server may
 * fetch a photo from (POST /trees/:id/media/fetch-remote) and how much it
 * reads. The old site stored links, not files: mostly Google-hosted photo
 * links (lh3.googleusercontent.com and its siblings lh4, lh5 …), a few
 * OneDrive links (*.storage.live.com), Google Drive direct downloads, and the
 * old site's own public R2 bucket.
 *
 * The allow-list is the SSRF defence: only https, only these hosts (an exact
 * name or one of the patterns, never an IP address, a user name, another port
 * or a trailing dot), re-checked for every redirect. Pure: the server and the
 * tests use it, and the web app uses it to say early which links cannot be copied.
 */
import { z } from 'zod';

/** Hosts allowed by exact name. */
export const REMOTE_MEDIA_EXACT_HOSTS = [
  // The old family site's public R2 bucket (legacy/family-site/wrangler.toml NEXT_PUBLIC_R2_PUBLIC_URL).
  'pub-28a67be5a6df4bdda0720da3a12612d1.r2.dev',
  // Google Drive direct downloads ("uc?export=download&id=…") and where they redirect.
  'drive.google.com',
  'drive.usercontent.google.com',
] as const;

/** Hosts allowed by pattern: Google photo links lh0–lh9, and OneDrive file hosts. */
export const REMOTE_MEDIA_HOST_PATTERNS: readonly RegExp[] = [/^lh\d\.googleusercontent\.com$/, /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+storage\.live\.com$/];

/** Longest URL accepted. */
export const MAX_REMOTE_URL_LENGTH = 2048;
/** Largest photo the server reads from a remote address (20 MiB, the photo upload limit). */
export const MAX_REMOTE_MEDIA_BYTES = 20 * 1024 * 1024;
/** Redirects followed (each target is checked again). */
export const MAX_REMOTE_REDIRECTS = 3;
/** Time allowed for the whole fetch, redirects included. */
export const REMOTE_FETCH_TIMEOUT_MS = 20_000;

/** Image types the server returns, decided by the file's first bytes (never by the remote's headers). */
export const REMOTE_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export type RemoteMediaType = (typeof REMOTE_MEDIA_TYPES)[number];

export function isAllowedRemoteHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (REMOTE_MEDIA_EXACT_HOSTS as readonly string[]).includes(h) || REMOTE_MEDIA_HOST_PATTERNS.some((re) => re.test(h));
}

export type RemoteUrlCheck = { ok: true; url: URL } | { ok: false; reason: 'malformed' | 'not-https' | 'credentials' | 'port' | 'host' };

/**
 * Whether `raw` (or a redirect target, resolved against `base`) may be fetched.
 * `extraOrigins` are exact origins a host adds for local tests (the server only
 * passes them on a loopback request; see apps/server/src/remote-media.ts).
 */
export function checkRemoteMediaUrl(raw: string, opts: { base?: URL; extraOrigins?: readonly string[] } = {}): RemoteUrlCheck {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_REMOTE_URL_LENGTH) return { ok: false, reason: 'malformed' };
  let url: URL;
  try {
    url = opts.base ? new URL(raw, opts.base) : new URL(raw);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (url.href.length > MAX_REMOTE_URL_LENGTH) return { ok: false, reason: 'malformed' };
  if (opts.extraOrigins?.includes(url.origin) && url.username === '' && url.password === '') return { ok: true, url };
  if (url.protocol !== 'https:') return { ok: false, reason: 'not-https' };
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'credentials' };
  if (url.port !== '') return { ok: false, reason: 'port' };
  // IP literals and names with a trailing dot never match the list; checked anyway for clarity.
  if (url.hostname.startsWith('[') || /^[\d.]+$/.test(url.hostname) || url.hostname.endsWith('.')) return { ok: false, reason: 'host' };
  if (!isAllowedRemoteHost(url.hostname)) return { ok: false, reason: 'host' };
  return { ok: true, url };
}

/** The image type of a file from its first bytes (JPEG, PNG, WebP, GIF), or null. */
export function sniffImageType(head: Uint8Array): RemoteMediaType | null {
  const b = head;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

/** The body of fetch-remote: one address. The allow-list is checked by the server (per hop). */
export const FetchRemoteMediaRequestSchema = z.object({ url: z.string().min(1).max(MAX_REMOTE_URL_LENGTH) }).strict();
