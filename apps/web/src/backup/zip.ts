/**
 * A small ZIP reader and writer for backups. Writing stores files as they are (photos are
 * compressed already); reading also takes compressed entries, as a computer writes them when
 * someone unpacks a backup and packs it again. No encryption, no ZIP64 (4 GB, 65,535 files).
 */

export interface ZipFile {
  name: string;
  data: Blob;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
/** File names are UTF-8. */
const UTF8 = 0x0800;

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = MAX32;
  for (let i = 0; i < bytes.length; i++) c = (TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return (c ^ MAX32) >>> 0;
}

function record(size: number, fill: (v: DataView) => void): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  fill(new DataView(out.buffer));
  return out;
}

export async function writeZip(files: readonly ZipFile[], now = new Date()): Promise<Blob> {
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts: BlobPart[] = [];
  const central: BlobPart[] = [];
  let offset = 0;
  let centralSize = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const crc = crc32(new Uint8Array(await f.data.arrayBuffer()));
    // The fields both headers share, from "version needed" to "extra field length".
    const shared = (v: DataView, at: number) => {
      v.setUint16(at, 20, true);
      v.setUint16(at + 2, UTF8, true);
      v.setUint16(at + 6, time, true);
      v.setUint16(at + 8, date, true);
      v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, f.data.size, true);
      v.setUint32(at + 18, f.data.size, true);
      v.setUint16(at + 22, name.length, true);
    };
    const start = offset;
    parts.push(
      record(30, (v) => {
        v.setUint32(0, LOCAL, true);
        shared(v, 4);
      }),
      name,
      f.data,
    );
    offset += 30 + name.length + f.data.size;
    central.push(
      record(46, (v) => {
        v.setUint32(0, CENTRAL, true);
        v.setUint16(4, 20, true);
        shared(v, 6);
        v.setUint32(42, start, true);
      }),
      name,
    );
    centralSize += 46 + name.length;
    if (offset + centralSize > MAX32) throw new Error('This backup is larger than 4 GB.');
  }
  if (files.length > MAX16) throw new Error('This backup has too many files.');
  const end = record(22, (v) => {
    v.setUint32(0, END, true);
    v.setUint16(8, files.length, true);
    v.setUint16(10, files.length, true);
    v.setUint32(12, centralSize, true);
    v.setUint32(16, offset, true);
  });
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

export interface ZipEntry {
  name: string;
  /** Unpacked size in bytes, as the archive states it. */
  size: number;
  read(type?: string): Promise<Blob>;
}

export class ZipError extends Error {}

/** The files of an archive (folders left out); their contents are read when asked for. Throws ZipError. */
export async function readZip(zip: Blob): Promise<ZipEntry[]> {
  const view = async (from: number, to: number) => new DataView(await zip.slice(Math.max(0, from), to).arrayBuffer());
  const tailAt = Math.max(0, zip.size - 22 - MAX16);
  const tail = await view(tailAt, zip.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== END) end--;
  if (end < 0) throw new ZipError('not a zip file, or cut short');
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const at = tail.getUint32(end + 16, true);
  if (at === MAX32 || at + size > zip.size) throw new ZipError('damaged or unsupported zip file');
  const dir = await view(at, at + size);
  const out: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== CENTRAL) throw new ZipError('damaged zip file');
    const flags = dir.getUint16(p + 8, true);
    const method = dir.getUint16(p + 10, true);
    const crc = dir.getUint32(p + 16, true);
    const packed = dir.getUint32(p + 20, true);
    const unpacked = dir.getUint32(p + 24, true);
    const nameLength = dir.getUint16(p + 28, true);
    const next = p + 46 + nameLength + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
    const local = dir.getUint32(p + 42, true);
    if (next > dir.byteLength) throw new ZipError('damaged zip file');
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, nameLength));
    p = next;
    if (name.endsWith('/')) continue;
    out.push({
      name,
      size: unpacked,
      async read(type = '') {
        if (flags & 1) throw new ZipError('the zip file has a password');
        const head = await view(local, local + 30);
        if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw new ZipError('damaged zip file');
        const from = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const raw = zip.slice(from, from + packed, type);
        if (method !== 0 && method !== 8) throw new ZipError('unsupported compression');
        const bytes = method === 0 ? new Uint8Array(await raw.arrayBuffer()) : await inflate(raw, unpacked);
        if (bytes.length !== unpacked || crc32(bytes) !== crc) throw new ZipError('damaged zip file');
        return new Blob([bytes], { type });
      },
    });
  }
  return out;
}

/** Unpacks at most `size` bytes, so that a small file cannot fill the memory. */
async function inflate(raw: Blob, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read().catch(() => {
      throw new ZipError('damaged zip file');
    });
    if (done) break;
    total += value.length;
    if (total > size) {
      void reader.cancel();
      throw new ZipError('damaged zip file');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
