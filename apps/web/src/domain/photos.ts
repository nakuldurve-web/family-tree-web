/**
 * Photos in the viewer's copy of the tree: which photos a person has, which is
 * their profile photo, and the ops that change them. The copy is already the
 * viewer's projection, so every photo here is one they may see; a profile
 * choice lives on the photo (MediaItem.profileFor), so a hidden photo can never
 * be shown as anyone's avatar.
 */
import type { Audience, Id, MediaItem, OpBody, TreeState, UserId } from '@ft/core';

const live = (m: MediaItem): boolean => m.deletedAt === undefined;
const inPrivateStorage = (m: MediaItem): boolean => !m.storageKey.startsWith('external:');

/** Oldest first, then by id (stable). */
const byAge = (a: MediaItem, b: MediaItem): number => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The photos of a person the viewer can open (not deleted, stored privately), oldest first. */
export function photosOf(state: TreeState, personId: Id): MediaItem[] {
  return Object.values(state.media)
    .filter((m) => live(m) && m.kind === 'photo' && inPrivateStorage(m) && m.personIds.includes(personId))
    .sort(byAge);
}

/**
 * The person's profile photo: the newest photo chosen for them (profileFor),
 * else their first photo; null when they have none the viewer can see.
 */
export function profilePhotoOf(state: TreeState, personId: Id): MediaItem | null {
  const photos = photosOf(state, personId);
  const chosen = photos.filter((m) => m.profileFor?.includes(personId));
  return chosen.length > 0 ? (chosen[chosen.length - 1] as MediaItem) : (photos[0] ?? null);
}

/** Profile photo per person, for every person who has one (one pass over the media). */
export function profilePhotoMap(state: TreeState): Map<Id, MediaItem> {
  const byPerson = new Map<Id, MediaItem[]>();
  for (const m of Object.values(state.media)) {
    if (!live(m) || m.kind !== 'photo' || !inPrivateStorage(m)) continue;
    for (const p of m.personIds) {
      const list = byPerson.get(p);
      if (list) list.push(m);
      else byPerson.set(p, [m]);
    }
  }
  const out = new Map<Id, MediaItem>();
  for (const [p, list] of byPerson) {
    list.sort(byAge);
    const chosen = list.filter((m) => m.profileFor?.includes(p));
    out.set(p, chosen.length > 0 ? (chosen[chosen.length - 1] as MediaItem) : (list[0] as MediaItem));
  }
  return out;
}

/**
 * Makes `mediaId` the person's profile photo: adds them to its profileFor and
 * takes them off every other photo of theirs the viewer holds (one batch, so
 * undo puts everything back). Null when it already is the only choice.
 */
export function setProfilePhotoOp(state: TreeState, mediaId: Id, personId: Id): OpBody | null {
  const target = state.media[mediaId];
  if (!target || !target.personIds.includes(personId)) return null;
  const ops: OpBody[] = [];
  for (const m of photosOf(state, personId)) {
    if (m.id === mediaId || !m.profileFor?.includes(personId)) continue;
    const rest = m.profileFor.filter((p) => p !== personId);
    ops.push(rest.length > 0 ? { type: 'entity.patch', entity: 'media', id: m.id, patch: { profileFor: rest } } : { type: 'entity.patch', entity: 'media', id: m.id, patch: {}, unset: ['profileFor'] });
  }
  if (!target.profileFor?.includes(personId)) {
    ops.push({ type: 'entity.patch', entity: 'media', id: mediaId, patch: { profileFor: [...(target.profileFor ?? []), personId] } });
  }
  if (ops.length === 0) return null;
  return ops.length === 1 ? (ops[0] as OpBody) : { type: 'batch', ops };
}

export function captionOp(mediaId: Id, caption: string): OpBody {
  const c = caption.trim();
  return c ? { type: 'entity.patch', entity: 'media', id: mediaId, patch: { caption: c } } : { type: 'entity.patch', entity: 'media', id: mediaId, patch: {}, unset: ['caption'] };
}

/** Audience choices offered for a photo; 'default' follows the people's own setting. */
export type PhotoAudience = 'default' | 'members' | 'editors' | 'admins' | 'self';

export function audienceOf(m: MediaItem): PhotoAudience | 'custom' {
  const a = m.audience;
  if (a === undefined) return 'default';
  return typeof a === 'string' ? a : 'custom';
}

export function audienceOp(mediaId: Id, choice: PhotoAudience): OpBody {
  return choice === 'default'
    ? { type: 'entity.patch', entity: 'media', id: mediaId, patch: {}, unset: ['audience'] }
    : { type: 'entity.patch', entity: 'media', id: mediaId, patch: { audience: choice as Audience } };
}

export interface UploadedPhoto {
  mediaId: Id;
  storageKey: string;
  bytes: number;
  thumb?: { storageKey: string; bytes: number };
}

/** The record of a newly uploaded photo (authored by the uploader, as core requires). */
export function newPhotoRecord(
  up: UploadedPhoto,
  opts: { personIds: Id[]; uploadedBy: UserId; now: number; caption?: string; sourceHash?: string; profileFor?: Id[] },
): MediaItem {
  return {
    id: up.mediaId,
    kind: 'photo',
    storageKey: up.storageKey,
    mime: 'image/jpeg',
    bytes: up.bytes,
    personIds: [...opts.personIds],
    ...(opts.caption?.trim() ? { caption: opts.caption.trim() } : {}),
    ...(up.thumb ? { thumb: { storageKey: up.thumb.storageKey, mime: 'image/jpeg', bytes: up.thumb.bytes } } : {}),
    ...(opts.profileFor && opts.profileFor.length > 0 ? { profileFor: [...opts.profileFor] } : {}),
    ...(opts.sourceHash ? { sourceHash: opts.sourceHash } : {}),
    uploadedBy: opts.uploadedBy,
    createdAt: opts.now,
  };
}

/** "sha256:<hex>" of a source address (MediaItem.sourceHash). */
export async function sourceHashOf(url: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url.trim()));
  return `sha256:${[...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Source hashes of every photo already in the viewer's copy (deleted ones too: a deleted copy is not made again). */
export function copiedSources(state: TreeState): Set<string> {
  const out = new Set<string>();
  for (const m of Object.values(state.media)) if (m.sourceHash) out.add(m.sourceHash);
  return out;
}
