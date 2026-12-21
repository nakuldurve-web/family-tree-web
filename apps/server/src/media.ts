/**
 * Private media in R2, reached only through short-lived signed URLs served by
 * this Worker (the bucket is never public).
 *
 * Upload (protocol in @ft/api-contract, MEDIA_UPLOAD_METHOD):
 * 1. mediaUploadUrl: the TreeDO checks that the caller may add media (any
 *    member whose media record would be applied or suggested) and reserves the
 *    bytes against the plan's quota (video only on plans that allow it). The
 *    answer carries an upload URL to PUT /media/upload/<token>.
 * 2. PUT /media/upload/<token>: the token is verified (signature, purpose,
 *    expiry), Content-Type must be the reserved type and Content-Length at most
 *    the reserved bytes; the body streams to R2 under
 *    "trees/<tree>/media/<mediaId>" and the TreeDO marks the reservation
 *    uploaded (with the real size). A URL works once.
 * 3. The client submits the MediaItem; the TreeDO's policy checks it against
 *    the upload (tree/policy.ts).
 *
 * Download: mediaUrl asks the TreeDO whether the item is in the caller's
 * projection (not deleted, in private storage); if so it answers a URL to
 * GET /media/file/<token>, valid DOWNLOAD_URL_TTL_MS, which streams the file
 * with its recorded type (allow-listed types only, else octet-stream),
 * nosniff, a sandboxing CSP, private caching and a Content-Disposition with
 * a generated file name. Byte ranges are supported.
 *
 * Tokens are "<payload>.<signature>": base64url JSON claims and an HMAC-SHA256
 * (keyed by SESSION_SECRET, domain-separated by purpose) over the purpose and
 * the payload. Upload tokens bind tree, media id, type, size limit and expiry;
 * download tokens bind tree, media id, type and expiry. A token of one purpose
 * never verifies as the other.
 */
import type { Hono } from 'hono';
import { MEDIA_MIME_TYPES, mediaStorageKey } from '@ft/api-contract';
import { RATE_LIMITS } from './auth/policy';
import { base64url, hmacSha256, timingSafeEqual } from './auth/crypto';
import { enforceRateLimits } from './auth/rate-limit';
import { sessionSecret } from './config';
import type { AppEnv } from './env';
import { ApiError, internalError, refusalError } from './http/errors';
import { MEDIA_UPLOAD_PREFIX } from './http/security';
import type { ApiRouter } from './http/router';
import { DOWNLOAD_URL_TTL_MS } from './tree/media-store';
import { requireListedTree, treeNotFound, treeStub } from './trees';

export { DOWNLOAD_URL_TTL_MS, MEDIA_PURGE_AFTER_MS, ORPHAN_UPLOAD_TTL_MS, UPLOAD_URL_TTL_MS } from './tree/media-store';

export const MEDIA_UPLOAD_PATH = MEDIA_UPLOAD_PREFIX;
export const MEDIA_FILE_PATH = '/media/file/';
/** Downloads may only be shown, never run: no scripts, no plugins, a unique origin. */
export const MEDIA_CSP = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";

type Purpose = 'up' | 'dl';

interface TokenClaims {
  /** Tree id. */
  t: string;
  /** Media id. */
  m: string;
  /** MIME type. */
  mime: string;
  /** Expiry (epoch ms). */
  exp: number;
}

export interface UploadClaims extends TokenClaims {
  /** Most bytes the upload may have. */
  max: number;
}

export type DownloadClaims = TokenClaims;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fromBase64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function signature(secret: string, purpose: Purpose, payload: string): Promise<Uint8Array> {
  return hmacSha256(secret, `ft-media|${purpose}|${payload}`);
}

async function signToken(secret: string, purpose: Purpose, claims: TokenClaims): Promise<string> {
  const payload = base64url(encoder.encode(JSON.stringify(claims)));
  return `${payload}.${base64url(await signature(secret, purpose, payload))}`;
}

export function signUploadToken(secret: string, claims: UploadClaims): Promise<string> {
  return signToken(secret, 'up', claims);
}

export function signDownloadToken(secret: string, claims: DownloadClaims): Promise<string> {
  return signToken(secret, 'dl', claims);
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * Verifies a token for `purpose`: 'forbidden' when it is malformed, tampered
 * with or of the other purpose (the signature is checked before anything
 * else), 'gone' when it has expired.
 */
async function verifyToken(secret: string, purpose: Purpose, token: string, now: number): Promise<Record<string, unknown>> {
  const forbidden = new ApiError('forbidden', 'this media link is not valid');
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.') || token.length > 2048) throw forbidden;
  const payload = token.slice(0, dot);
  const sig = fromBase64url(token.slice(dot + 1));
  if (!sig || sig.length === 0) throw forbidden;
  if (!timingSafeEqual(sig, await signature(secret, purpose, payload))) throw forbidden;
  const bytes = fromBase64url(payload);
  let claims: unknown;
  try {
    claims = bytes ? JSON.parse(decoder.decode(bytes)) : null;
  } catch {
    claims = null;
  }
  if (typeof claims !== 'object' || claims === null) throw forbidden;
  const c = claims as Record<string, unknown>;
  if (!isStr(c.t) || !isStr(c.m) || !isStr(c.mime) || !isInt(c.exp)) throw forbidden;
  if (c.exp <= now) throw new ApiError('gone', 'this media link has expired; ask for a new one');
  return c;
}

export async function verifyUploadToken(secret: string, token: string, now: number): Promise<UploadClaims> {
  const c = await verifyToken(secret, 'up', token, now);
  if (!isInt(c.max) || c.max < 1) throw new ApiError('forbidden', 'this media link is not valid');
  return { t: c.t as string, m: c.m as string, mime: c.mime as string, exp: c.exp as number, max: c.max };
}

export async function verifyDownloadToken(secret: string, token: string, now: number): Promise<DownloadClaims> {
  const c = await verifyToken(secret, 'dl', token, now);
  return { t: c.t as string, m: c.m as string, mime: c.mime as string, exp: c.exp as number };
}

// ───────────── REST routes ─────────────

export function registerMediaRoutes(api: ApiRouter): void {
  api.on('mediaUploadUrl', async ({ env, auth, params, body, now, req }) => {
    await requireListedTree(env.DB, params.id);
    const secret = sessionSecret(env);
    await enforceRateLimits(env.DB, secret, [{ rule: RATE_LIMITS.mediaUploadPerUser, subject: auth.user.id }], now);
    const mediaId = crypto.randomUUID();
    const r = await treeStub(env, params.id).mediaReserve({
      userId: auth.user.id,
      mediaId,
      kind: body.kind,
      mime: body.mime,
      bytes: body.bytes,
      personIds: body.personIds,
      caption: body.caption ?? null,
    });
    if (!r.ok) throw refusalError(r);
    const token = await signUploadToken(secret, { t: params.id, m: mediaId, mime: body.mime, max: body.bytes, exp: r.expiresAt });
    return { mediaId, uploadUrl: `${new URL(req.url).origin}${MEDIA_UPLOAD_PATH}${token}`, storageKey: r.storageKey, expiresAt: r.expiresAt };
  });

  api.on('mediaUrl', async ({ env, auth, params, query, now, req }) => {
    await requireListedTree(env.DB, params.id);
    const access = await treeStub(env, params.id).mediaFor(auth.user.id, params.mediaId, query.variant);
    if (access.status === 'no-tree') throw treeNotFound();
    if (access.status === 'no-item') throw new ApiError('not-found', query.variant === 'thumb' ? 'no such media item or thumbnail' : 'no such media item');
    const expiresAt = now + DOWNLOAD_URL_TTL_MS;
    // The token names the file to serve: the item's own, or its thumbnail's (checked above against the caller's projection).
    const token = await signDownloadToken(sessionSecret(env), { t: params.id, m: access.fileId, mime: access.mime, exp: expiresAt });
    return { url: `${new URL(req.url).origin}${MEDIA_FILE_PATH}${token}`, expiresAt };
  });
}

// ───────────── file routes ─────────────

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/webm': 'weba',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

const isAllowedMime = (m: string): boolean => (MEDIA_MIME_TYPES as readonly string[]).includes(m);

/** The media type of a Content-Type header (parameters dropped, lower-cased). */
function mediaType(header: string | undefined): string {
  return (header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

export function registerMediaFileRoutes(app: Hono<AppEnv>): void {
  app.put(`${MEDIA_UPLOAD_PATH}:token`, async (c) => {
    const now = Date.now();
    const claims = await verifyUploadToken(sessionSecret(c.env), c.req.param('token'), now);
    if (mediaType(c.req.header('Content-Type')) !== claims.mime) {
      throw new ApiError('unsupported-media-type', `the file must be sent with Content-Type ${claims.mime}`);
    }
    const declared = c.req.header('Content-Length');
    if (declared === undefined || !/^\d{1,15}$/.test(declared)) throw new ApiError('bad-request', 'Content-Length is required');
    const size = Number(declared);
    if (size === 0) throw new ApiError('bad-request', 'the file is empty');
    if (size > claims.max) throw new ApiError('payload-too-large', `this upload may be at most ${claims.max} bytes`);
    const body = c.req.raw.body;
    if (!body) throw new ApiError('bad-request', 'the file is empty');

    const stub = treeStub(c.env, claims.t);
    const begun = await stub.mediaUploadBegin(claims.m);
    if (!begun.ok) throw refusalError(begun);
    const key = mediaStorageKey(claims.t, claims.m);
    let stored: R2Object;
    try {
      const fixed = new FixedLengthStream(size);
      const [, obj] = await Promise.all([body.pipeTo(fixed.writable), c.env.MEDIA.put(key, fixed.readable, { httpMetadata: { contentType: claims.mime } })]);
      stored = obj;
    } catch (err) {
      console.warn(`[media] upload of ${claims.m} failed:`, err instanceof Error ? err.message : String(err));
      try {
        await c.env.MEDIA.delete(key);
        await stub.mediaUploadEnd(claims.m, null);
      } catch (e) {
        internalError(e, 'reset a failed upload');
      }
      throw new ApiError('bad-request', 'the upload did not complete (the body must be exactly Content-Length bytes); try again');
    }
    const ended = await stub.mediaUploadEnd(claims.m, stored.size);
    if (!ended.ok) {
      await c.env.MEDIA.delete(key);
      throw refusalError(ended);
    }
    return c.json({ mediaId: claims.m, storageKey: key, bytes: stored.size });
  });

  app.get(`${MEDIA_FILE_PATH}:token`, async (c) => {
    const now = Date.now();
    const claims = await verifyDownloadToken(sessionSecret(c.env), c.req.param('token'), now);
    const key = mediaStorageKey(claims.t, claims.m);
    const ranged = c.req.header('Range') !== undefined;
    let obj: R2ObjectBody | null;
    try {
      obj = await c.env.MEDIA.get(key, ranged ? { range: c.req.raw.headers } : {});
    } catch {
      // An unsatisfiable or malformed range: send the whole file.
      obj = await c.env.MEDIA.get(key);
    }
    if (!obj) throw new ApiError('not-found', 'no such file');
    const allowed = isAllowedMime(claims.mime);
    const type = allowed ? claims.mime : 'application/octet-stream';
    const inline = allowed && /^(image|audio|video)\//.test(type);
    const headers = new Headers({
      'Content-Type': type,
      'Content-Security-Policy': MEDIA_CSP,
      'Cache-Control': `private, max-age=${Math.max(0, Math.floor((claims.exp - now) / 1000))}`,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${claims.m.replace(/[^A-Za-z0-9_-]/g, '_')}.${EXTENSIONS[type] ?? 'bin'}"`,
      'Accept-Ranges': 'bytes',
      ETag: obj.httpEtag,
    });
    let status = 200;
    let length = obj.size;
    const r = obj.range as { offset?: number; length?: number; suffix?: number } | undefined;
    if (ranged && r) {
      const offset = r.suffix !== undefined ? Math.max(0, obj.size - r.suffix) : (r.offset ?? 0);
      length = r.suffix !== undefined ? obj.size - offset : (r.length ?? obj.size - offset);
      if (offset > 0 || length < obj.size) {
        status = 206;
        headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
      }
    }
    headers.set('Content-Length', String(length));
    return new Response(obj.body, { status, headers });
  });
}
