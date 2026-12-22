/**
 * The Google profile picture of the signed-in user (GET /me/google-photo).
 *
 * Google names it in the ID token's `picture` claim. Its address is kept with
 * the user's Google identity at every Google sign-in and stays on the server:
 * a client learns only that there is one (`me` → hasGooglePhoto) and gets the
 * bytes from here, so the web app needs no image source but its own origin and
 * Google never sees who looks at it. The fetch follows the rules of
 * remote-media.ts (allowed hosts on every hop, size and time caps, the type
 * decided by the bytes, the address never logged).
 *
 * Nothing is copied into a tree here: that is the user's own choice, made in
 * the app, and goes through the ordinary photo upload.
 */
import { checkRemoteMediaUrl } from '@ft/api-contract';
import { sessionSecret } from '../config';
import { ApiError } from '../http/errors';
import type { ApiRouter } from '../http/router';
import { MEDIA_CSP } from '../media';
import { fetchRemotePhoto, testOrigins, type RemotePhoto } from '../remote-media';
import { RATE_LIMITS } from './policy';
import { enforceRateLimits } from './rate-limit';

const GOOGLE_PHOTO_HOST = /^lh\d\.googleusercontent\.com$/;
/** Longest side asked for, in pixels (the claim's address is for a 96 px copy). */
const PHOTO_SIZE = 512;

/** The `picture` claim when it is an https address on Google's photo host, else null. */
export function googlePictureUrl(claim: unknown): string | null {
  if (typeof claim !== 'string') return null;
  const check = checkRemoteMediaUrl(claim);
  return check.ok && GOOGLE_PHOTO_HOST.test(check.url.hostname) ? check.url.href : null;
}

/** The same picture in a larger size: Google's addresses end in "=s96-c" (size, cropped square). Others are unchanged. */
export function largerPicture(url: string): string {
  return url.replace(/=s\d+(-c)?$/, `=s${PHOTO_SIZE}$1`);
}

/** The picture of the user's most recently linked Google identity that has one. */
export async function googlePictureOf(db: D1Database, userId: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT picture_url FROM user_identities WHERE user_id = ? AND picture_url IS NOT NULL ORDER BY created_at DESC LIMIT 1')
    .bind(userId)
    .first<{ picture_url: string }>();
  return row?.picture_url ?? null;
}

export function registerGooglePhotoRoutes(api: ApiRouter): void {
  api.on('googlePhoto', async ({ env, auth, now, req }) => {
    const stored = await googlePictureOf(env.DB, auth.user.id);
    if (stored === null) throw new ApiError('not-found', 'there is no Google photo for this account; sign in with Google to get it');
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.googlePhotoPerUser, subject: auth.user.id }], now);
    const extraOrigins = testOrigins(env, req.url);
    const opts = extraOrigins.length > 0 ? { extraOrigins } : {};
    const larger = largerPicture(stored);
    let photo: RemotePhoto;
    try {
      try {
        photo = await fetchRemotePhoto(larger, opts);
      } catch (err) {
        // The size suffix is a convention, not a documented interface: fall back to the address as given.
        if (larger === stored || !(err instanceof ApiError)) throw err;
        photo = await fetchRemotePhoto(stored, opts);
      }
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      // fetchRemotePhoto's messages speak of the old family site.
      if (err.code === 'gone') throw new ApiError('gone', 'your Google photo has changed; sign in with Google again to get the new one');
      throw new ApiError('unavailable', 'your Google photo could not be fetched right now; try again later');
    }
    return new Response(photo.bytes, {
      status: 200,
      headers: {
        'Content-Type': photo.type,
        'Content-Length': String(photo.bytes.byteLength),
        'Content-Security-Policy': MEDIA_CSP,
        // Never cached: the address is the same for every account that uses this browser.
        'Cache-Control': 'private, no-store',
      },
    });
  });
}
