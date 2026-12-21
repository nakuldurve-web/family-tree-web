/**
 * fetchRemoteMedia (POST /trees/:id/media/fetch-remote): copying photos from
 * the old family website. The old site kept links to photos on Google, OneDrive
 * and its own public bucket; browsers cannot read those cross-origin, so the
 * server fetches one photo and streams the bytes back. Nothing is stored: the
 * browser resizes the photo and uploads it through the normal media protocol.
 *
 * Safety (SSRF and abuse):
 * - owner and admins of the tree only, rate limited per user
 *   (RATE_LIMITS.fetchRemotePerUser);
 * - the address must pass @ft/api-contract checkRemoteMediaUrl: https, an
 *   allow-listed host (exact names, lh<digit>.googleusercontent.com,
 *   *.storage.live.com), no user name, no other port, no IP literal;
 * - redirects are followed by hand (`redirect: 'manual'`), at most
 *   MAX_REMOTE_REDIRECTS, and every target is checked again;
 * - one deadline for the whole fetch (REMOTE_FETCH_TIMEOUT_MS);
 * - at most MAX_REMOTE_MEDIA_BYTES are read (a larger Content-Length is
 *   refused before reading; a body that grows past it is cut off);
 * - the remote Content-Type must be an image type (or a generic binary type:
 *   some buckets serve photos as application/octet-stream) and the first bytes
 *   must be JPEG, PNG, WebP or GIF; the answer is typed by those bytes, never
 *   by the remote's headers, and carries nosniff and a sandboxing CSP;
 * - no cookies or credentials are sent, and the address is never logged
 *   (it is a capability link to someone's photo).
 *
 * Local end-to-end tests serve photos from a loopback test server, which the
 * allow-list refuses. REMOTE_MEDIA_TEST_ORIGINS (a variable, comma-separated
 * origins) adds exact origins, and only when (1) the request itself arrived on
 * a loopback host (localhost, 127.0.0.0/8, [::1]; email.ts's check) and (2)
 * each origin's own host is a loopback host. A deployed Worker is never
 * reached through a loopback host name, so the override cannot take effect in
 * production even if the variable were set; deploy-config tests also check
 * that wrangler.jsonc never sets it.
 */
import {
  checkRemoteMediaUrl,
  MAX_REMOTE_MEDIA_BYTES,
  MAX_REMOTE_REDIRECTS,
  REMOTE_FETCH_TIMEOUT_MS,
  sniffImageType,
  type RemoteUrlCheck,
} from '@ft/api-contract';
import { RATE_LIMITS } from './auth/policy';
import { enforceRateLimits } from './auth/rate-limit';
import { sessionSecret } from './config';
import { isLoopbackHost } from './email';
import type { Env } from './env';
import { ApiError } from './http/errors';
import type { ApiRouter } from './http/router';
import { MEDIA_CSP } from './media';
import { requireAdmin, requireListedTree } from './trees';

/** Remote content types accepted before sniffing: images, and generic binary (decided by the bytes). */
const GENERIC_BINARY = new Set(['application/octet-stream', 'binary/octet-stream', '']);

/** Exact origins the test override adds for this request (see the module doc); empty almost always. */
export function testOrigins(env: Pick<Env, 'REMOTE_MEDIA_TEST_ORIGINS'>, requestUrl: string): string[] {
  const raw = env.REMOTE_MEDIA_TEST_ORIGINS;
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  if (!isLoopbackHost(new URL(requestUrl).hostname)) return [];
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    try {
      const u = new URL(part);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.hostname) && u.origin === part.replace(/\/$/, '')) out.push(u.origin);
    } catch {
      // ignored
    }
  }
  return out;
}

const NOT_ALLOWED = 'photos can only be copied from the old site’s photo hosts (https links on Google Photos, OneDrive, Google Drive or the old site’s bucket)';

function refuse(check: Exclude<RemoteUrlCheck, { ok: true }>, redirected: boolean): ApiError {
  return new ApiError('bad-request', redirected ? `the photo link redirects to an address that is not allowed (${check.reason})` : `${NOT_ALLOWED} (${check.reason})`);
}

function mediaTypeOf(header: string | null): string {
  return (header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** Reads at most `max` bytes of a body; null when it is longer. */
async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export interface RemotePhoto {
  bytes: Uint8Array;
  type: string;
}

/**
 * Fetches one photo under the rules of the module doc. Throws ApiError
 * ('bad-request', 'gone', 'unsupported-media-type', 'payload-too-large',
 * 'unavailable'); messages never contain the address.
 */
export async function fetchRemotePhoto(raw: string, opts: { extraOrigins?: readonly string[]; fetcher?: typeof fetch } = {}): Promise<RemotePhoto> {
  const doFetch = opts.fetcher ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const first = checkRemoteMediaUrl(raw, opts.extraOrigins ? { extraOrigins: opts.extraOrigins } : {});
  if (!first.ok) throw refuse(first, false);
  let url = first.url;
  const signal = AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await doFetch(url.href, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', 'User-Agent': 'family-tree-photo-copy/1' },
      });
    } catch {
      throw new ApiError('unavailable', signal.aborted ? 'the old photo host took too long to answer; try again' : 'could not reach the old photo host; try again');
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('Location');
      await res.body?.cancel().catch(() => {});
      if (!location) throw new ApiError('unavailable', 'the old photo host answered a redirect without an address');
      if (hop >= MAX_REMOTE_REDIRECTS) throw new ApiError('unavailable', 'the photo link redirects too many times');
      const next = checkRemoteMediaUrl(location, { base: url, ...(opts.extraOrigins ? { extraOrigins: opts.extraOrigins } : {}) });
      if (!next.ok) throw refuse(next, true);
      url = next.url;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      if ([401, 403, 404, 410].includes(res.status)) throw new ApiError('gone', `the photo is no longer at that address or is not public (the old host answered ${res.status})`);
      throw new ApiError('unavailable', `the old photo host failed (${res.status}); try again later`);
    }
    const declaredType = mediaTypeOf(res.headers.get('Content-Type'));
    if (!declaredType.startsWith('image/') && !GENERIC_BINARY.has(declaredType)) {
      await res.body?.cancel().catch(() => {});
      throw new ApiError('unsupported-media-type', 'that link is not a photo (it may be a web page, or need a sign-in)');
    }
    const declaredLength = res.headers.get('Content-Length');
    if (declaredLength !== null && /^\d+$/.test(declaredLength) && Number(declaredLength) > MAX_REMOTE_MEDIA_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new ApiError('payload-too-large', `the photo is larger than ${MAX_REMOTE_MEDIA_BYTES / (1024 * 1024)} MB`);
    }
    if (!res.body) throw new ApiError('unsupported-media-type', 'the old photo host sent an empty file');
    let bytes: Uint8Array | null;
    try {
      bytes = await readCapped(res.body, MAX_REMOTE_MEDIA_BYTES);
    } catch {
      throw new ApiError('unavailable', signal.aborted ? 'the old photo host took too long to send the photo; try again' : 'the photo download was interrupted; try again');
    }
    if (bytes === null) throw new ApiError('payload-too-large', `the photo is larger than ${MAX_REMOTE_MEDIA_BYTES / (1024 * 1024)} MB`);
    const type = sniffImageType(bytes.subarray(0, 16));
    if (type === null) throw new ApiError('unsupported-media-type', 'that file is not a JPEG, PNG, WebP or GIF photo');
    return { bytes, type };
  }
}

export function registerRemoteMediaRoutes(api: ApiRouter): void {
  api.on('fetchRemoteMedia', async ({ env, auth, params, body, now, req }) => {
    await requireListedTree(env.DB, params.id);
    await requireAdmin(env, params.id, auth.user.id);
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.fetchRemotePerUser, subject: auth.user.id }], now);
    const extraOrigins = testOrigins(env, req.url);
    const photo = await fetchRemotePhoto(body.url, extraOrigins.length > 0 ? { extraOrigins } : {});
    return new Response(photo.bytes, {
      status: 200,
      headers: {
        'Content-Type': photo.type,
        'Content-Length': String(photo.bytes.byteLength),
        'Content-Security-Policy': MEDIA_CSP,
        'Content-Disposition': 'attachment; filename="photo"',
        'Cache-Control': 'private, no-store',
      },
    });
  });
}
