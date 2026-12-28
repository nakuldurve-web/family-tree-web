/**
 * A tiny router over the History API. The app's routes avoid every path the API Worker
 * owns (/auth, /me, /trees, /invites, /invite, /media, /public, /health), because the
 * Worker serves the API and this app from one origin.
 *
 * Routes:
 *   /                          home (tree list); also /?invite=CODE, /?used-invite=CODE and /?signin-error=CODE
 *   /signin                    sign-in (optional ?next=/path to return to)
 *   /t/:treeId                 a tree
 *   /t/:treeId/p/:personId     a tree with a person open
 *   /join/:code                an invitation
 *   /help                      help and FAQ (/help#question; no sign-in needed)
 */
import { useSyncExternalStore } from 'react';
import { GOOGLE_SIGNIN_ERRORS, InviteCodeSchema, IdSchema, type GoogleSignInError } from '@ft/api-contract';

export type Route =
  /** `usedInvite`: the code of an invitation that is used up or expired, which brought them here. */
  | { name: 'home'; signinError?: GoogleSignInError | 'unknown'; usedInvite?: string }
  | { name: 'signin'; next: string }
  | { name: 'tree'; treeId: string; personId?: string }
  | { name: 'join'; code: string }
  | { name: 'help' }
  | { name: 'not-found' };

/**
 * A safe in-app path to return to after sign-in: same-origin, starting with one "/" (never
 * "//" or "/\", which browsers read as another host), and not a server path.
 */
export function safeNext(next: string | null | undefined): string {
  if (typeof next !== 'string' || next.length === 0 || next.length > 512) return '/';
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  if (/[\u0000-\u001f\\]/.test(next)) return '/';
  const r = parseRoute(next.split('?')[0] ?? '/', next.includes('?') ? next.slice(next.indexOf('?')) : '');
  return r.name === 'not-found' || r.name === 'signin' ? '/' : next;
}

const decode = (s: string): string | null => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};

/** Parses a pathname and query string into a Route. */
export function parseRoute(pathname: string, search = ''): Route {
  const q = new URLSearchParams(search);
  const segs = pathname.split('/').filter((s) => s.length > 0);
  if (segs.length === 0) {
    const invite = q.get('invite');
    if (invite !== null && InviteCodeSchema.safeParse(invite).success) return { name: 'join', code: invite };
    const used = q.get('used-invite');
    if (used !== null && InviteCodeSchema.safeParse(used).success) return { name: 'home', usedInvite: used };
    const err = q.get('signin-error');
    if (err !== null) {
      const known = (GOOGLE_SIGNIN_ERRORS as readonly string[]).includes(err) ? (err as GoogleSignInError) : 'unknown';
      return { name: 'home', signinError: known };
    }
    return { name: 'home' };
  }
  const [a, b, c, d] = segs.map(decode);
  if (segs.some((s) => decode(s) === null)) return { name: 'not-found' };
  if (a === 'signin' && segs.length === 1) return { name: 'signin', next: safeNext(q.get('next')) };
  if (a === 'help' && segs.length === 1) return { name: 'help' };
  if (a === 'join' && segs.length === 2 && b && InviteCodeSchema.safeParse(b).success) return { name: 'join', code: b };
  if (a === 't' && b && IdSchema.safeParse(b).success) {
    if (segs.length === 2) return { name: 'tree', treeId: b };
    if (segs.length === 4 && c === 'p' && d && IdSchema.safeParse(d).success) return { name: 'tree', treeId: b, personId: d };
  }
  return { name: 'not-found' };
}

/** The path of a route (inverse of parseRoute). */
export function routePath(r: Route): string {
  switch (r.name) {
    case 'home':
      return r.usedInvite ? `/?used-invite=${encodeURIComponent(r.usedInvite)}` : '/';
    case 'signin':
      return r.next && r.next !== '/' ? `/signin?next=${encodeURIComponent(r.next)}` : '/signin';
    case 'tree':
      return r.personId ? `/t/${encodeURIComponent(r.treeId)}/p/${encodeURIComponent(r.personId)}` : `/t/${encodeURIComponent(r.treeId)}`;
    case 'join':
      return `/join/${encodeURIComponent(r.code)}`;
    case 'help':
      return '/help';
    case 'not-found':
      return '/';
  }
}

// ───────────── browser binding ─────────────

const listeners = new Set<() => void>();
let current = typeof location !== 'undefined' ? location.pathname + location.search : '/';

function refresh(): void {
  const next = location.pathname + location.search;
  if (next === current) return;
  current = next;
  for (const l of listeners) l();
}

if (typeof window !== 'undefined') window.addEventListener('popstate', refresh);

/** Goes to an in-app path (pushes a history entry unless `replace`). */
export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  if (opts.replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  refresh();
  window.scrollTo?.(0, 0);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The current path and query, re-rendering on navigation. */
export function useLocationKey(): string {
  return useSyncExternalStore(subscribe, () => current, () => '/');
}

export function currentPath(): string {
  return current;
}
