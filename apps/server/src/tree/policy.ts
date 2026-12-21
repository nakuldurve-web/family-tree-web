/**
 * The TreeDO's policy hook: rules the engine cannot know, checked before every
 * commit (after the op applied and passed authorize).
 * - Row limit: a record (or the settings) over MAX_RECORD_BYTES is refused
 *   'invalid' with a clear message, rather than failing in storage.
 * - Members join through the server only (accepted invites): a commit
 *   from a client that adds a member, or brings a removed one back, is refused
 *   'forbidden' (an undo of a removal is allowed: it restores a member the tree
 *   already had).
 * - Plan limits: on the free plan at most `maxEditors` active members can edit
 *   others (owner, admins, editors), and media bytes are capped. Only commits
 *   that raise a count above its limit are refused ('limit-exceeded'), so a
 *   tree over a limit (after a downgrade) keeps working and can shrink. Claims
 *   and edits of one's own profile change neither count, so they are never limited.
 * - Media records (when the TreeDO passes its MediaRules): a new record's
 *   storageKey must be mediaStorageKey(tree, record id) ('forbidden' otherwise),
 *   except legacy "external:" references, which only the owner (or the server,
 *   e.g. an import) may add. Unless the server makes it, the record must match
 *   an upload of that id through the upload protocol: uploaded, by the
 *   record's uploader, with the same kind, MIME type and byte size ('invalid'
 *   otherwise). storageKey, mime and bytes never change once stored, and an
 *   item whose file was purged cannot be restored or created again ('invalid').
 *   A thumbnail (MediaItem.thumb) is a second upload of the same uploader: its
 *   key must be this tree's key of another media id that was uploaded through
 *   the protocol (as kind 'photo', an image type, the same size) and that no
 *   record uses yet, neither as an item nor as a thumbnail; it is fixed when
 *   the record is created (legacy "external:" records have none).
 * - Deleted accounts (when the TreeDO passes `departed`): account deletion
 *   takes the user out of the tree with one server batch (TreeDO.removeUser)
 *   that erases their display name and ends their claims. Only the server may
 *   then make them a member again, give their member record a name or a node,
 *   reopen one of their claims or make them a person's claimant ('forbidden'):
 *   otherwise an admin
 *   could undo that batch (admins may undo anyone's ops) and bring the erased
 *   name, membership and claim back.
 * - Minors (when the TreeDO passes `today`): children are profiles managed by
 *   a parent or guardian in the tree, never accounts (plan §6.3). A client
 *   commit that requests, approves or moves a claim onto a minor's node, or
 *   makes an account a minor's claimant, is refused 'forbidden' (closing such
 *   a claim stays possible). A minor is guardian-managed or possibly under the
 *   tree's minor age on the server's day (core isMinor). The server's own
 *   claims (invite acceptance) check the node first (nodeProblem).
 */
import { activeMember, isMinor, type MediaItem, type Member, type TreeState } from '@ft/core';
import { mediaStorageKey } from '@ft/api-contract';
import type { CommitProposal, PolicyRejection, RecordChange, Today } from '@ft/tree-engine';
import type { UploadRow } from './media-store';
import { MINOR_NODE_MESSAGE } from './invite-view';
import { encodeRecord, MAX_RECORD_BYTES } from './store';
import { EDITING_ROLES, type PlanLimits } from './types';

/** What the media rules need from the TreeDO. */
export interface MediaRules {
  treeId: string;
  /** The upload row of a media id, if any. */
  upload(mediaId: string): UploadRow | undefined;
  /** True when the media id's file was deleted for good. */
  purged(mediaId: string): boolean;
}

/** The policy's view of the TreeDO: media uploads, and which accounts were deleted. */
export interface PolicyRules extends MediaRules {
  /** True when `userId`'s account was deleted (see TreeDO.removeUser). */
  departed?(userId: string): boolean;
  /** The server's current day, for the minors rule (see the module doc). */
  today?(): Today;
}

/** Prefix of legacy media references that are not files in private storage (imports from the old site). */
export const EXTERNAL_KEY_PREFIX = 'external:';

const isActive = (m: Member | null | undefined): m is Member => !!m && m.removedAt === undefined;

/** Active members who can edit others. */
export function editorCount(state: TreeState): number {
  let n = 0;
  for (const m of Object.values(state.members)) if (isActive(m) && EDITING_ROLES.has(m.role)) n++;
  return n;
}

/** Bytes of the tree's media that are not deleted (thumbnails included). */
export function mediaBytes(state: TreeState): number {
  let n = 0;
  for (const m of Object.values(state.media)) {
    if (m.deletedAt !== undefined) continue;
    if (Number.isFinite(m.bytes) && m.bytes > 0) n += m.bytes;
    const t = m.thumb?.bytes;
    if (t !== undefined && Number.isFinite(t) && t > 0) n += t;
  }
  return n;
}

/**
 * The media id whose upload a storage key of this tree names ("trees/<tree>/media/<id>"),
 * or null when the key is not one of this tree's own keys.
 */
export function ownMediaId(treeId: string, key: string): string | null {
  const id = key.slice(key.lastIndexOf('/') + 1);
  try {
    return mediaStorageKey(treeId, id) === key ? id : null;
  } catch {
    return null;
  }
}

const sameThumb = (a: MediaItem['thumb'], b: MediaItem['thumb']): boolean =>
  a === b || (a !== undefined && b !== undefined && a.storageKey === b.storageKey && a.mime === b.mime && a.bytes === b.bytes);

const MB = 1_000_000;

function checkThumb(p: CommitProposal, ch: RecordChange, value: MediaItem, rules: MediaRules, thumbsInCommit: Set<string>): PolicyRejection | null {
  const thumb = value.thumb;
  if (thumb === undefined) return null;
  const thumbId = ownMediaId(rules.treeId, thumb.storageKey);
  if (thumbId === null || thumbId === ch.id) return { code: 'forbidden', message: "a thumbnail must be stored under this tree's own key for another upload" };
  if (rules.purged(thumbId)) return { code: 'invalid', message: "this thumbnail's file was deleted permanently" };
  if (Object.prototype.hasOwnProperty.call(p.after.media, thumbId) || thumbsInCommit.has(thumbId)) {
    return { code: 'invalid', message: 'this thumbnail file is already used by another media item' };
  }
  thumbsInCommit.add(thumbId);
  if (p.source === 'server') return null;
  const up = rules.upload(thumbId);
  if (!up || up.status !== 'uploaded') return { code: 'invalid', message: 'no uploaded file matches this thumbnail; upload it first (or it is already used)' };
  if (up.kind !== 'photo' || !up.mime.startsWith('image/') || up.mime !== thumb.mime || up.bytes !== thumb.bytes || up.userId !== value.uploadedBy) {
    return { code: 'invalid', message: "the thumbnail's type, size and uploader must match its upload (an image uploaded as a photo)" };
  }
  return null;
}

function checkMediaChange(p: CommitProposal, ch: RecordChange, rules: MediaRules, thumbsInCommit: Set<string>): PolicyRejection | null {
  const value = ch.value as MediaItem | null;
  const previous = ch.previous as MediaItem | null;
  if (value === null) return null;
  if (previous !== null) {
    if (value.storageKey !== previous.storageKey || value.mime !== previous.mime || value.bytes !== previous.bytes || !sameThumb(value.thumb, previous.thumb)) {
      return { code: 'invalid', message: "a media item's file, thumbnail, type and size cannot change; upload a new item instead" };
    }
    if (previous.deletedAt !== undefined && value.deletedAt === undefined && rules.purged(ch.id)) {
      return { code: 'invalid', message: "this media item's file was deleted permanently; it cannot be restored" };
    }
    return null;
  }
  if (value.storageKey.startsWith(EXTERNAL_KEY_PREFIX)) {
    if (value.thumb !== undefined) return { code: 'invalid', message: 'an external media reference has no thumbnail' };
    if (p.source === 'server' || activeMember(p.before, p.actor)?.role === 'owner') return null;
    return { code: 'forbidden', message: 'only the owner can add external media references' };
  }
  let own: string;
  try {
    own = mediaStorageKey(rules.treeId, ch.id);
  } catch {
    return { code: 'invalid', message: 'invalid media id' };
  }
  if (value.storageKey !== own) return { code: 'forbidden', message: "media must be stored under this tree's own key for the item (upload it first)" };
  if (rules.purged(ch.id)) return { code: 'invalid', message: "this media item's file was deleted permanently" };
  if (thumbsInCommit.has(ch.id)) return { code: 'invalid', message: 'this file is already used as a thumbnail' };
  if (p.source !== 'server') {
    const up = rules.upload(ch.id);
    if (!up || up.status !== 'uploaded') return { code: 'invalid', message: 'no uploaded file matches this media item; upload it first' };
    if (up.bytes !== value.bytes || up.mime !== value.mime || up.kind !== value.kind || up.userId !== value.uploadedBy) {
      return { code: 'invalid', message: "the media item's kind, type, size and uploader must match its upload" };
    }
  }
  return checkThumb(p, ch, value, rules, thumbsInCommit);
}

const DEPARTED: PolicyRejection = { code: 'forbidden', message: 'this account was deleted: its membership, name and claims cannot be brought back or changed' };

/**
 * A change that would give a deleted account back what its deletion took: an
 * active membership, a display name or a node on its member record, an open
 * (pending or approved) claim, or a person it claims. Other changes to its
 * records stay possible (a merge re-pointing its closed claims, say).
 */
function touchesDeparted(ch: RecordChange, departed: (userId: string) => boolean): boolean {
  const value = ch.value as Record<string, unknown> | null;
  const previous = ch.previous as Record<string, unknown> | null;
  switch (ch.entity) {
    case 'member':
      return value !== null && (value.removedAt === undefined || value.displayName !== undefined || value.personId !== undefined) && departed(ch.id);
    case 'claim': {
      const userId = value?.userId;
      return (value?.status === 'pending' || value?.status === 'approved') && typeof userId === 'string' && departed(userId);
    }
    case 'person': {
      const claimant = value?.claimedBy;
      return typeof claimant === 'string' && claimant !== previous?.claimedBy && departed(claimant);
    }
    default:
      return false;
  }
}

/**
 * The person a change would newly tie an account to: the node of a claim that
 * the change opens, approves or moves (pending or approved afterwards), or a
 * person whose claimant changes to someone. Undefined otherwise.
 */
function newlyClaimedPerson(ch: RecordChange): string | undefined {
  const value = ch.value as Record<string, unknown> | null;
  const previous = ch.previous as Record<string, unknown> | null;
  if (value === null) return undefined;
  if (ch.entity === 'claim') {
    if (value.status !== 'pending' && value.status !== 'approved') return undefined;
    if (previous !== null && previous.status === value.status && previous.personId === value.personId) return undefined;
    return typeof value.personId === 'string' ? value.personId : undefined;
  }
  if (ch.entity === 'person') {
    return typeof value.claimedBy === 'string' && value.claimedBy !== previous?.claimedBy ? ch.id : undefined;
  }
  return undefined;
}

const MINOR: PolicyRejection = { code: 'forbidden', message: MINOR_NODE_MESSAGE };

export function checkPolicy(p: CommitProposal, limits: PlanLimits, mediaRules?: PolicyRules): PolicyRejection | null {
  let members = false;
  let media = false;
  /** Thumbnail uploads used by records this commit creates (one file serves one record). */
  const thumbsInCommit = new Set<string>();
  const departed = p.source !== 'server' ? mediaRules?.departed?.bind(mediaRules) : undefined;
  const today = p.source !== 'server' ? mediaRules?.today?.() : undefined;
  for (const ch of p.changes) {
    if (departed && touchesDeparted(ch, departed)) return DEPARTED;
    if (today) {
      const personId = newlyClaimedPerson(ch);
      if (personId !== undefined && isMinor(p.after, personId, today)) return MINOR;
    }
    if (ch.value !== null) {
      try {
        encodeRecord(ch.entity, ch.id, ch.value);
      } catch (err) {
        if (err instanceof RangeError) return { code: 'invalid', message: err.message };
        throw err;
      }
    }
    if (ch.entity === 'member') {
      members = true;
      const joins = isActive(ch.value as Member | null) && !isActive(ch.previous as Member | null);
      if (joins && p.source !== 'server' && p.source !== 'undo') {
        return { code: 'forbidden', message: 'members join through an invite' };
      }
    } else if (ch.entity === 'media') {
      media = true;
      const refusal = mediaRules ? checkMediaChange(p, ch, mediaRules, thumbsInCommit) : null;
      if (refusal) return refusal;
    }
  }
  if (p.settings && JSON.stringify(p.settings.value).length * 3 > MAX_RECORD_BYTES) {
    const bytes = new TextEncoder().encode(JSON.stringify(p.settings.value)).length;
    if (bytes > MAX_RECORD_BYTES) return { code: 'invalid', message: `the settings are ${bytes} bytes; the limit is ${MAX_RECORD_BYTES} bytes` };
  }
  if (members && limits.maxEditors !== null) {
    const after = editorCount(p.after);
    if (after > limits.maxEditors && after > editorCount(p.before)) {
      return {
        code: 'limit-exceeded',
        message: `the ${limits.plan} plan allows at most ${limits.maxEditors} members who can edit (owner, admins and editors)`,
      };
    }
  }
  if (media && limits.maxMediaBytes !== null) {
    const after = mediaBytes(p.after);
    if (after > limits.maxMediaBytes && after > mediaBytes(p.before)) {
      return { code: 'limit-exceeded', message: `the ${limits.plan} plan allows at most ${Math.floor(limits.maxMediaBytes / MB)} MB of media` };
    }
  }
  return null;
}
