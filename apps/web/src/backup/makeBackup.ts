/** Collects a backup on this device: the server's export of the tree, then every photo. */
import type { Id } from '@ft/core';
import { importJson } from '@ft/import-export/portable';
import { api, ApiError } from '../api/client';
import { createNamer, DEFAULT_VARIANT } from '../domain/culture';
import { realPersons } from '../domain/roles';
import { fetchMedia } from '../media/cache';
import { mediaFileName, readmeText, storedMedia, TREE_FILE } from './format';
import { writeZip, type ZipFile } from './zip';

const AT_ONCE = 4;
const TRIES = 3;

export interface Backup {
  file: Blob;
  people: number;
  photos: number;
  /** Photos that could not be fetched, and are not in the file. */
  missing: number;
}

export async function makeBackup(treeId: string, opts: { signal: AbortSignal; onProgress(done: number, total: number): void }): Promise<Backup> {
  const { signal, onProgress } = opts;
  const res = await api.file('exportTree', { params: { id: treeId }, query: { format: 'json' }, signal });
  const text = await res.text();
  // Reading it back proves that this very file can be imported.
  const state = importJson(text);
  const namer = createNamer(state, DEFAULT_VARIANT);
  const media = storedMedia(state);
  const got = new Map<Id, Blob>();
  let done = 0;
  onProgress(0, media.length);
  const waiting = [...media];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let m = waiting.shift(); m; m = waiting.shift()) {
        for (let i = 1; i <= TRIES; i++) {
          signal.throwIfAborted();
          try {
            got.set(m.id, await fetchMedia(treeId, m.id, 'full', signal));
            break;
          } catch (err) {
            signal.throwIfAborted();
            if (err instanceof ApiError && err.code === 'not-found') break;
            if (i < TRIES) await new Promise((r) => setTimeout(r, i * 1000));
          }
        }
        onProgress(++done, media.length);
      }
    }),
  );
  const now = new Date();
  const people = realPersons(state).length;
  const files: ZipFile[] = [
    { name: 'README.txt', data: new Blob([readmeText(state.settings.name, now, { people, photos: got.size })]) },
    { name: TREE_FILE, data: new Blob([text]) },
  ];
  for (const m of media) {
    const data = got.get(m.id);
    if (data) files.push({ name: mediaFileName(m, namer(m.personIds[0] ?? '')), data });
  }
  const file = await writeZip(files, now);
  signal.throwIfAborted();
  return { file, people, photos: got.size, missing: media.length - got.size };
}
