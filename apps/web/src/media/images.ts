/**
 * Getting a photo ready to upload, in the browser: decode it (turned upright
 * from its EXIF orientation), scale it down to at most FULL_MAX pixels on the
 * long side, re-encode it as JPEG, and make a THUMB_MAX thumbnail. The planning
 * is pure (tested); `preparePhoto` needs a browser (createImageBitmap, canvas).
 *
 * Every photo becomes a JPEG: small, shown by every browser, and with no
 * EXIF block (re-encoding drops location and camera data). Transparency in a
 * PNG is painted on white.
 */

/** Longest side of the stored photo, in pixels. */
export const FULL_MAX = 2048;
/** Longest side of the thumbnail (cards, lists, the strip), in pixels. */
export const THUMB_MAX = 320;
export const FULL_QUALITY = 0.85;
export const THUMB_QUALITY = 0.8;
/** Files larger than this are refused before decoding (a phone photo is far smaller). */
export const MAX_SOURCE_BYTES = 60 * 1024 * 1024;

export interface Size {
  width: number;
  height: number;
}

/**
 * The size an image of `w`×`h` is drawn at so its long side is at most `max`
 * (never enlarged; at least 1×1; whole pixels, aspect ratio kept as closely as
 * rounding allows).
 */
export function fitWithin(w: number, h: number, max: number): Size {
  if (!(w > 0) || !(h > 0) || !Number.isFinite(w) || !Number.isFinite(h)) return { width: 0, height: 0 };
  const long = Math.max(w, h);
  if (long <= max) return { width: Math.round(w), height: Math.round(h) };
  const k = max / long;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** Sizes of the stored photo and its thumbnail. */
export function planPhoto(w: number, h: number): { full: Size; thumb: Size } {
  return { full: fitWithin(w, h, FULL_MAX), thumb: fitWithin(w, h, THUMB_MAX) };
}

export type SourceKind = 'jpeg' | 'png' | 'webp' | 'gif' | 'heic' | 'avif' | 'bmp' | 'unsupported';

const BY_TYPE: Record<string, SourceKind> = {
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/pjpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heic',
  'image/heic-sequence': 'heic',
  'image/heif-sequence': 'heic',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};
const BY_EXT: Record<string, SourceKind> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  jfif: 'jpeg',
  png: 'png',
  webp: 'webp',
  gif: 'gif',
  heic: 'heic',
  heif: 'heic',
  avif: 'avif',
  bmp: 'bmp',
};

/**
 * What kind of image a chosen file is, from its type, else its name (phones
 * sometimes send HEIC photos with an empty type). Not an image → 'unsupported'.
 */
export function sourceKind(file: { type: string; name?: string }): SourceKind {
  const t = file.type.trim().toLowerCase();
  if (t && BY_TYPE[t]) return BY_TYPE[t];
  if (t && !t.startsWith('image/') && t !== 'application/octet-stream') return 'unsupported';
  const ext = /\.([A-Za-z0-9]{2,5})$/.exec(file.name ?? '')?.[1]?.toLowerCase();
  return (ext && BY_EXT[ext]) || 'unsupported';
}

/** The kind of an image from its first bytes (for photos fetched from the old site). */
export function sniffKind(head: Uint8Array): SourceKind {
  const b = head;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8] ?? 0, b[9] ?? 0, b[10] ?? 0, b[11] ?? 0);
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'heic';
    if (/^avi[fs]$/.test(brand)) return 'avif';
  }
  return 'unsupported';
}

export type PhotoProblemCode = 'not-image' | 'heic' | 'undecodable' | 'too-large' | 'encode';

/** Why a file cannot be made into a photo (shown to the user through i18n by code). */
export class PhotoProblem extends Error {
  constructor(readonly code: PhotoProblemCode) {
    super(code);
    this.name = 'PhotoProblem';
  }
}

export interface PreparedPhoto {
  full: Blob;
  thumb: Blob;
  width: number;
  height: number;
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

function canvasOf(size: Size): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(size.width, size.height);
  const c = document.createElement('canvas');
  c.width = size.width;
  c.height = size.height;
  return c;
}

async function encode(canvas: AnyCanvas, quality: number): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/jpeg', quality });
  return new Promise((resolve, reject) => {
    (canvas as HTMLCanvasElement).toBlob((b) => (b ? resolve(b) : reject(new PhotoProblem('encode'))), 'image/jpeg', quality);
  });
}

function draw(source: ImageBitmap, size: Size): AnyCanvas {
  const canvas = canvasOf(size);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new PhotoProblem('encode');
  ctx.fillStyle = '#ffffff'; // JPEG has no transparency
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, size.width, size.height);
  return canvas;
}

/**
 * Decodes, turns upright, scales and re-encodes a photo (see the module doc).
 * Throws PhotoProblem: 'not-image', 'heic' (a HEIC photo this browser cannot
 * open), 'undecodable', 'too-large', 'encode'.
 */
export async function preparePhoto(file: Blob & { name?: string }): Promise<PreparedPhoto> {
  if (file.size > MAX_SOURCE_BYTES) throw new PhotoProblem('too-large');
  let kind = sourceKind({ type: file.type, name: file.name ?? '' });
  if (kind === 'unsupported') {
    kind = sniffKind(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
    if (kind === 'unsupported') throw new PhotoProblem('not-image');
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new PhotoProblem(kind === 'heic' ? 'heic' : 'undecodable');
  }
  try {
    const plan = planPhoto(bitmap.width, bitmap.height);
    if (plan.full.width === 0) throw new PhotoProblem('undecodable');
    const full = await encode(draw(bitmap, plan.full), FULL_QUALITY);
    const thumb = await encode(draw(bitmap, plan.thumb), THUMB_QUALITY);
    return { full, thumb, width: plan.full.width, height: plan.full.height };
  } finally {
    bitmap.close();
  }
}
