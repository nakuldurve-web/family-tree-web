/**
 * Uploading a prepared photo through the server's media protocol
 * (@ft/api-contract MEDIA_UPLOAD_METHOD): one upload URL for the photo and one
 * for its thumbnail (each reserves quota), a PUT of each file, then the caller
 * submits the MediaItem (domain/photos.ts newPhotoRecord). Loaded with the
 * photo flows, not in the main bundle.
 */
import type { Id } from '@ft/core';
import { api, ApiError } from '../api/client';
import type { UploadedPhoto } from '../domain/photos';
import type { PreparedPhoto } from './images';

/** PUTs a file to a signed upload URL, reporting progress (0..1). Throws ApiError. */
export function putFile(url: string, blob: Blob, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<{ bytes: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', blob.type || 'image/jpeg');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: unknown;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const bytes = (body as { bytes?: unknown } | undefined)?.bytes;
        resolve({ bytes: typeof bytes === 'number' ? bytes : blob.size });
        return;
      }
      const err = (body as { error?: { code?: string; message?: string } } | undefined)?.error;
      reject(new ApiError((err?.code as ApiError['code']) ?? 'bad-request', err?.message ?? `upload failed (${xhr.status})`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('network', 'upload failed', 0));
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(blob);
  });
}

/**
 * Reserves and uploads a photo and its thumbnail for `personIds`. Progress
 * counts the photo's bytes (the thumbnail is small). Throws ApiError (quota,
 * type, rate limit …) or AbortError.
 */
export async function uploadPhoto(
  treeId: string,
  photo: PreparedPhoto,
  personIds: Id[],
  opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<UploadedPhoto> {
  const reserve = (blob: Blob) =>
    api.call('mediaUploadUrl', {
      params: { id: treeId },
      body: { kind: 'photo', mime: 'image/jpeg', bytes: blob.size, personIds },
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  const main = await reserve(photo.full);
  const thumb = await reserve(photo.thumb);
  const fullDone = await putFile(main.uploadUrl, photo.full, (f) => opts.onProgress?.(f * 0.95), opts.signal);
  const thumbDone = await putFile(thumb.uploadUrl, photo.thumb, undefined, opts.signal);
  opts.onProgress?.(1);
  return { mediaId: main.mediaId, storageKey: main.storageKey, bytes: fullDone.bytes, thumb: { storageKey: thumb.storageKey, bytes: thumbDone.bytes } };
}

/** Fetches a photo from the old family site through the server (owner and admins). Throws ApiError or AbortError. */
export async function fetchRemote(treeId: string, url: string, signal?: AbortSignal): Promise<Blob> {
  const res = await api.file('fetchRemoteMedia', { params: { id: treeId }, body: { url }, ...(signal ? { signal } : {}) });
  return res.blob();
}
