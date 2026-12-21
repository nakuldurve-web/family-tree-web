/**
 * Getting media files on screen. Files are private: each needs a signed URL
 * from the server (mediaUrl), valid a few minutes. This module keeps, per tree,
 * media id and variant:
 * - signed URLs until shortly before they expire (`signedUrl`), refreshed on
 *   demand (`force`, after a 403 or 410);
 * - thumbnails as in-memory object URLs (`useThumb`), so avatars on tree
 *   cards and lists load once per session, never expire, and keep pan and
 *   zoom smooth. At most MAX_THUMBS are kept (least recently used go), and
 *   at most THUMB_CONCURRENCY are downloaded at a time.
 * Nothing is persisted: a reload starts empty.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { Id } from '@ft/core';
import { api, ApiError } from '../api/client';

export type Variant = 'full' | 'thumb';

const MAX_THUMBS = 600;
const THUMB_CONCURRENCY = 4;
/** A signed URL is reused until this long before it expires. */
const URL_MARGIN_MS = 30_000;

interface Signed {
  url: string;
  expiresAt: number;
}
const signed = new Map<string, Signed>();
const inflightUrls = new Map<string, Promise<Signed>>();

const key = (treeId: string, mediaId: Id, variant: Variant) => `${treeId}\u0000${mediaId}\u0000${variant}`;

/** A signed URL for a media file (cached; `force` asks for a new one). Throws ApiError. */
export async function signedUrl(treeId: string, mediaId: Id, variant: Variant, opts: { force?: boolean } = {}): Promise<string> {
  const k = key(treeId, mediaId, variant);
  const hit = signed.get(k);
  if (!opts.force && hit && hit.expiresAt - URL_MARGIN_MS > Date.now()) return hit.url;
  let p = inflightUrls.get(k);
  if (!p || opts.force) {
    p = api.call('mediaUrl', { params: { id: treeId, mediaId }, ...(variant === 'thumb' ? { query: { variant: 'thumb' } } : {}) }).then((r) => {
      const s = { url: r.url, expiresAt: r.expiresAt };
      signed.set(k, s);
      return s;
    });
    inflightUrls.set(k, p);
    void p.finally(() => {
      if (inflightUrls.get(k) === p) inflightUrls.delete(k);
    }).catch(() => {});
  }
  return (await p).url;
}

/** Downloads a media file as a Blob, asking for a fresh URL once if the first has expired. */
export async function fetchMedia(treeId: string, mediaId: Id, variant: Variant, signal?: AbortSignal): Promise<Blob> {
  for (let attempt = 0; ; attempt++) {
    const url = await signedUrl(treeId, mediaId, variant, { force: attempt > 0 });
    const res = await fetch(url, { credentials: 'same-origin', ...(signal ? { signal } : {}) });
    if (res.ok) return res.blob();
    if ((res.status === 403 || res.status === 410) && attempt === 0) continue;
    throw new ApiError(res.status === 404 ? 'not-found' : 'bad-response', `media download failed (${res.status})`, res.status);
  }
}

// ───────────── thumbnails as object URLs ─────────────

type ThumbState = { status: 'loading' } | { status: 'ready'; src: string } | { status: 'failed' };
const thumbs = new Map<string, ThumbState>();
const listeners = new Map<string, Set<() => void>>();
const queue: Array<() => Promise<void>> = [];
let running = 0;

function notify(k: string): void {
  for (const l of listeners.get(k) ?? []) l();
}

function pump(): void {
  while (running < THUMB_CONCURRENCY && queue.length > 0) {
    const job = queue.shift() as () => Promise<void>;
    running++;
    void job().finally(() => {
      running--;
      pump();
    });
  }
}

function evict(): void {
  if (thumbs.size <= MAX_THUMBS) return;
  for (const [k, s] of thumbs) {
    if (thumbs.size <= MAX_THUMBS) break;
    if ((listeners.get(k)?.size ?? 0) > 0) continue; // on screen
    if (s.status === 'ready') URL.revokeObjectURL(s.src);
    thumbs.delete(k);
  }
}

function load(treeId: string, mediaId: Id, variant: Variant): void {
  const k = key(treeId, mediaId, variant);
  const cur = thumbs.get(k);
  if (cur) {
    // Most recently used last.
    thumbs.delete(k);
    thumbs.set(k, cur);
    return;
  }
  thumbs.set(k, { status: 'loading' });
  queue.push(async () => {
    try {
      const blob = await fetchMedia(treeId, mediaId, variant);
      thumbs.set(k, { status: 'ready', src: URL.createObjectURL(blob) });
    } catch {
      thumbs.set(k, { status: 'failed' });
    }
    notify(k);
    evict();
  });
  pump();
}

/** Forgets a failed thumbnail so the next use tries again. */
export function retryThumb(treeId: string, mediaId: Id, variant: Variant): void {
  const k = key(treeId, mediaId, variant);
  if (thumbs.get(k)?.status === 'failed') {
    thumbs.delete(k);
    notify(k);
  }
}

const IDLE: ThumbState = { status: 'loading' };

/**
 * A small image of a media item as an object URL (its thumbnail, or the file
 * itself when it has none), or null while loading / when it failed. Nothing
 * is fetched while `mediaId` is null.
 */
export function useThumb(treeId: string, mediaId: Id | null, variant: Variant = 'thumb'): { src: string | null; failed: boolean } {
  const k = mediaId ? key(treeId, mediaId, variant) : '';
  const state = useSyncExternalStore(
    (cb) => {
      if (!k) return () => {};
      let set = listeners.get(k);
      if (!set) listeners.set(k, (set = new Set()));
      set.add(cb);
      return () => {
        set?.delete(cb);
        if (set?.size === 0) listeners.delete(k);
      };
    },
    () => (k ? (thumbs.get(k) ?? IDLE) : IDLE),
  );
  useEffect(() => {
    if (mediaId) load(treeId, mediaId, variant);
  }, [treeId, mediaId, variant, state.status === 'failed' ? 0 : 1]);
  return { src: state.status === 'ready' ? state.src : null, failed: state.status === 'failed' };
}
