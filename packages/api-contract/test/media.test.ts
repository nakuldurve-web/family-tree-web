import { describe, expect, it } from 'vitest';
import { checkMediaUpload, MEDIA_KIND_MIMES, MEDIA_KINDS, MEDIA_MAX_BYTES, MEDIA_MIME_TYPES, mediaKindForMime, MediaMimeSchema } from '../src/index';

describe('media policy', () => {
  it('allow-lists exactly the planned MIME types', () => {
    expect([...MEDIA_MIME_TYPES].sort()).toEqual(
      ['application/pdf', 'audio/mp4', 'audio/mpeg', 'audio/webm', 'image/heic', 'image/jpeg', 'image/png', 'image/webp'].sort(),
    );
  });

  it('assigns every allow-listed type to some kind and only allow-listed types to kinds', () => {
    const used = new Set(MEDIA_KINDS.flatMap((k) => [...MEDIA_KIND_MIMES[k]]));
    expect([...used].sort()).toEqual([...MEDIA_MIME_TYPES].sort());
  });

  it('has a size limit for every kind, with video disabled', () => {
    for (const k of MEDIA_KINDS) expect(MEDIA_MAX_BYTES[k]).toBeGreaterThanOrEqual(0);
    expect(MEDIA_MAX_BYTES.video).toBe(0);
    expect(MEDIA_KIND_MIMES.video).toEqual([]);
  });

  it('checkMediaUpload accepts allowed uploads up to the limit', () => {
    expect(checkMediaUpload('photo', 'image/png', MEDIA_MAX_BYTES.photo)).toEqual({ ok: true, mime: 'image/png' });
    expect(checkMediaUpload('document', 'Application/PDF', 1)).toEqual({ ok: true, mime: 'application/pdf' });
    expect(checkMediaUpload('audio', 'audio/mpeg', 10)).toEqual({ ok: true, mime: 'audio/mpeg' });
  });

  it('checkMediaUpload explains refusals', () => {
    expect(checkMediaUpload('photo', 'image/png', MEDIA_MAX_BYTES.photo + 1)).toMatchObject({ ok: false, code: 'payload-too-large' });
    expect(checkMediaUpload('photo', 'application/pdf', 10)).toMatchObject({ ok: false, code: 'unsupported-media-type' });
    expect(checkMediaUpload('photo', 'image/svg+xml', 10)).toMatchObject({ ok: false, code: 'unsupported-media-type' });
    expect(checkMediaUpload('video', 'video/mp4', 10)).toMatchObject({ ok: false, code: 'unsupported-media-type' });
    expect(checkMediaUpload('photo', 'image/png', 0)).toMatchObject({ ok: false, code: 'invalid-size' });
    expect(checkMediaUpload('photo', 'image/png', 2.5)).toMatchObject({ ok: false, code: 'invalid-size' });
  });

  it('mediaKindForMime picks the default kind', () => {
    expect(mediaKindForMime('image/jpeg')).toBe('photo');
    expect(mediaKindForMime('application/pdf')).toBe('document');
    expect(mediaKindForMime('AUDIO/WEBM')).toBe('audio');
    expect(mediaKindForMime('video/mp4')).toBeNull();
  });

  it('MediaMimeSchema normalises case and whitespace', () => {
    expect(MediaMimeSchema.parse(' Image/WebP ')).toBe('image/webp');
    expect(MediaMimeSchema.safeParse('image/gif').success).toBe(false);
  });
});
