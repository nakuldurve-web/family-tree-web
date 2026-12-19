/**
 * Upload policy for media: which MIME types each kind accepts and how large an
 * upload may be. Stored MediaItem records accept any well-formed MIME type (see
 * MediaItemSchema); this allow-list applies to new uploads only.
 *
 * This is the format and size policy only. Whether a tree may upload a kind at
 * all (e.g. video only on a paid plan, storage quotas) is decided by the server,
 * which answers the upload-url request with 'plan-required' or 'quota-exceeded'.
 */
import { z } from 'zod';
import type { MediaKind } from '@ft/core';

export const MEDIA_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'application/pdf',
  'audio/mpeg',
  'audio/mp4',
  'audio/webm',
  'video/mp4',
  'video/webm',
  'video/quicktime',
] as const;
export type MediaMime = (typeof MEDIA_MIME_TYPES)[number];

/** An allow-listed MIME type; input is trimmed and lower-cased first (MIME types are case-insensitive). */
export const MediaMimeSchema = z.string().trim().toLowerCase().pipe(z.enum(MEDIA_MIME_TYPES));

const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'] as const satisfies readonly MediaMime[];

/**
 * MIME types accepted per kind. Documents may be scans (images) as well as PDFs.
 * Video takes MP4, WebM and QuickTime (what phones record); 'audio/mp4' stays audio.
 */
export const MEDIA_KIND_MIMES: { readonly [K in MediaKind]: readonly MediaMime[] } = {
  photo: IMAGE_MIMES,
  document: ['application/pdf', ...IMAGE_MIMES],
  audio: ['audio/mpeg', 'audio/mp4', 'audio/webm'],
  video: ['video/mp4', 'video/webm', 'video/quicktime'],
};

const MiB = 1024 * 1024;

/** Largest single video upload (200 MiB): a few minutes of phone video. Plan gating is the server's. */
export const MAX_VIDEO_BYTES = 200 * MiB;

/** Largest single upload per kind, in bytes. */
export const MEDIA_MAX_BYTES: { readonly [K in MediaKind]: number } = {
  photo: 20 * MiB,
  document: 25 * MiB,
  audio: 50 * MiB,
  video: MAX_VIDEO_BYTES,
};

export type MediaUploadCheck =
  | { ok: true; mime: MediaMime }
  | { ok: false; code: 'unsupported-media-type' | 'payload-too-large' | 'invalid-size'; message: string };

function isMediaMime(v: string): v is MediaMime {
  return (MEDIA_MIME_TYPES as readonly string[]).includes(v);
}

/** Checks an upload against the allow-list and size limit for its kind. Pure. */
export function checkMediaUpload(kind: MediaKind, mime: string, bytes: number): MediaUploadCheck {
  const m = mime.trim().toLowerCase();
  const allowed = MEDIA_KIND_MIMES[kind];
  if (allowed.length === 0) return { ok: false, code: 'unsupported-media-type', message: `${kind} uploads are not supported yet` };
  if (!isMediaMime(m) || !allowed.includes(m)) {
    return { ok: false, code: 'unsupported-media-type', message: `${kind} uploads must be one of ${allowed.join(', ')}` };
  }
  if (!Number.isInteger(bytes) || bytes < 1) return { ok: false, code: 'invalid-size', message: 'bytes must be a positive integer' };
  const max = MEDIA_MAX_BYTES[kind];
  if (bytes > max) return { ok: false, code: 'payload-too-large', message: `${kind} uploads may be at most ${max} bytes` };
  return { ok: true, mime: m };
}

/** The kind an allow-listed MIME type is uploaded as by default (images → photo), or null. */
export function mediaKindForMime(mime: string): MediaKind | null {
  const m = mime.trim().toLowerCase();
  if (!isMediaMime(m)) return null;
  const order: readonly MediaKind[] = ['photo', 'document', 'audio', 'video'];
  return order.find((k) => MEDIA_KIND_MIMES[k].includes(m)) ?? null;
}
