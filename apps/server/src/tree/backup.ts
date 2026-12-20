/**
 * Nightly backups of a tree to R2, and prefix deletion (used when a tree is
 * deleted). A backup is the whole state (no projection: it is for restoring
 * the tree, never served to members) at `backups/<treeId>/<yyyy-mm-dd>.json`;
 * the newest BACKUPS_KEPT are kept.
 *
 * Version 2 adds `server`: the TreeDO's own records that the state does not
 * hold and whose loss would corrupt or reopen a restored tree. Without them a
 * media item whose file was purged could be restored (a live record without a
 * file), a deleted account's member record and claims would no longer be
 * frozen, a removed member could rejoin through an invite made before their
 * removal, uploads not yet recorded could never be recorded, and the plan
 * would be lost. TreeDO.restoreBackup brings a backup back (versions 1 and 2).
 */
import type { TreeState } from '@ft/core';
import type { UploadRow } from './media-store';
import type { PlanLimits } from './types';

export const BACKUPS_KEPT = 30;
export const BACKUP_FORMAT = 'ft-tree-backup';
export const BACKUP_VERSION = 2;

/** A user id or media id with the server time it was recorded. */
export interface TimedId {
  at: number;
}

/** The TreeDO's server-side records (see the module doc). */
export interface BackupServerRecords {
  plan: PlanLimits;
  departedUsers: Array<TimedId & { userId: string }>;
  memberRemovals: Array<TimedId & { userId: string }>;
  mediaPurged: Array<TimedId & { mediaId: string }>;
  mediaDeletions: Array<TimedId & { mediaId: string }>;
  mediaUploads: UploadRow[];
}

export interface TreeBackup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  treeId: string;
  seq: number;
  takenAt: number;
  state: TreeState;
  server: BackupServerRecords;
}

/** A backup as an older version may have written it (version 1 has no server records). */
export type StoredBackup = Omit<TreeBackup, 'version' | 'server'> & { version: 1 | 2; server?: BackupServerRecords };

/** True when `b` looks like a backup this code can restore. */
export function isRestorableBackup(b: unknown): b is StoredBackup {
  if (typeof b !== 'object' || b === null) return false;
  const x = b as Partial<StoredBackup>;
  return (
    x.format === BACKUP_FORMAT &&
    (x.version === 1 || x.version === 2) &&
    typeof x.treeId === 'string' &&
    Number.isSafeInteger(x.seq) &&
    (x.seq as number) >= 0 &&
    typeof x.state === 'object' &&
    x.state !== null &&
    typeof x.state.settings === 'object' &&
    (x.version === 1 || (typeof x.server === 'object' && x.server !== null))
  );
}

export const backupPrefix = (treeId: string): string => `backups/${treeId}/`;
export const mediaPrefix = (treeId: string): string => `trees/${treeId}/`;

/** UTC calendar date of an epoch-ms time, as yyyy-mm-dd. */
export function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

async function listKeys(bucket: R2Bucket, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
    for (const o of page.objects) keys.push(o.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

/** R2 deletes at most 1000 keys per call. */
const DELETE_BATCH = 1000;

/** Deletes every object under `prefix`. Repeatable: a partial run is finished by the next one. */
export async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<number> {
  if (!prefix.endsWith('/') || prefix.length < 3) throw new Error('refusing to delete a prefix that is not a folder');
  let deleted = 0;
  for (;;) {
    const page = await bucket.list({ prefix, limit: DELETE_BATCH });
    const keys = page.objects.map((o) => o.key);
    if (keys.length === 0) return deleted;
    await bucket.delete(keys);
    deleted += keys.length;
    // Listed again until empty, so objects added meanwhile go too.
  }
}

/** Writes today's backup (replacing one already taken today) and prunes the oldest beyond BACKUPS_KEPT. */
export async function writeBackup(bucket: R2Bucket, b: Omit<TreeBackup, 'format' | 'version'>): Promise<string> {
  const key = `${backupPrefix(b.treeId)}${utcDate(b.takenAt)}.json`;
  const body: TreeBackup = { format: BACKUP_FORMAT, version: BACKUP_VERSION, ...b };
  await bucket.put(key, JSON.stringify(body), {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: { seq: String(b.seq) },
  });
  const keys = (await listKeys(bucket, backupPrefix(b.treeId))).filter((k) => /\/\d{4}-\d{2}-\d{2}\.json$/.test(k)).sort();
  const old = keys.slice(0, Math.max(0, keys.length - BACKUPS_KEPT));
  for (let i = 0; i < old.length; i += DELETE_BATCH) await bucket.delete(old.slice(i, i + DELETE_BATCH));
  return key;
}
