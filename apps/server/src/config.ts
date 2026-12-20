import type { Env } from './env';
import { ApiError } from './http/errors';

/** Shortest SESSION_SECRET accepted (it keys HMACs; a short secret is a configuration error). */
export const MIN_SECRET_LENGTH = 32;

/** The HMAC secret, or 'unavailable' when it is missing or too short (fail closed). */
export function sessionSecret(env: Pick<Env, 'SESSION_SECRET'>): string {
  const s = env.SESSION_SECRET;
  if (typeof s !== 'string' || s.length < MIN_SECRET_LENGTH) {
    console.error(`[config] SESSION_SECRET is missing or shorter than ${MIN_SECRET_LENGTH} characters`);
    throw new ApiError('unavailable', 'the server is not configured');
  }
  return s;
}

const originCache = new Map<string, string>();

/** The web app's origin, normalised (scheme://host[:port]). */
export function appOrigin(env: Pick<Env, 'APP_ORIGIN'>): string {
  let o = originCache.get(env.APP_ORIGIN);
  if (o === undefined) {
    o = new URL(env.APP_ORIGIN).origin;
    originCache.set(env.APP_ORIGIN, o);
  }
  return o;
}
