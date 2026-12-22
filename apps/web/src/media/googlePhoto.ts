/**
 * The signed-in user's own Google profile picture, fetched once per page load
 * through the server (the `googlePhoto` route; `me.hasGooglePhoto` says whether
 * there is one). Kept in memory only, for the user it belongs to.
 */
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { Me } from '../session';

interface Entry {
  userId: string;
  photo: Promise<Blob>;
  url?: string;
}

let entry: Entry | null = null;

export function clearGooglePhoto(): void {
  if (entry?.url) URL.revokeObjectURL(entry.url);
  entry = null;
}

function entryFor(userId: string): Entry {
  if (entry?.userId !== userId) {
    clearGooglePhoto();
    const photo = api.file('googlePhoto', {}).then((r) => r.blob());
    photo.catch(() => {}); // each user of the entry handles it
    entry = { userId, photo };
  }
  return entry as Entry;
}

/** The picture's bytes. A failed earlier fetch is tried again. Throws ApiError. */
export async function loadGooglePhoto(userId: string): Promise<Blob> {
  const e = entryFor(userId);
  try {
    return await e.photo;
  } catch {
    if (entry === e) clearGooglePhoto();
    return entryFor(userId).photo;
  }
}

/** An object URL of the picture; null while it loads, when it fails, and when there is none. */
export function useGooglePhoto(me: Me): string | null {
  const userId = me.user.id;
  const has = me.hasGooglePhoto === true;
  const [src, setSrc] = useState<{ userId: string; url: string } | null>(() => (has && entry?.userId === userId && entry.url ? { userId, url: entry.url } : null));
  useEffect(() => {
    if (!has) return;
    let live = true;
    const e = entryFor(userId);
    e.photo
      .then((blob) => {
        if (entry !== e) return;
        e.url ??= URL.createObjectURL(blob);
        if (live) setSrc({ userId, url: e.url });
      })
      .catch(() => {}); // the initial stays
    return () => {
      live = false;
    };
  }, [userId, has]);
  return has && src?.userId === userId ? src.url : null;
}
