/**
 * The backup file (docs/backup-format.md): a ZIP holding
 * - tree.json: the tree as the server exports it (@ft/import-export exportJson);
 * - photos/<name> <media id>.<ext>: every photo and document in the tree;
 * - README.txt: what this is, for whoever finds the file years later.
 */
import type { Id, MediaItem, TermOverride, TreeState, UserId } from '@ft/core';
import { ImportError } from '@ft/import-export/portable';
import type { ZipEntry } from './zip';

export const TREE_FILE = 'tree.json';
/** Largest tree.json read from a backup (the same as MAX_FILE_BYTES of an import). */
const MAX_TREE_BYTES = 64 * 1024 * 1024;

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/avif': 'avif', 'application/pdf': 'pdf', 'video/mp4': 'mp4' };

/** Files in the tree's own storage (not the links to the old family site). */
export function storedMedia(state: TreeState): MediaItem[] {
  return Object.values(state.media)
    .filter((m) => m.deletedAt === undefined && !m.storageKey.startsWith('external:'))
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

/** A name for people, ending in the media id that puts the photo back. */
export function mediaFileName(m: MediaItem, name: string): string {
  const clean = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `photos/${clean ? `${clean} ` : ''}${m.id}.${EXT[m.mime] ?? 'bin'}`;
}

export function backupFileName(treeName: string, now: Date, ext: 'zip' | 'xlsx' = 'zip'): string {
  const clean = treeName.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${clean || 'Family tree'} backup ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.${ext}`;
}

export function readmeText(treeName: string, now: Date, counts: { people: number; photos: number }): string {
  return [
    `Backup of the family tree "${treeName}", made on ${now.toISOString().slice(0, 10)}.`,
    `${counts.people} people, ${counts.photos} photos.`,
    '',
    'To put it back: sign in, create a new family tree, choose "Import a family file" and pick this zip file.',
    'Keep the zip file as it is. It holds private details of living people, so keep it somewhere safe.',
    '',
    'tree.json   The family: plain text in JSON. Under "state":',
    '              persons        one entry per person: id, sex, living or not',
    '              names          first name, middle name, surname, nickname; kind is birth or married; personId says whose',
    '              parentLinks    childId and parentId',
    '              unions         couples: the two partners, and current, divorced or widowed',
    '              events         births, deaths, marriages, homes, with dates and placeId',
    '              places         towns and addresses',
    '              attributes     other details, such as email addresses',
    '              notes          notes, and the links to photo albums',
    '              termOverrides  the family\'s own words for relatives',
    '              media          one entry per photo: whose it is, its caption',
    'photos/     The photos. The code at the end of each file name is the id of its entry under "media".',
    '',
    'Not included: who has joined the tree and what each of them may do, invitations, photos that are only linked (Google Drive),',
    'and details that relatives keep to themselves.',
    '',
  ].join('\r\n');
}

/** A photo of a backup, with what the tree knew about it. */
export interface BackupPhoto {
  media: MediaItem;
  /** Throws ZipError when the file is damaged. */
  load(): Promise<Blob>;
}

/** The entries of a backup, also when it was unpacked and packed again inside a folder. */
export async function openBackup(entries: readonly ZipEntry[]): Promise<{ json: Uint8Array; files: Map<Id, ZipEntry> }> {
  const own = entries.filter((e) => !e.name.startsWith('__MACOSX/'));
  const tree = own.filter((e) => e.name === TREE_FILE || e.name.endsWith(`/${TREE_FILE}`)).sort((a, b) => a.name.length - b.name.length)[0];
  if (!tree) throw new ImportError('This zip file is not a backup from this app (it has no tree.json).');
  if (tree.size > MAX_TREE_BYTES) throw new ImportError('The tree.json in this zip file is too large.');
  const root = tree.name.slice(0, -TREE_FILE.length);
  const files = new Map<Id, ZipEntry>();
  for (const e of own) {
    if (!e.name.startsWith(`${root}photos/`)) continue;
    const m = /(?:^|[/ ])([^/ ]+)\.\w+$/.exec(e.name);
    if (m) files.set(m[1] as string, e);
  }
  return { json: new Uint8Array(await (await tree.read()).arrayBuffer()), files };
}

/** The photos the backup has a file for, whose people are in it too. */
export function backupPhotos(state: TreeState, files: ReadonlyMap<Id, ZipEntry>): BackupPhoto[] {
  return storedMedia(state).flatMap((media) => {
    const file = files.get(media.id);
    return file && media.kind === 'photo' && media.personIds.length > 0 ? [{ media, load: () => file.read(media.mime) }] : [];
  });
}

/** The family's words for relatives, and the importing user's own ones. */
export function ownTerms(state: TreeState, userId: UserId): TermOverride[] {
  return Object.values(state.termOverrides).filter((o) => o.deletedAt === undefined && (o.scope === 'family' || o.scope.userId === userId));
}
