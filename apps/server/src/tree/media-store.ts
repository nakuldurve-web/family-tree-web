/**
 * The TreeDO's record of media uploads (its own SQLite tables), and the rules
 * and timings of the upload protocol.
 *
 * media_uploads: one row per upload URL handed out, by media id.
 * - 'reserved': the URL was issued; its bytes count against the tree's quota
 *   until expires_at, when the row lapses (the daily run deletes it).
 * - 'uploading': a PUT is streaming the file to R2 (single use: a second PUT
 *   is refused); it falls back to 'reserved' if the PUT fails.
 * - 'uploaded': the file is in R2 (`bytes` is now its real size) and still
 *   counts against the quota, until a media record is created for it.
 * Reservations and uploads count only while their uploader is a member, and a
 * removed member's upload URLs stop working (TreeDO.mediaUploadBegin).
 * - 'recorded': a MediaItem exists for it; from then on the record counts. A
 *   record removed outright (an undone creation) turns its row back into 'uploaded'.
 * Rows change status inside the commit that creates or removes the record
 * (SqlTreeStore.commit calls mediaCommitHook in its transaction).
 *
 * media_purged: media whose file was deleted from R2 for good (a record
 * deleted for MEDIA_PURGE_AFTER_MS, or an upload nobody recorded within
 * ORPHAN_UPLOAD_TTL_MS). Their records can never be restored or created again.
 * An id is marked before its file is deleted (markPurged), never after: the
 * daily run awaits R2, and a record restored or created in that gap would be
 * live with its file gone. Marks of files R2 failed to delete are taken back.
 *
 * media_deletions: when the server committed the deletion of each deleted
 * media record (its own clock). The retention window counts from this time,
 * never from the record's deletedAt: that comes from the op's HLC, i.e. the
 * client's clock, so a device whose clock is years behind (or a forged op)
 * would otherwise have the file purged at the next daily run, past any undo.
 *
 * When R2 bytes are deleted: deleting a MediaItem frees its quota at once (the
 * quota counts non-deleted records), but its file stays for MEDIA_PURGE_AFTER_MS
 * (after the server saw the deletion) so an undo or restore can bring the item
 * back; then the daily run deletes the file. Deleting the whole tree deletes
 * every file at once (TreeDO.destroy).
 */
import type { MediaItem, OpBody, TreeState } from '@ft/core';
import type { RecordChange } from '@ft/tree-engine';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long an upload URL (and its quota reservation) is valid. */
export const UPLOAD_URL_TTL_MS = 15 * MINUTE;
/** How long a download URL is valid. */
export const DOWNLOAD_URL_TTL_MS = 5 * MINUTE;
/** An uploaded file that no record uses after this long is deleted (unless a pending suggestion holds its record). */
export const ORPHAN_UPLOAD_TTL_MS = 7 * DAY;
/** The file of a deleted media item is kept this long (for undo and restore), then deleted. */
export const MEDIA_PURGE_AFTER_MS = 30 * DAY;
/** A PUT still 'uploading' this long after its URL expired is treated as failed. */
export const STALLED_UPLOAD_GRACE_MS = 60 * MINUTE;
/** Upload URLs one member may hold at once (reserved, uploading or uploaded but not yet recorded). */
export const MAX_OPEN_UPLOADS_PER_USER = 100;

export type UploadStatus = 'reserved' | 'uploading' | 'uploaded' | 'recorded';

export interface UploadRow {
  mediaId: string;
  userId: string;
  kind: string;
  mime: string;
  bytes: number;
  status: UploadStatus;
  expiresAt: number;
  createdAt: number;
  uploadedAt: number | null;
}

interface RawUploadRow extends Record<string, SqlStorageValue> {
  media_id: string;
  user_id: string;
  kind: string;
  mime: string;
  bytes: number;
  status: string;
  expires_at: number;
  created_at: number;
  uploaded_at: number | null;
}

export const MEDIA_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS media_uploads (
    media_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK (bytes >= 0),
    status TEXT NOT NULL CHECK (status IN ('reserved', 'uploading', 'uploaded', 'recorded')),
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    uploaded_at INTEGER
  ) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS media_uploads_status ON media_uploads (status, expires_at)',
  'CREATE INDEX IF NOT EXISTS media_uploads_user ON media_uploads (user_id, status)',
  `CREATE TABLE IF NOT EXISTS media_purged (
    media_id TEXT PRIMARY KEY,
    purged_at INTEGER NOT NULL
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS media_deletions (
    media_id TEXT PRIMARY KEY,
    deleted_at INTEGER NOT NULL
  ) WITHOUT ROWID`,
];

const COLUMNS = 'media_id, user_id, kind, mime, bytes, status, expires_at, created_at, uploaded_at';

function toRow(r: RawUploadRow): UploadRow {
  return {
    mediaId: r.media_id,
    userId: r.user_id,
    kind: r.kind,
    mime: r.mime,
    bytes: r.bytes,
    status: r.status as UploadStatus,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    uploadedAt: r.uploaded_at,
  };
}

/** Every upload row (for backups). */
export function allUploads(sql: SqlStorage): UploadRow[] {
  return sql.exec<RawUploadRow>(`SELECT ${COLUMNS} FROM media_uploads ORDER BY media_id`).toArray().map(toRow);
}

/** Puts back an upload row (restoring a backup). */
export function insertUpload(sql: SqlStorage, r: UploadRow): void {
  sql.exec(
    `INSERT INTO media_uploads (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    r.mediaId,
    r.userId,
    r.kind,
    r.mime,
    r.bytes,
    r.status,
    r.expiresAt,
    r.createdAt,
    r.uploadedAt,
  );
}

/**
 * The upload id of a media record's thumbnail: the last segment of its storage key
 * ("trees/<tree>/media/<id>"; the policy only accepts this tree's own keys), or null.
 */
export function thumbIdOf(m: unknown): string | null {
  if (typeof m !== 'object' || m === null) return null;
  const key = (m as { thumb?: { storageKey?: unknown } }).thumb?.storageKey;
  if (typeof key !== 'string' || !key.includes('/media/')) return null;
  const id = key.slice(key.lastIndexOf('/') + 1);
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

const isDeleted = (m: unknown): boolean => typeof m === 'object' && m !== null && (m as { deletedAt?: unknown }).deletedAt !== undefined;

/**
 * Bookkeeping caused by a commit (run inside the commit's transaction, `now`
 * being the server's clock): upload status changes, and when each media record
 * was deleted (or that it no longer is).
 */
export function mediaCommitHook(sql: SqlStorage, changes: readonly RecordChange[], now: number): void {
  for (const ch of changes) {
    if (ch.entity !== 'media') continue;
    if (ch.value !== null && ch.previous === null) {
      sql.exec("UPDATE media_uploads SET status = 'recorded' WHERE media_id = ? AND status = 'uploaded'", ch.id);
      const thumb = thumbIdOf(ch.value);
      if (thumb) sql.exec("UPDATE media_uploads SET status = 'recorded' WHERE media_id = ? AND status = 'uploaded'", thumb);
    } else if (ch.value === null && ch.previous !== null) {
      // Removed outright (an undone creation): the file is an unrecorded upload again, with a fresh orphan window.
      sql.exec("UPDATE media_uploads SET status = 'uploaded', uploaded_at = ? WHERE media_id = ? AND status = 'recorded'", now, ch.id);
      const thumb = thumbIdOf(ch.previous);
      if (thumb) sql.exec("UPDATE media_uploads SET status = 'uploaded', uploaded_at = ? WHERE media_id = ? AND status = 'recorded'", now, thumb);
    }
    if (isDeleted(ch.value)) {
      if (!isDeleted(ch.previous)) sql.exec('INSERT OR REPLACE INTO media_deletions (media_id, deleted_at) VALUES (?, ?)', ch.id, now);
    } else {
      sql.exec('DELETE FROM media_deletions WHERE media_id = ?', ch.id);
    }
  }
}

/** Upload bookkeeping over the TreeDO's SQLite storage (the tables exist once the tree does). */
export class MediaUploads {
  constructor(private readonly sql: SqlStorage) {}

  static ensureSchema(sql: SqlStorage): void {
    for (const s of MEDIA_SCHEMA) sql.exec(s);
  }

  get(mediaId: string): UploadRow | undefined {
    const r = this.sql.exec<RawUploadRow>(`SELECT ${COLUMNS} FROM media_uploads WHERE media_id = ?`, mediaId).toArray()[0];
    return r ? toRow(r) : undefined;
  }

  isPurged(mediaId: string): boolean {
    return this.sql.exec('SELECT 1 FROM media_purged WHERE media_id = ?', mediaId).toArray().length > 0;
  }

  /**
   * Bytes held by uploads that no record counts yet: live reservations at
   * their reserved size, uploads at their real size. With `counts`, only the
   * uploads of users it accepts (the TreeDO passes active members: a removed
   * member's unfinished uploads must not keep the tree's quota full until
   * the orphan cleanup).
   */
  pendingBytes(now: number, counts?: (userId: string) => boolean): number {
    let total = 0;
    for (const r of this.sql.exec<{ user_id: string; n: number }>(
      "SELECT user_id, coalesce(sum(bytes), 0) AS n FROM media_uploads WHERE (status IN ('reserved', 'uploading') AND expires_at > ?) OR status = 'uploaded' GROUP BY user_id",
      now,
    )) {
      if (!counts || counts(r.user_id)) total += r.n;
    }
    return total;
  }

  /** Uploads of one member still open (live reservations, uploads in progress, unrecorded uploads). */
  openCount(userId: string, now: number): number {
    return this.sql
      .exec<{ n: number }>(
        "SELECT count(*) AS n FROM media_uploads WHERE user_id = ? AND ((status IN ('reserved', 'uploading') AND expires_at > ?) OR status = 'uploaded')",
        userId,
        now,
      )
      .one().n;
  }

  reserve(r: { mediaId: string; userId: string; kind: string; mime: string; bytes: number; expiresAt: number; createdAt: number }): void {
    this.sql.exec(
      "INSERT INTO media_uploads (media_id, user_id, kind, mime, bytes, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)",
      r.mediaId,
      r.userId,
      r.kind,
      r.mime,
      r.bytes,
      r.expiresAt,
      r.createdAt,
    );
  }

  /** reserved → uploading. Refusals: 'gone' (expired or unknown), 'conflict' (in progress or done). */
  begin(mediaId: string, now: number): 'ok' | 'gone' | 'conflict' {
    const row = this.get(mediaId);
    if (!row) return 'gone';
    if (row.status !== 'reserved') return row.status === 'uploading' && row.expiresAt + STALLED_UPLOAD_GRACE_MS <= now ? 'gone' : 'conflict';
    if (row.expiresAt <= now) return 'gone';
    this.sql.exec("UPDATE media_uploads SET status = 'uploading' WHERE media_id = ?", mediaId);
    return 'ok';
  }

  /** uploading → uploaded (with the stored size), or back to reserved when the PUT failed (size null). */
  end(mediaId: string, size: number | null, now: number): boolean {
    const row = this.get(mediaId);
    if (!row || row.status !== 'uploading') return false;
    if (size === null) this.sql.exec("UPDATE media_uploads SET status = 'reserved' WHERE media_id = ?", mediaId);
    else this.sql.exec("UPDATE media_uploads SET status = 'uploaded', bytes = ?, uploaded_at = ? WHERE media_id = ?", size, now, mediaId);
    return true;
  }

  /** Reservations that lapsed without a file, and PUTs that stalled (their file, if any, is deleted too). */
  lapsed(now: number): Array<{ mediaId: string; stalled: boolean }> {
    return this.sql
      .exec<{ media_id: string; status: string }>(
        "SELECT media_id, status FROM media_uploads WHERE (status = 'reserved' AND expires_at <= ?1) OR (status = 'uploading' AND expires_at <= ?1 - ?2)",
        now,
        STALLED_UPLOAD_GRACE_MS,
      )
      .toArray()
      .map((r) => ({ mediaId: r.media_id, stalled: r.status === 'uploading' }));
  }

  /** Uploaded files no record has used for ORPHAN_UPLOAD_TTL_MS. */
  orphans(now: number): string[] {
    return this.sql
      .exec<{ media_id: string }>("SELECT media_id FROM media_uploads WHERE status = 'uploaded' AND uploaded_at <= ?", now - ORPHAN_UPLOAD_TTL_MS)
      .toArray()
      .map((r) => r.media_id);
  }

  drop(mediaId: string): void {
    this.sql.exec('DELETE FROM media_uploads WHERE media_id = ?', mediaId);
  }

  markRecorded(mediaId: string): void {
    this.sql.exec("UPDATE media_uploads SET status = 'recorded' WHERE media_id = ?", mediaId);
  }

  /**
   * Marks media ids purged before their files are deleted: from then on no
   * record can be created or restored for them (tree/policy.ts), so nothing a
   * member does while R2 deletes the files can leave a live record without its
   * file. Returns the ids that were not marked yet (what unmarkPurged may take back).
   */
  markPurged(mediaIds: readonly string[], now: number): string[] {
    const fresh: string[] = [];
    for (const id of mediaIds) {
      if (this.isPurged(id)) continue;
      this.sql.exec('INSERT INTO media_purged (media_id, purged_at) VALUES (?, ?)', id, now);
      fresh.push(id);
    }
    return fresh;
  }

  /** Takes back marks of files that were not deleted after all (an R2 failure): they can be used again. */
  unmarkPurged(mediaIds: readonly string[]): void {
    for (const id of mediaIds) this.sql.exec('DELETE FROM media_purged WHERE media_id = ?', id);
  }

  /** Records that a media id's file is gone for good (and forgets its upload and deletion rows). */
  purged(mediaId: string, now: number): void {
    this.sql.exec('INSERT OR IGNORE INTO media_purged (media_id, purged_at) VALUES (?, ?)', mediaId, now);
    this.sql.exec('DELETE FROM media_uploads WHERE media_id = ?', mediaId);
    this.sql.exec('DELETE FROM media_deletions WHERE media_id = ?', mediaId);
  }

  /** When the server committed each recorded media deletion (server clock), by media id. */
  deletionTimes(): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of this.sql.exec<{ media_id: string; deleted_at: number }>('SELECT media_id, deleted_at FROM media_deletions')) out.set(r.media_id, r.deleted_at);
    return out;
  }

  /** Starts the retention window now for a deleted record the server has no deletion time for (kept as is when it has one). */
  noteDeletion(mediaId: string, now: number): void {
    this.sql.exec('INSERT OR IGNORE INTO media_deletions (media_id, deleted_at) VALUES (?, ?)', mediaId, now);
  }
}

/**
 * Media ids whose records are waiting in pending suggestions, each with the
 * users who proposed them in their own name (the suggestion's author, who is
 * also the record's uploadedBy). Only such a proposal can stand for an upload:
 * the policy requires a record's uploader to be its upload's, so a suggestion
 * naming someone else's upload neither unlocks its file for reviewers nor
 * keeps it from the orphan cleanup.
 */
export function pendingSuggestionMedia(state: TreeState): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const visit = (body: unknown, author: string, depth: number): void => {
    if (depth > 32 || typeof body !== 'object' || body === null) return;
    const b = body as { type?: unknown; entity?: unknown; value?: unknown; ops?: unknown };
    if (b.type === 'batch' && Array.isArray(b.ops)) for (const op of b.ops) visit(op, author, depth + 1);
    else if (b.type === 'entity.put' && b.entity === 'media' && typeof b.value === 'object' && b.value !== null) {
      const { id, uploadedBy } = b.value as { id?: unknown; uploadedBy?: unknown };
      if (typeof id !== 'string' || uploadedBy !== author) return;
      // The record's thumbnail upload waits with it.
      for (const mid of [id, thumbIdOf(b.value)]) {
        if (mid === null) continue;
        let authors = out.get(mid);
        if (!authors) out.set(mid, (authors = new Set()));
        authors.add(author);
      }
    }
  };
  for (const s of Object.values(state.suggestions)) {
    if (s.status === 'pending') for (const op of s.ops as OpBody[]) visit(op, s.authorUserId, 0);
  }
  return out;
}

/** True when a pending suggestion in `state` by the upload's own uploader proposes its record. */
export function heldBySuggestion(pending: ReadonlyMap<string, ReadonlySet<string>>, upload: Pick<UploadRow, 'mediaId' | 'userId'>): boolean {
  return pending.get(upload.mediaId)?.has(upload.userId) ?? false;
}

/**
 * Deleted media whose files have been kept long enough (keys inside the tree's
 * own prefix only). `deletedSince` gives when the server saw each deletion; a
 * deleted record it has no time for is reported in `unseen` (the caller starts
 * its window now) and never purged. The record's own deletedAt (client clock)
 * is never used.
 */
export function expiredDeletions(
  state: TreeState,
  now: number,
  ownKey: (mediaId: string) => string,
  deletedSince: ReadonlyMap<string, number>,
): { expired: MediaItem[]; unseen: string[] } {
  const expired: MediaItem[] = [];
  const unseen: string[] = [];
  for (const m of Object.values(state.media)) {
    if (m.deletedAt === undefined || m.storageKey !== ownKey(m.id)) continue;
    const since = deletedSince.get(m.id);
    if (since === undefined) unseen.push(m.id);
    else if (since <= now - MEDIA_PURGE_AFTER_MS) expired.push(m);
  }
  return { expired, unseen };
}
