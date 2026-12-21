/**
 * What an account deletion must erase so that it shows nobody anything, now or later.
 *
 * A 'self' audience (and an `{ only }` list) means the person's claimant and
 * the claimants of their guardians. When none of those is claimed it falls
 * back to the tree's admins, except for a *formerly claimed* node (an approved
 * claim on it ended: revoked, the member removed or the account deleted; see
 * Audience in @ft/core), whose 'self' data then admits nobody until a new claim
 * on the node is approved, and the new claimant sees it. Account deletion
 * releases the user's claims (TreeDO.removeUser), so everything only they
 * could see - special-category fields (default 'self'), field groups they set
 * to 'self' on their node, notes and media addressed to them, the special
 * fields of children their node guards, and tombstones of all of these - would
 * stay in the tree, hidden, and reach whoever claims the node next (an invite
 * to a released node is allowed). It is their personal data, so it is erased.
 *
 * The exposure is measured as what a claimless admin would see if the nodes
 * the user released had never been claimed (their ended claims set aside): the
 * old fallback, and exactly what a future claimant, or a steward, could see.
 * Nodes the user claimed and left earlier (a member removed before the account
 * was deleted) count as released too. Other people's ended claims elsewhere in
 * the tree are not touched. Each exposed
 * record is erased in the same batch: its free-text and value fields are
 * cleared and it is (re)deleted, so what remains is a bare tombstone (its
 * kind, the people it linked and when it was deleted). Fields that become
 * visible on records admins already saw (a union's dates, an event's place)
 * are removed. Media files of erased items are deleted at once by the caller.
 *
 * Pending suggestions are not rewritten: a proposal about the user's hidden
 * data that nobody has decided keeps its ops (redacted to what each reviewer
 * may see, which after the change can include them). This is rare and noted
 * as a limitation.
 */
import { applyOp, projectState, type EntityKind, type Member, type OpBody, type TreeState, type UserId } from '@ft/core';
import type { Today } from '@ft/tree-engine';
import { thumbIdOf } from './media-store';

/** The claimless admin the exposure is measured for. Not a valid user id (users have UUIDs). */
export const ERASURE_VIEWER: UserId = '~admin-view';

const COLLECTION = {
  person: 'persons',
  name: 'names',
  parentLink: 'parentLinks',
  union: 'unions',
  tie: 'ties',
  event: 'events',
  attribute: 'attributes',
  place: 'places',
  media: 'media',
  note: 'notes',
  termOverride: 'termOverrides',
} as const satisfies Record<EntityKind, keyof TreeState>;

const KINDS = Object.keys(COLLECTION) as EntityKind[];

/**
 * Erasure order: records others hang on (places, unions) last, so the records
 * pointing at them are erased first; a union's deletion would cascade to them.
 */
const ORDER: EntityKind[] = ['attribute', 'note', 'media', 'name', 'event', 'tie', 'parentLink', 'union', 'place', 'termOverride', 'person'];

type Rec = Record<string, unknown>;

/** A record (or some of its fields) newly visible to a claimless admin. */
export interface Exposure {
  kind: EntityKind;
  id: string;
  /** 'record' when the record was not visible at all before; otherwise the newly visible fields. */
  what: 'record' | string[];
}

/**
 * The claimless admin's projection of `state`; with `released`, as if the ended claims on those
 * persons had never existed (so their 'self' data falls back to admins, as for a never-claimed node).
 */
function adminView(state: TreeState, today: Today, released?: ReadonlySet<string>): TreeState {
  const viewer: Member = { userId: ERASURE_VIEWER, role: 'admin', joinedAt: 0 };
  let claims = state.claims;
  if (released && released.size > 0) {
    claims = {};
    for (const [id, c] of Object.entries(state.claims)) {
      if (c.status === 'revoked' && released.has(c.personId)) continue;
      Object.defineProperty(claims, id, { value: c, enumerable: true, writable: true, configurable: true });
    }
  }
  return projectState({ ...state, claims, members: { ...state.members, [ERASURE_VIEWER]: viewer } }, ERASURE_VIEWER, today);
}

/**
 * The persons `userId` released in `state`: they hold an ended (revoked) claim of the user and
 * have no claimant now. Their 'self' data is the user's to take with them.
 */
export function releasedBy(state: TreeState, userId: UserId): Set<string> {
  const out = new Set<string>();
  for (const c of Object.values(state.claims)) {
    if (c.userId !== userId || c.status !== 'revoked') continue;
    const p = own(state.persons, c.personId) ? state.persons[c.personId] : undefined;
    if (p && p.claimedBy === undefined) out.add(c.personId);
  }
  return out;
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** A state's records of one kind, as plain objects. */
const collectionOf = (state: TreeState, kind: EntityKind): Record<string, Rec> => state[COLLECTION[kind]] as unknown as Record<string, Rec>;

/**
 * Records and fields `after` shows a claimless admin that `before` did not, with the ended
 * claims on `released` persons set aside in `after` (see adminView).
 */
export function exposure(before: TreeState, after: TreeState, today: Today, released?: ReadonlySet<string>): Exposure[] {
  const a = adminView(before, today);
  const b = adminView(after, today, released);
  const out: Exposure[] = [];
  for (const kind of KINDS) {
    const was = collectionOf(a, kind);
    const now = collectionOf(b, kind);
    for (const [id, rec] of Object.entries(now)) {
      const prev = own(was, id) ? was[id] : undefined;
      if (!prev) {
        out.push({ kind, id, what: 'record' });
        continue;
      }
      const fields = Object.keys(rec).filter((k) => !own(prev, k) && k !== 'deletedAt');
      if (fields.length > 0) out.push({ kind, id, what: fields });
    }
  }
  return out;
}

/** The fields that carry content, cleared (patch) or removed (unset) when a record is erased. */
function scrubbed(kind: EntityKind, rec: Rec): { patch: Rec; unset: string[] } {
  const present = (keys: string[]): string[] => keys.filter((k) => rec[k] !== undefined);
  switch (kind) {
    case 'attribute':
      return { patch: { key: 'custom.erased', value: null }, unset: present(['consent']) };
    case 'note':
      return { patch: { body: '' }, unset: [] };
    case 'name':
      return { patch: { parts: [] }, unset: [] };
    case 'event':
      return { patch: {}, unset: present(['customType', 'date', 'placeId', 'description', 'observeBy', 'observedParts']) };
    case 'media':
      return { patch: {}, unset: present(['caption']) };
    case 'tie':
      return { patch: {}, unset: present(['occasion', 'label']) };
    case 'union':
      return { patch: {}, unset: present(['start', 'end', 'order']) };
    case 'parentLink':
      return { patch: {}, unset: present(['siblingRank']) };
    case 'place':
      return { patch: { name: '' }, unset: present(['names', 'location']) };
    case 'termOverride':
      return { patch: { term: '' }, unset: [] };
    case 'person':
      return { patch: {}, unset: [] };
  }
}

/** The ops that erase one exposure from `state` (the state they will apply to), or [] when there is nothing to do. */
function erasureOpsFor(state: TreeState, e: Exposure): OpBody[] {
  const coll = collectionOf(state, e.kind);
  const rec = own(coll, e.id) ? coll[e.id] : undefined;
  // A person is never erased (everyone may know the person exists); their fields are not admin-hidden.
  if (!rec || e.kind === 'person') return [];
  const tomb = typeof rec.deletedAt === 'number';
  const whole = e.what === 'record';
  const { patch, unset } = whole ? scrubbed(e.kind, rec) : { patch: {}, unset: (e.what as string[]).filter((k) => rec[k] !== undefined) };
  const changes = Object.keys(patch).length > 0 || unset.length > 0;
  if (!whole && !changes) return [];
  const ops: OpBody[] = [];
  // A tombstone cannot be patched: restore it, clear it, and delete it again with its own time.
  if (tomb) ops.push({ type: 'entity.restore', entity: e.kind, id: e.id });
  if (changes) ops.push({ type: 'entity.patch', entity: e.kind, id: e.id, patch, ...(unset.length > 0 ? { unset } : {}) } as OpBody);
  if (whole || tomb) ops.push({ type: 'entity.delete', entity: e.kind, id: e.id, ...(tomb ? { at: rec.deletedAt as number } : {}) } as OpBody);
  return ops;
}

export interface ErasurePlan {
  /** Ops to put before the governance ops in the account's removal batch. */
  ops: OpBody[];
  /** Media items erased as whole records (and their thumbnails' upload ids): their files are deleted at once. */
  media: string[];
  /** Exposures that could not be erased (logged by the caller). */
  failed: Exposure[];
}

/**
 * Plans the erasure for a removal batch: `governance` are the ops that take
 * the user out (claims revoked or rejected, member record cleared and
 * removed; possibly none, for a user who already left), applied as `ctx`
 * (`ctx.actor` is the departing user). Repeats until erasing exposes nothing
 * more (an erased event can leave its place visible, say), at most a few
 * rounds. Each record's ops are computed on the state the ops before them
 * produce, and kept in that order.
 */
export function planErasure(state: TreeState, governance: OpBody[], ctx: { actor: UserId; now: number }, today: Today): ErasurePlan {
  const ops: OpBody[] = [];
  /** What has been erased so far, by record. */
  const erased = new Map<string, 'record' | Set<string>>();
  const failed = new Map<string, Exposure>();
  const keyOf = (e: Exposure): string => `${e.kind}\u0000${e.id}`;
  for (let round = 0; round < 4; round++) {
    let running: TreeState;
    let after: TreeState;
    try {
      running = ops.length > 0 ? applyOp(state, { type: 'batch', ops }, ctx).state : state;
      after = governance.length > 0 ? applyOp(running, { type: 'batch', ops: governance }, ctx).state : running;
    } catch {
      break;
    }
    const fresh: Exposure[] = [];
    for (const e of exposure(state, after, today, releasedBy(after, ctx.actor))) {
      const k = keyOf(e);
      const done = erased.get(k);
      if (failed.has(k) || done === 'record') continue;
      if (e.what === 'record') fresh.push(e);
      else {
        const left = e.what.filter((f) => !done?.has(f));
        if (left.length > 0) fresh.push({ ...e, what: left });
      }
    }
    if (fresh.length === 0) break;
    fresh.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind));
    for (const e of fresh) {
      const step = erasureOpsFor(running, e);
      if (step.length === 0) continue;
      try {
        running = applyOp(running, { type: 'batch', ops: step }, ctx).state;
      } catch {
        failed.set(keyOf(e), e);
        continue;
      }
      ops.push(...step);
      const k = keyOf(e);
      if (e.what === 'record') erased.set(k, 'record');
      else {
        const prev = erased.get(k);
        erased.set(k, new Set([...(prev instanceof Set ? prev : []), ...e.what]));
      }
    }
  }
  const media: string[] = [];
  for (const [k, w] of erased) {
    if (w !== 'record' || !k.startsWith('media\u0000')) continue;
    const id = k.slice('media\u0000'.length);
    media.push(id);
    // The item's thumbnail is a file of its own (MediaItem.thumb) and goes with it.
    const thumb = thumbIdOf(Object.prototype.hasOwnProperty.call(state.media, id) ? state.media[id] : undefined);
    if (thumb !== null) media.push(thumb);
  }
  return { ops, media, failed: [...failed.values()] };
}
