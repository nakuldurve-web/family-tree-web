/**
 * Privacy evaluation and per-viewer projection.
 *
 * Audience semantics (see `Audience` in model.ts): members ⊃ editors ⊃ admins by role;
 * 'self' = the person's claimant plus the claimants of its guardians, falling back to
 * admins only when none of those is claimed and neither the person nor a guardian is formerly
 * claimed (then 'self' admits nobody else); `{ only }` = claimants of the listed
 * persons plus everyone 'self' covers. The 'self' set of a person always sees that
 * person's fields, and note authors always see their own notes.
 *
 * Projection is built by whitelisting known fields per record type, so unknown or
 * future fields are never forwarded, and anything in doubt is hidden.
 *
 * Closure: for an op that does not affect visibility (opAffectsVisibility is false),
 * applying projectOp(op, after, viewer, today, before) to projectState(before, viewer, today)
 * with the op's apply context yields exactly projectState(after, viewer, today). Records that
 * leave the viewer's copy are removed with `entity.forget` (tombstones non-editors never keep,
 * places no visible event uses any more) and records that enter it are sent with `entity.put`
 * (the place of a newly visible event). Places and redacted suggestions can change only
 * indirectly, so their companions need `before`; without it, those are not announced.
 */
import type { GregorianDay } from '@ft/dates';
import type {
  Audience,
  EntityKind,
  FieldGroup,
  Id,
  LifeEvent,
  Member,
  OpBody,
  Person,
  TreeSettings,
  TreeState,
  UserId,
} from './model';
import { FIELD_GROUPS } from './model';
import { clonePrivacy, DEFAULT_PRIVACY } from './construction';
import { ENTITY_COLLECTION, ENTITY_KINDS, getOwn, hasOwn, isEntityKind, omitKeys, strings, valuesOf } from './internal/collections';
import { isAttributeGroup, isAudience, isObj, isPosInt } from './internal/guards';
import { deepEqual } from './internal/equal';
import { birthEventsByPerson, isMinorGiven } from './graph';
import { activeMember } from './selectors';

type Obj = Record<string, unknown>;

const KEYS: Readonly<Record<EntityKind, readonly string[]>> = {
  person: ['id', 'sex', 'living', 'placeholder', 'createdBy', 'createdAt', 'deletedAt'],
  name: ['id', 'personId', 'kind', 'script', 'parts', 'primary', 'variantOf', 'deletedAt'],
  parentLink: ['id', 'childId', 'parentId', 'kind', 'siblingRank', 'deletedAt'],
  union: ['id', 'partners', 'kind', 'status', 'order', 'deletedAt'],
  tie: ['id', 'fromId', 'toId', 'kind', 'occasion', 'label', 'deletedAt'],
  event: ['id', 'personId', 'unionId', 'type', 'customType', 'date', 'description', 'observeBy', 'observedParts', 'deletedAt'],
  attribute: ['id', 'personId', 'key', 'value', 'sensitivity', 'group', 'consent', 'deletedAt'],
  place: ['id', 'name', 'names', 'location', 'deletedAt'],
  media: ['id', 'kind', 'storageKey', 'mime', 'bytes', 'personIds', 'caption', 'audience', 'thumb', 'profileFor', 'sourceHash', 'uploadedBy', 'createdAt', 'deletedAt'],
  note: ['id', 'personId', 'body', 'authorUserId', 'audience', 'createdAt', 'deletedAt'],
  termOverride: ['id', 'scope', 'personId', 'path', 'variant', 'term', 'deletedAt'],
};
/** Fields shown only under extra conditions (on top of KEYS). */
const CONDITIONAL: Readonly<Partial<Record<EntityKind, readonly string[]>>> = {
  person: ['privacy', 'managedBy', 'claimedBy'],
  parentLink: ['unionId'],
  union: ['start', 'end'],
  event: ['placeId'],
};
const MEMBER_KEYS = ['userId', 'role', 'personId', 'displayName', 'joinedAt'];
const CLAIM_KEYS = ['id', 'personId', 'userId', 'status', 'inviteCode', 'requestedAt', 'decidedBy', 'decidedAt'];
const SUGGESTION_KEYS = ['id', 'authorUserId', 'status', 'comment', 'createdAt', 'decidedBy', 'decidedAt'];
const SETTINGS_KEYS = ['name', 'packs', 'defaultVariant', 'referenceLocation', 'privacy', 'founderIds', 'minorAge', 'createdAt'];

function pick(src: Obj, keys: readonly string[]): Obj {
  const out: Obj = {};
  for (const k of keys) if (hasOwn(src, k) && src[k] !== undefined) out[k] = src[k];
  return out;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A record key from an untrusted value; '' never matches because ids are non-empty. */
const idKey = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Evaluation context for one viewer and one state; memoises per-person answers. */
class Viewer {
  readonly member: Member | undefined;
  readonly isMember: boolean;
  readonly isEditor: boolean;
  readonly isAdmin: boolean;
  private readonly claimantCache = new Map<Id, ReadonlySet<UserId>>();
  private readonly groupCache = new Map<string, boolean>();
  private readonly minorCache = new Map<Id, boolean>();
  private births: Map<Id, LifeEvent[]> | undefined;
  /** Persons with a revoked claim (an approved claim that ended), built once. */
  private revoked: Set<Id> | undefined;

  constructor(
    readonly state: TreeState,
    readonly userId: UserId,
    readonly today: GregorianDay,
  ) {
    this.member = isObj(state) && isObj(state.members) ? activeMember(state, userId) : undefined;
    const role = this.member?.role;
    this.isMember = role !== undefined;
    this.isAdmin = role === 'owner' || role === 'admin';
    this.isEditor = this.isAdmin || role === 'editor';
  }

  person(pid: unknown): Person | undefined {
    if (typeof pid !== 'string') return undefined;
    const p: unknown = getOwn(this.state.persons, pid);
    return isObj(p) ? (p as unknown as Person) : undefined;
  }

  selfClaimants(pid: Id): ReadonlySet<UserId> {
    let s = this.claimantCache.get(pid);
    if (s) return s;
    const out = new Set<UserId>();
    const p = this.person(pid);
    if (p) {
      if (typeof p.claimedBy === 'string') out.add(p.claimedBy);
      for (const g of strings(p.managedBy)) {
        const gp = this.person(g);
        if (gp && typeof gp.claimedBy === 'string') out.add(gp.claimedBy);
      }
    }
    this.claimantCache.set(pid, (s = out));
    return s;
  }

  inSelf(pid: unknown): boolean {
    return this.isMember && typeof pid === 'string' && this.selfClaimants(pid).has(this.userId);
  }

  /** No current claimant, and an approved claim on the person ended (see `ClaimStatus`). */
  formerlyClaimed(pid: Id): boolean {
    const p = this.person(pid);
    if (!p || typeof p.claimedBy === 'string') return false;
    if (!this.revoked) {
      this.revoked = new Set();
      for (const c of valuesOf(this.state.claims ?? {})) {
        if (isObj(c) && c.status === 'revoked' && typeof c.personId === 'string') this.revoked.add(c.personId);
      }
    }
    return this.revoked.has(pid);
  }

  minor(pid: Id): boolean {
    let m = this.minorCache.get(pid);
    if (m === undefined) {
      // Index birth events once per viewer: scanning all events per person is O(persons × events).
      this.births ??= birthEventsByPerson(this.state);
      m = isMinorGiven(this.state, pid, this.today, this.births.get(pid) ?? []);
      this.minorCache.set(pid, m);
    }
    return m;
  }

  audienceFor(pid: Id, group: FieldGroup): Audience {
    const p = this.person(pid);
    if (!p) return 'admins';
    if (isObj(p.privacy) && hasOwn(p.privacy, group) && p.privacy[group] !== undefined) return p.privacy[group] as Audience;
    const cat = p.living === 'deceased' ? 'deceased' : this.minor(pid) ? 'minor' : 'livingAdult';
    const settingsPrivacy: unknown = this.state.settings?.privacy;
    const table = isObj(settingsPrivacy) ? settingsPrivacy[cat] : undefined;
    const a = isObj(table) ? table[group] : undefined;
    return isAudience(a) ? a : 'self';
  }

  /** Whether `aud` admits the viewer; `context` are the persons a 'self' audience refers to. */
  allows(aud: unknown, context: readonly Id[]): boolean {
    if (!this.isMember || !isAudience(aud)) return false;
    if (aud === 'members') return true;
    if (aud === 'editors') return this.isEditor;
    if (aud === 'admins') return this.isAdmin;
    if (typeof aud === 'object' && aud.only.some((id) => this.person(id)?.claimedBy === this.userId)) return true;
    const claimants = new Set<UserId>();
    for (const pid of context) for (const u of this.selfClaimants(pid)) claimants.add(u);
    if (claimants.size > 0) return claimants.has(this.userId);
    // Nobody is 'self': admins steward never-claimed people, but not what a former claimant kept.
    return this.isAdmin && !context.some((pid) => this.selfReleased(pid));
  }

  /** The person or one of their guardians is formerly claimed: their 'self' never falls back to admins. */
  selfReleased(pid: Id): boolean {
    return this.formerlyClaimed(pid) || strings(this.person(pid)?.managedBy).some((g) => this.formerlyClaimed(g));
  }

  canSeeGroup(pid: unknown, group: FieldGroup): boolean {
    if (!this.isMember || typeof pid !== 'string' || !this.person(pid)) return false;
    const key = `${pid}\u0000${group}`;
    let r = this.groupCache.get(key);
    if (r === undefined) {
      r = this.inSelf(pid) || this.allows(this.audienceFor(pid, group), [pid]);
      this.groupCache.set(key, r);
    }
    return r;
  }

  relVisible(a: unknown, b: unknown): boolean {
    return this.canSeeGroup(a, 'relationships') && this.canSeeGroup(b, 'relationships');
  }

  unionVisible(uid: unknown, opts: { ignoreDeletion?: boolean } = {}): boolean {
    if (typeof uid !== 'string') return false;
    const u: unknown = getOwn(this.state.unions, uid);
    if (!isObj(u) || (u.deletedAt !== undefined && !this.isEditor && !opts.ignoreDeletion)) return false;
    const [a, b] = strings(u.partners);
    return a !== undefined && b !== undefined && this.relVisible(a, b);
  }

  /**
   * Field groups an attribute belongs to; all of them must be visible. The optional pack
   * group only adds a group (narrows); an invalid one hides the attribute (null).
   */
  static attributeGroups(a: Obj): FieldGroup[] | null {
    const groups: FieldGroup[] = [];
    if (typeof a.key === 'string' && a.key.startsWith('contact.')) groups.push('contact');
    if (a.sensitivity !== 'normal') groups.push('special');
    if (groups.length === 0) groups.push('attributes');
    if (a.group !== undefined) {
      if (!isAttributeGroup(a.group)) return null;
      if (!groups.includes(a.group)) groups.push(a.group);
    }
    return groups;
  }

  mediaVisible(m: Obj): boolean {
    if (m.uploadedBy === this.userId) return true;
    const pids = strings(m.personIds);
    if (m.audience !== undefined) return pids.some((p) => this.inSelf(p)) || this.allows(m.audience, pids);
    return pids.every((p) => this.canSeeGroup(p, 'media'));
  }

  noteVisible(n: Obj): boolean {
    if (n.authorUserId === this.userId) return true;
    const pid = str(n.personId);
    if (pid !== undefined && this.inSelf(pid)) return true;
    if (n.audience !== undefined) return this.allows(n.audience, pid !== undefined ? [pid] : []);
    return pid === undefined ? true : this.canSeeGroup(pid, 'notes');
  }

  /** Union partners' visibility for a couple-level group (both must allow). */
  unionGroup(uid: unknown, group: FieldGroup): boolean {
    if (typeof uid !== 'string') return false;
    const u: unknown = getOwn(this.state.unions, uid);
    if (!isObj(u)) return false;
    const [a, b] = strings(u.partners);
    return this.canSeeGroup(a, group) && this.canSeeGroup(b, group);
  }
}

/**
 * Projection of one entity record for the viewer, or null when hidden. `asActive` judges a
 * tombstone as if it were active; `unionActive` also judges a couple event as if its union
 * were (both are used to ask what the viewer held before a deletion).
 */
function projectEntity(v: Viewer, kind: EntityKind, rec: unknown, opts: { asActive?: boolean; unionActive?: boolean } = {}): Obj | null {
  if (!isObj(rec)) return null;
  if (rec.deletedAt !== undefined && !v.isEditor && !opts.asActive) return null;
  const base = (): Obj => pick(rec, KEYS[kind]);
  switch (kind) {
    case 'person': {
      const out = base();
      if (v.isAdmin || v.inSelf(rec.id)) Object.assign(out, pick(rec, ['privacy', 'managedBy']));
      if (v.isAdmin || (rec.claimedBy !== undefined && rec.claimedBy === v.userId)) Object.assign(out, pick(rec, ['claimedBy']));
      return out;
    }
    case 'name':
      return v.canSeeGroup(rec.personId, 'names') ? base() : null;
    case 'parentLink': {
      if (!v.relVisible(rec.childId, rec.parentId)) return null;
      const out = base();
      if (rec.unionId !== undefined && v.unionVisible(rec.unionId)) out.unionId = rec.unionId;
      return out;
    }
    case 'union': {
      const [a, b] = strings(rec.partners);
      if (!v.relVisible(a, b)) return null;
      const out = base();
      if (v.canSeeGroup(a, 'dates') && v.canSeeGroup(b, 'dates')) Object.assign(out, pick(rec, ['start', 'end']));
      return out;
    }
    case 'tie':
      return v.relVisible(rec.fromId, rec.toId) ? base() : null;
    case 'event': {
      let places: boolean;
      if (rec.personId !== undefined && rec.unionId === undefined) {
        if (!v.canSeeGroup(rec.personId, 'dates')) return null;
        places = v.canSeeGroup(rec.personId, 'places');
      } else if (rec.unionId !== undefined && rec.personId === undefined) {
        if (!v.unionVisible(rec.unionId, { ignoreDeletion: opts.unionActive === true }) || !v.unionGroup(rec.unionId, 'dates')) return null;
        places = v.unionGroup(rec.unionId, 'places');
      } else return null;
      const out = base();
      if (places && rec.placeId !== undefined) out.placeId = rec.placeId;
      return out;
    }
    case 'attribute': {
      const groups = Viewer.attributeGroups(rec);
      return groups !== null && groups.every((g) => v.canSeeGroup(rec.personId, g)) ? base() : null;
    }
    case 'place':
      return base();
    case 'media':
      return v.mediaVisible(rec) ? base() : null;
    case 'note':
      return v.noteVisible(rec) ? base() : null;
    case 'termOverride':
      return rec.scope === 'family' || (isObj(rec.scope) && rec.scope.userId === v.userId) ? base() : null;
  }
}

/** Fields of `kind` whose visibility does not depend on the value (used to decide whether an unset may be forwarded). */
function keyHidden(v: Viewer, kind: EntityKind, rec: Obj, key: string): boolean {
  if (!KEYS[kind].includes(key) && !(CONDITIONAL[kind] ?? []).includes(key)) return true;
  switch (kind) {
    case 'person':
      if (key === 'privacy' || key === 'managedBy') return !(v.isAdmin || v.inSelf(rec.id));
      if (key === 'claimedBy') return !v.isAdmin;
      return false;
    case 'event':
      if (key !== 'placeId') return false;
      return rec.personId !== undefined ? !v.canSeeGroup(rec.personId, 'places') : !v.unionGroup(rec.unionId, 'places');
    case 'union': {
      if (key !== 'start' && key !== 'end') return false;
      const [a, b] = strings(rec.partners);
      return !(v.canSeeGroup(a, 'dates') && v.canSeeGroup(b, 'dates'));
    }
    default:
      return false;
  }
}

function projectMember(v: Viewer, m: unknown): Obj | null {
  if (!isObj(m)) return null;
  if (m.removedAt !== undefined && !v.isAdmin) return null;
  return pick(m, v.isAdmin ? [...MEMBER_KEYS, 'removedAt'] : MEMBER_KEYS);
}

function claimVisible(v: Viewer, c: unknown): c is Obj {
  return isObj(c) && (v.isAdmin || c.userId === v.userId);
}

function projectSuggestion(v: Viewer, s: unknown): Obj | null {
  if (!isObj(s)) return null;
  const own = s.authorUserId === v.userId;
  if (!own && !v.isEditor) return null;
  const out = pick(s, SUGGESTION_KEYS);
  const ops = Array.isArray(s.ops) ? s.ops : [];
  const alreadyHidden = isPosInt(s.hiddenOps) ? s.hiddenOps : 0;
  // Reviewers see the proposed ops redacted to what they may see; authors see what they wrote.
  const shown = own ? ops : ops.map((op) => proposeBody(v, op, 0)).filter((op) => op !== null);
  out.ops = shown;
  // Ops redacted entirely are counted, so a copy whose ops were all hidden is still a valid record.
  const hidden = alreadyHidden + ops.length - shown.length;
  if (hidden > 0) out.hiddenOps = hidden;
  return out;
}

/** Founders the viewer's copy holds (non-editors never hold deleted persons). */
function visibleFounders(v: Viewer, ids: unknown): Id[] {
  return strings(ids).filter((id) => {
    const p = v.person(id);
    return p !== undefined && (p.deletedAt === undefined || v.isEditor);
  });
}

function projectSettings(v: Viewer, s: TreeSettings): TreeSettings {
  const out = pick(s as unknown as Obj, SETTINGS_KEYS);
  if (Array.isArray(out.founderIds)) out.founderIds = visibleFounders(v, out.founderIds);
  return out as unknown as TreeSettings;
}

function emptyState(name: string): TreeState {
  return {
    persons: {},
    names: {},
    parentLinks: {},
    unions: {},
    ties: {},
    events: {},
    attributes: {},
    places: {},
    media: {},
    notes: {},
    termOverrides: {},
    members: {},
    claims: {},
    suggestions: {},
    settings: { name, packs: [], defaultVariant: '', privacy: clonePrivacy(DEFAULT_PRIVACY), minorAge: 18, createdAt: 0 },
  };
}

/** Places are shown when a visible event uses them, or (to editors) when nothing references them. */
function placeVisible(v: Viewer, placeId: Id, visibleRefs: ReadonlySet<Id>, anyRefs: ReadonlySet<Id>): boolean {
  const p: unknown = getOwn(v.state.places, placeId);
  if (!isObj(p) || (p.deletedAt !== undefined && !v.isEditor)) return false;
  return visibleRefs.has(placeId) || (v.isEditor && !anyRefs.has(placeId));
}

function placeRefs(v: Viewer): { visible: Set<Id>; any: Set<Id> } {
  const visible = new Set<Id>();
  const any = new Set<Id>();
  for (const e of valuesOf(v.state.events)) {
    if (!isObj(e) || typeof e.placeId !== 'string') continue;
    any.add(e.placeId);
    const pe = projectEntity(v, 'event', e);
    if (pe && pe.placeId === e.placeId) visible.add(e.placeId);
  }
  return { visible, any };
}

/** Ids of the places the viewer's copy of `v.state` holds. */
function visiblePlaces(v: Viewer): Set<Id> {
  const refs = placeRefs(v);
  const out = new Set<Id>();
  for (const id of Object.keys(v.state.places ?? {})) if (id !== '__proto__' && placeVisible(v, id, refs.visible, refs.any)) out.add(id);
  return out;
}

// ───────────── public API ─────────────

/** One viewer's visibility answers for one state, with the index built once (see createVisibility). */
export interface Visibility {
  /** Whether the viewer may see `group` of the person (false for unknown people, and for deleted ones below editor). */
  canSee(personId: Id, group: FieldGroup): boolean;
  /** The audience governing `group` of the person: their override, else the tree default for their category. */
  audienceFor(personId: Id, group: FieldGroup): Audience;
  /** Field mask for one person. */
  visibleGroups(personId: Id): Record<FieldGroup, boolean>;
  /** Whether the viewer's projection (projectState) holds the record, tombstones included (false for missing records). */
  holds(kind: EntityKind, id: Id): boolean;
  /** Whether the person counts as a minor on this day (core `isMinor`). */
  isMinor(personId: Id): boolean;
  /** Whether the person has no claimant and an approved claim on them ended (see `Audience`). */
  formerlyClaimed(personId: Id): boolean;
  /** Whether the person or one of their guardians is formerly claimed, so an empty 'self' admits nobody (see `Audience`). */
  selfReleased(personId: Id): boolean;
}

/**
 * Builds the viewer's evaluation context once (membership, claims, birth-event index, caches)
 * for many questions about the same state. `canSee`, `audienceFor` and `visibleGroups` build a
 * fresh one per call, which costs O(events) each time.
 */
export function createVisibility(state: TreeState, viewer: UserId, today: GregorianDay): Visibility {
  const v = new Viewer(state, viewer, today);
  const can = (personId: Id, group: FieldGroup): boolean => {
    const p = v.person(personId);
    if (!p || (p.deletedAt !== undefined && !v.isEditor)) return false;
    return v.canSeeGroup(personId, group);
  };
  let refs: { visible: Set<Id>; any: Set<Id> } | undefined;
  return {
    canSee: can,
    audienceFor: (personId, group) => v.audienceFor(personId, group),
    visibleGroups: (personId) => {
      const out = {} as Record<FieldGroup, boolean>;
      for (const g of FIELD_GROUPS) out[g] = can(personId, g);
      return out;
    },
    holds: (kind, id) => {
      if (!v.isMember || !isEntityKind(kind) || typeof id !== 'string') return false;
      const rec: unknown = getOwn(state[ENTITY_COLLECTION[kind]] as Obj, id);
      if (!isObj(rec)) return false;
      if (kind !== 'place') return projectEntity(v, kind, rec) !== null;
      // Places depend on which events use them: indexed once (O(events)).
      refs ??= placeRefs(v);
      return placeVisible(v, id, refs.visible, refs.any);
    },
    isMinor: (personId) => v.person(personId) !== undefined && v.minor(personId),
    formerlyClaimed: (personId) => v.formerlyClaimed(personId),
    selfReleased: (personId) => v.selfReleased(personId),
  };
}

export function audienceFor(state: TreeState, personId: Id, group: FieldGroup, today: GregorianDay): Audience {
  return createVisibility(state, '', today).audienceFor(personId, group);
}

export function canSee(state: TreeState, viewer: UserId, personId: Id, group: FieldGroup, today: GregorianDay): boolean {
  return createVisibility(state, viewer, today).canSee(personId, group);
}

/** Field mask for one person: which field groups `viewer` may see. */
export function visibleGroups(state: TreeState, viewer: UserId, personId: Id, today: GregorianDay): Record<FieldGroup, boolean> {
  return createVisibility(state, viewer, today).visibleGroups(personId);
}

/** The state as `viewer` may see it: hidden fields/records removed. Never leaks hidden data. */
export function projectState(state: TreeState, viewer: UserId, today: GregorianDay): TreeState {
  const v = new Viewer(state, viewer, today);
  const name = isObj(state) && isObj(state.settings) && typeof state.settings.name === 'string' ? state.settings.name : '';
  if (!v.isMember) return emptyState(name);
  const out = emptyState(name) as unknown as Record<string, Obj>;
  for (const kind of ENTITY_KINDS) {
    if (kind === 'place') continue;
    const coll = ENTITY_COLLECTION[kind];
    const target = out[coll] as Obj;
    for (const [id, rec] of Object.entries(state[coll] ?? {})) {
      if (id === '__proto__') continue;
      const p = projectEntity(v, kind, rec);
      if (p) target[id] = p;
    }
  }
  const refs = placeRefs(v);
  for (const [id, rec] of Object.entries(state.places ?? {})) {
    if (id !== '__proto__' && placeVisible(v, id, refs.visible, refs.any)) (out.places as Obj)[id] = pick(rec as unknown as Obj, KEYS.place);
  }
  for (const [id, m] of Object.entries(state.members ?? {})) {
    const p = id === '__proto__' ? null : projectMember(v, m);
    if (p) (out.members as Obj)[id] = p;
  }
  for (const [id, c] of Object.entries(state.claims ?? {})) {
    if (id !== '__proto__' && claimVisible(v, c)) (out.claims as Obj)[id] = pick(c, CLAIM_KEYS);
  }
  for (const [id, s] of Object.entries(state.suggestions ?? {})) {
    const p = id === '__proto__' ? null : projectSuggestion(v, s);
    if (p) (out.suggestions as Obj)[id] = p;
  }
  const result = out as unknown as TreeState;
  if (isObj(state.settings)) result.settings = projectSettings(v, state.settings as unknown as TreeSettings);
  return result;
}

/**
 * An applied op as `viewer` may see it (redacted), or null if they should not receive it.
 * `after` is the state after applying; `before`, when given, is the state it was applied to,
 * which lets the projection announce records that enter or leave the viewer's copy only
 * indirectly (places, redacted suggestions). The result may be a batch: companion
 * `entity.put`s of places first, then the redacted op (with `entity.forget`s for records a
 * non-editor no longer holds, e.g. tombstones and a deleted union's couple events), then
 * forgets of places and verbatim restores of suggestions whose redaction changed.
 */
export function projectOp(body: OpBody, after: TreeState, viewer: UserId, today: GregorianDay, before?: TreeState): OpBody | null {
  const v = new Viewer(after, viewer, today);
  if (!v.isMember) return null;
  const p = new OpProjection(v, body, isObj(before) ? before : undefined, today);
  const main = p.applied(body, 0);
  const { pre, post } = p.companions();
  const isBatch = isObj(body) && body.type === 'batch';
  const inner = isBatch ? (main[0]?.type === 'batch' ? main[0].ops : []) : main;
  const ops = [...pre, ...inner, ...post];
  if (ops.length === 0) return null;
  // A leaf projects to itself (redacted) when nothing else is needed, otherwise to one batch;
  // companions are spliced into the top-level batch so nesting never grows.
  if (!isBatch && ops.length === 1 && ops[0]?.type === (body as { type: unknown }).type) return ops[0] as OpBody;
  return { type: 'batch', ops };
}

const PERSON_VISIBILITY_KEYS = ['privacy', 'living', 'managedBy', 'claimedBy'];
const EVENT_VISIBILITY_KEYS = ['type', 'date', 'personId', 'unionId'];
/** Patching these re-assigns a record to other people or another audience/group. */
const OWNERSHIP_KEYS = [
  'personId', 'personIds', 'childId', 'parentId', 'partners', 'fromId', 'toId', 'unionId', 'audience', 'key',
  'sensitivity', 'group', 'scope', 'authorUserId', 'uploadedBy',
];

/**
 * True when applying `body` can change what some viewer may see (privacy fields, roles, claims,
 * living status, guardians, merges, settings.privacy, membership, birth/death events, record
 * ownership including an attribute's group). The server re-sends a fresh projected snapshot
 * after such ops. For every other op, projectOp (given `before`) is closed under apply.
 */
export function opAffectsVisibility(body: OpBody): boolean {
  if (!isObj(body)) return false;
  switch (body.type) {
    case 'entity.patch': {
      const keys = new Set([...(isObj(body.patch) ? Object.keys(body.patch) : []), ...strings(body.unset)]);
      const watch = body.entity === 'person' ? PERSON_VISIBILITY_KEYS : body.entity === 'event' ? EVENT_VISIBILITY_KEYS : OWNERSHIP_KEYS;
      return watch.some((k) => keys.has(k));
    }
    case 'entity.put':
      return body.entity === 'event' && isObj(body.value) && (body.value.type === 'birth' || body.value.type === 'death');
    case 'entity.delete':
      return body.entity === 'person' || body.entity === 'event' || body.entity === 'place';
    case 'entity.restore':
      // Restoring makes a record visible again to viewers below editor, who never held the tombstone.
      return true;
    case 'entity.forget':
      // Projection-only; a server never applies it (authorize denies it), so treat it conservatively.
      return true;
    case 'settings.patch': {
      const keys = [...(isObj(body.patch) ? Object.keys(body.patch) : []), ...strings(body.unset)];
      return keys.includes('privacy') || keys.includes('minorAge');
    }
    case 'member.put':
    case 'member.patch':
    case 'member.remove':
    case 'claim.decide':
    case 'person.merge':
    case 'person.unmerge':
    case 'governance.restore':
      return true;
    case 'suggestion.decide':
      return body.status === 'approved';
    case 'batch':
      return Array.isArray(body.ops) && body.ops.some(opAffectsVisibility);
    default:
      return false;
  }
}

/** Deletes that never change what anyone may see; non-editors get them as tombstone + forget. */
const QUIET_DELETES: ReadonlySet<EntityKind> = new Set(['name', 'parentLink', 'union', 'tie', 'attribute', 'media', 'note', 'termOverride']);
const NOT_SUGGESTIBLE = ['suggestion.create', 'suggestion.decide', 'governance.restore', 'person.unmerge', 'entity.forget'];

/** Entity kinds whose ops can change which places a viewer holds (events and union cascades use places). */
function touchesPlaces(raw: unknown, depth = 0): boolean {
  if (!isObj(raw) || depth > 32) return false;
  if (raw.type === 'batch') return Array.isArray(raw.ops) && raw.ops.some((op) => touchesPlaces(op, depth + 1));
  return typeof raw.type === 'string' && raw.type.startsWith('entity.') && (raw.entity === 'event' || raw.entity === 'place' || raw.entity === 'union');
}

/** Whether any string inside `raw` (a list of proposed bodies) is one of `ids`. */
function mentionsAny(raw: unknown, ids: ReadonlySet<string>, depth = 0): boolean {
  if (typeof raw === 'string') return ids.has(raw);
  if (typeof raw !== 'object' || raw === null || depth > 64) return false;
  return (Array.isArray(raw) ? raw : Object.values(raw)).some((x) => mentionsAny(x, ids, depth + 1));
}

/** Whether a (proposed) body contains a place op whose redaction depends on the place's current visibility. */
function hasPlaceOpOn(raw: unknown, ids: ReadonlySet<Id>, depth = 0): boolean {
  if (!isObj(raw) || depth > 32) return false;
  if (raw.type === 'batch') return Array.isArray(raw.ops) && raw.ops.some((op) => hasPlaceOpOn(op, ids, depth + 1));
  return raw.entity === 'place' && raw.type !== 'entity.put' && typeof raw.id === 'string' && ids.has(raw.id);
}

/**
 * State for projecting one applied body for one viewer: which records the viewer's copy holds
 * as the body's parts are replayed, and the place visibility before/after.
 */
class OpProjection {
  private readonly held = new Map<string, boolean>();
  /** Records the body creates (entity.put), used when `before` is missing. */
  private readonly created = new Set<string>();
  private beforeViewer: Viewer | undefined;
  private placesBefore: Set<Id> | undefined;
  private placesAfter: Set<Id> | undefined;

  constructor(
    readonly v: Viewer,
    private readonly body: unknown,
    readonly before: TreeState | undefined,
    private readonly today: GregorianDay,
  ) {
    this.collectCreated(body, 0);
  }

  private collectCreated(raw: unknown, depth: number): void {
    if (!isObj(raw) || depth > 32) return;
    if (raw.type === 'batch' && Array.isArray(raw.ops)) for (const op of raw.ops) this.collectCreated(op, depth + 1);
    else if (raw.type === 'entity.put' && isEntityKind(raw.entity) && isObj(raw.value)) this.created.add(`${raw.entity}\u0000${idKey(raw.value.id)}`);
  }

  private get vb(): Viewer | undefined {
    if (!this.before) return undefined;
    this.beforeViewer ??= new Viewer(this.before, this.v.userId, this.today);
    return this.beforeViewer;
  }

  /** Whether the viewer's copy held the record before the body was applied. */
  private heldBefore(kind: EntityKind, id: Id): boolean {
    const vb = this.vb;
    if (vb) return projectEntity(vb, kind, getOwn(vb.state[ENTITY_COLLECTION[kind]] as Obj, id)) !== null;
    // Without `before`: a record the body did not create, visible as it was before any deletion.
    if (this.created.has(`${kind}\u0000${id}`)) return false;
    return projectEntity(this.v, kind, getOwn(this.v.state[ENTITY_COLLECTION[kind]] as Obj, id), { asActive: true, unionActive: true }) !== null;
  }

  holds(kind: EntityKind, id: Id): boolean {
    const key = `${kind}\u0000${id}`;
    let h = this.held.get(key);
    if (h === undefined) {
      h = this.heldBefore(kind, id);
      this.held.set(key, h);
    }
    return h;
  }

  /** Parent links that the parts replayed so far created, restored (true) or deleted (false). */
  private readonly linkActive = new Map<Id, boolean>();

  private noteLink(kind: EntityKind, id: Id, active: boolean): void {
    if (kind === 'parentLink') this.linkActive.set(id, active);
  }

  /** Whether a parent link is active at this point of the body (not only at its end). */
  private linkActiveNow(id: Id): boolean {
    const noted = this.linkActive.get(id);
    if (noted !== undefined) return noted;
    if (!this.before) return !this.created.has(`parentLink\u0000${id}`);
    const rec: unknown = getOwn(this.before.parentLinks, id);
    return isObj(rec) && rec.deletedAt === undefined;
  }

  setHeld(kind: EntityKind, id: Id, h: boolean): void {
    this.held.set(`${kind}\u0000${id}`, h);
  }

  placeVisibleAfter(id: Id): boolean {
    this.placesAfter ??= visiblePlaces(this.v);
    return this.placesAfter.has(id);
  }

  placeVisibleBefore(id: Id): boolean | undefined {
    const vb = this.vb;
    if (!vb) return undefined;
    this.placesBefore ??= visiblePlaces(vb);
    return this.placesBefore.has(id);
  }

  /** May a forwarded event carry `placeId`? Only places the viewer's copy holds at some point. */
  placeIdAllowed(placeId: unknown): boolean {
    if (typeof placeId !== 'string') return false;
    const b = this.placeVisibleBefore(placeId);
    return b === undefined || b || this.placeVisibleAfter(placeId);
  }

  /**
   * Places entering or leaving the viewer's copy, and (for reviewers) suggestions whose redaction
   * changed. A proposal is redacted against the current state, which changes without a
   * visibility change in two ways: a place enters or leaves the reviewer's view, or a record
   * the proposal names (its target, person, union, …) is created.
   */
  companions(): { pre: OpBody[]; post: OpBody[] } {
    const pre: OpBody[] = [];
    const post: OpBody[] = [];
    const vb = this.vb;
    if (!vb || !this.before) return { pre, post };
    const changed = new Set<Id>();
    if (touchesPlaces(this.body)) {
      this.placesBefore ??= visiblePlaces(vb);
      this.placesAfter ??= visiblePlaces(this.v);
      for (const id of [...this.placesAfter].sort()) {
        if (this.placesBefore.has(id)) continue;
        changed.add(id);
        // A place the body created is sent by its own (redacted) put.
        const old: unknown = getOwn(this.before.places, id);
        const cur: unknown = getOwn(this.v.state.places, id);
        if (isObj(old) && isObj(cur)) pre.push({ type: 'entity.put', entity: 'place', value: pick(cur, KEYS.place) } as unknown as OpBody);
      }
      for (const id of [...this.placesBefore].sort()) {
        if (this.placesAfter.has(id)) continue;
        changed.add(id);
        post.push({ type: 'entity.forget', entity: 'place', id });
      }
    }
    // Ids of the records the body created (a put only applies to a new id).
    const created = new Set<string>();
    for (const key of this.created) {
      const [kind, id] = key.split('\u0000') as [EntityKind, string];
      if (!isObj(getOwn(this.before[ENTITY_COLLECTION[kind]] as Obj, id)) && isObj(getOwn(this.v.state[ENTITY_COLLECTION[kind]] as Obj, id))) created.add(id);
    }
    if (this.v.isEditor && (changed.size || created.size)) {
      const suggestions: Obj[] = [];
      for (const [id, s] of Object.entries(this.v.state.suggestions ?? {})) {
        if (id === '__proto__' || !isObj(s) || s.authorUserId === this.v.userId) continue;
        const ops = arr(s.ops);
        const places = changed.size > 0 && ops.some((op) => hasPlaceOpOn(op, changed));
        if (!places && !(created.size > 0 && mentionsAny(ops, created))) continue;
        const shown = projectSuggestion(this.v, s);
        if (!shown) continue;
        // Re-sent only when the reviewer's copy (before this body) differs from the new redaction.
        const old = getOwn(this.before.suggestions, id);
        if (!places && isObj(old) && deepEqual(projectSuggestion(vb, old), shown)) continue;
        suggestions.push(shown);
      }
      if (suggestions.length) post.push({ type: 'governance.restore', suggestions } as unknown as OpBody);
    }
    return { pre, post };
  }

  /** The applied body's redaction as a list of bodies to splice into the parent. */
  applied(raw: unknown, depth: number): OpBody[] {
    if (!isObj(raw) || depth > 32) return [];
    const v = this.v;
    const body = raw as unknown as OpBody;
    const s = v.state;
    switch (body.type) {
      case 'entity.put': {
        if (!isEntityKind(body.entity) || !isObj(body.value)) return [];
        const kind = body.entity;
        const id = idKey(body.value.id);
        // Only a put that was applied: the record exists in `after`.
        const fin: unknown = getOwn(s[ENTITY_COLLECTION[kind]] as Obj, id);
        if (!isObj(fin)) return [];
        this.noteLink(kind, id, true);
        // A record a later part deletes again never reaches a non-editor's copy.
        if (fin.deletedAt !== undefined && !v.isEditor) {
          this.setHeld(kind, id, false);
          return [];
        }
        // The value as written by this put (later parts of a batch are replayed by their own ops).
        const value = pickDefined(body.value);
        let out: Obj | null;
        if (kind === 'place') out = this.placeVisibleAfter(id) ? pick(value, KEYS.place) : null;
        else out = projectEntity(v, kind, value);
        if (!out) return [];
        if (kind === 'event' && out.placeId !== undefined && !this.placeIdAllowed(out.placeId)) delete out.placeId;
        this.setHeld(kind, id, true);
        return [{ type: 'entity.put', entity: kind, value: out } as unknown as OpBody];
      }
      case 'entity.patch': {
        if (!isEntityKind(body.entity) || typeof body.id !== 'string' || !isObj(body.patch)) return [];
        const kind = body.entity;
        const patch: Obj = body.patch;
        const unset = strings(body.unset);
        const cur: unknown = getOwn(s[ENTITY_COLLECTION[kind]] as Obj, body.id);
        if (!isObj(cur)) return [];
        // A record a later part deletes is forgotten by a non-editor's copy anyway.
        if (cur.deletedAt !== undefined && !v.isEditor) return [];
        // The record with this patch's values, judged as active (a later part may delete it).
        const rec: Obj = omitKeys(cur, ['deletedAt']);
        for (const [k, x] of Object.entries(patch)) if (x === undefined) delete rec[k]; else rec[k] = x;
        for (const k of unset) delete rec[k];
        let projected: Obj | null;
        if (kind === 'place') projected = this.placeVisibleAfter(body.id) ? pick(rec, KEYS.place) : null;
        else projected = this.holds(kind, body.id) ? projectEntity(v, kind, rec) : null;
        if (!projected) return [];
        if (kind === 'event' && projected.placeId !== undefined && !this.placeIdAllowed(projected.placeId)) delete projected.placeId;
        const outPatch: Obj = {};
        const outUnset = new Set<string>();
        for (const [k, x] of Object.entries(patch)) {
          if (hasOwn(projected, k)) outPatch[k] = projected[k];
          else if (x === undefined && !keyHidden(v, kind, rec, k)) outUnset.add(k);
        }
        for (const k of unset) if (!keyHidden(v, kind, rec, k) && !hasOwn(projected, k)) outUnset.add(k);
        if (Object.keys(outPatch).length === 0 && outUnset.size === 0) return [];
        const out: Obj = { type: 'entity.patch', entity: kind, id: body.id, patch: outPatch };
        if (outUnset.size) out.unset = [...outUnset];
        return [out as unknown as OpBody];
      }
      case 'entity.delete': {
        if (!isEntityKind(body.entity) || typeof body.id !== 'string') return [];
        const kind = body.entity;
        const rec: unknown = getOwn(s[ENTITY_COLLECTION[kind]] as Obj, body.id);
        if (!isObj(rec)) return [];
        this.noteLink(kind, body.id, false);
        if (kind === 'place') {
          // A place is announced only to viewers who can (or could, before deletion) see it.
          const refs = placeRefs(v);
          if (!(refs.visible.has(body.id) || (v.isEditor && !refs.any.has(body.id)))) return [];
          return [{ type: 'entity.delete', entity: kind, id: body.id, ...atOf(body) } as OpBody];
        }
        if (!QUIET_DELETES.has(kind)) {
          // Person and event deletes change visibility; the server follows them with a snapshot.
          return projectEntity(v, kind, rec, { asActive: true }) ? [{ type: 'entity.delete', entity: kind, id: body.id, ...atOf(body) } as OpBody] : [];
        }
        if (!this.holds(kind, body.id)) return [];
        const out: OpBody[] = [{ type: 'entity.delete', entity: kind, id: body.id, ...atOf(body) } as OpBody];
        if (v.isEditor) return out; // editors keep tombstones
        // Non-editors never hold tombstones: the delete runs core's cascade on their copy
        // (detaching name variants and child links), then the tombstones are forgotten.
        if (kind === 'union') {
          for (const e of valuesOf(s.events)) {
            if (!isObj(e) || e.unionId !== body.id || e.deletedAt === undefined || typeof e.id !== 'string') continue;
            if (!this.holds('event', e.id)) continue;
            out.push({ type: 'entity.forget', entity: 'event', id: e.id });
            this.setHeld('event', e.id, false);
          }
        }
        out.push({ type: 'entity.forget', entity: kind, id: body.id });
        this.setHeld(kind, body.id, false);
        return out;
      }
      case 'entity.restore': {
        if (!isEntityKind(body.entity) || typeof body.id !== 'string') return [];
        const kind = body.entity;
        const rec: unknown = getOwn(s[ENTITY_COLLECTION[kind]] as Obj, body.id);
        if (!isObj(rec)) return [];
        this.noteLink(kind, body.id, true);
        let visible: boolean;
        if (kind === 'place') {
          const refs = placeRefs(v);
          visible = refs.visible.has(body.id) || (v.isEditor && !refs.any.has(body.id));
        } else visible = projectEntity(v, kind, rec, { asActive: true }) !== null;
        return visible ? [{ type: 'entity.restore', entity: kind, id: body.id }] : [];
      }
      case 'siblings.reorder': {
        if (typeof body.parentId !== 'string') return [];
        // Inside a batch, later parts may add or delete links: only `after` is known, so the
        // final ranks are sent, to the links that are active at this point. A link that a later
        // part deletes keeps its rank on an editor's tombstone; others forget it.
        const part = depth > 0;
        const links = valuesOf(s.parentLinks).filter(
          (l) => isObj(l) && l.parentId === body.parentId && (part ? this.linkActiveNow(l.id) : l.deletedAt === undefined) && isObj(getOwn(s.persons, l.childId)),
        );
        const visible = links.filter((l) => v.relVisible(l.childId, l.parentId) && (!part || (this.holds('parentLink', l.id) && (l.deletedAt === undefined || v.isEditor))));
        if (visible.length === 0) return [];
        if (!part && visible.length === links.length) {
          // Forwarded even when no child is listed: unlisted ranked children are renumbered too.
          const childIds = strings(body.childIds).filter((c) => visible.some((l) => l.childId === c));
          return [{ type: 'siblings.reorder', parentId: body.parentId, childIds }];
        }
        // In a batch, or when some siblings are hidden: send the resulting ranks of the visible links instead.
        const ops = visible
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .map((l) => ({ type: 'entity.patch', entity: 'parentLink', id: l.id, ...(l.siblingRank !== undefined ? { patch: { siblingRank: l.siblingRank } } : { patch: {}, unset: ['siblingRank'] }) }) as unknown as OpBody);
        return ops;
      }
      case 'suggestion.create': {
        if (!isObj(body.suggestion)) return [];
        const id = idKey(body.suggestion.id);
        if (!isObj(getOwn(s.suggestions, id))) return [];
        // The record as created (a later part of a batch may decide it).
        const sug = projectSuggestion(v, pickDefined(body.suggestion));
        return sug ? [{ type: 'suggestion.create', suggestion: sug } as unknown as OpBody] : [];
      }
      case 'suggestion.decide': {
        if (typeof body.id !== 'string') return [];
        const sug = getOwn(s.suggestions, body.id);
        const shown = projectSuggestion(v, sug);
        if (body.status !== 'approved') {
          return shown ? [{ type: 'suggestion.decide', id: body.id, status: body.status, ...(typeof body.comment === 'string' ? { comment: body.comment } : {}) } as OpBody] : [];
        }
        // An approval applies the suggestion's ops: send their redacted effects, plus the
        // updated suggestion record (as a verbatim restore) to those who can see it.
        const effects = arr(sug?.ops).flatMap((op) => this.applied(op, depth + 1));
        const ops: OpBody[] = shown ? [{ type: 'governance.restore', suggestions: [shown as never] }, ...effects] : effects;
        return ops;
      }
      case 'batch': {
        if (!Array.isArray(body.ops)) return [];
        const ops = body.ops.flatMap((p) => this.applied(p, depth + 1));
        return ops.length ? [{ type: 'batch', ops }] : [];
      }
      case 'entity.forget':
        return [];
      default: {
        const out = projectOther(v, body, 'applied');
        return out ? [out] : [];
      }
    }
  }
}

/** `{ at }` of a delete body, when it carries one (so a replay records the same timestamp). */
function atOf(body: { at?: unknown }): { at?: number } {
  return typeof body.at === 'number' ? { at: body.at } : {};
}

/** Shallow copy without undefined values (what applyOp stores for a put). */
function pickDefined(o: Obj): Obj {
  const out: Obj = {};
  for (const [k, x] of Object.entries(o)) if (x !== undefined) out[k] = x;
  return out;
}

/**
 * Redaction of a proposed body (a suggestion preview, judged against the current state as if
 * it were applied). Only state that cannot change without a visibility change is consulted,
 * except place visibility, whose changes projectOp announces by restoring the suggestion.
 */
function proposeBody(v: Viewer, raw: unknown, depth: number): OpBody | null {
  if (!isObj(raw) || depth > 32) return null;
  const body = raw as unknown as OpBody;
  const s = v.state;
  if (NOT_SUGGESTIBLE.includes(body.type)) return null;
  switch (body.type) {
    case 'entity.put': {
      if (!isEntityKind(body.entity) || !isObj(body.value)) return null;
      const kind = body.entity;
      const rec: Obj = body.value;
      const value = kind === 'place' ? (v.isEditor ? pick(rec, KEYS.place) : null) : projectEntity(v, kind, rec);
      return value ? ({ type: 'entity.put', entity: kind, value } as unknown as OpBody) : null;
    }
    case 'entity.patch': {
      if (!isEntityKind(body.entity) || typeof body.id !== 'string' || !isObj(body.patch)) return null;
      const kind = body.entity;
      const patch: Obj = body.patch;
      const unset = strings(body.unset);
      const cur: unknown = getOwn(s[ENTITY_COLLECTION[kind]] as Obj, body.id);
      if (!isObj(cur)) return null;
      const rec: Obj = { ...cur };
      for (const [k, x] of Object.entries(patch)) if (x === undefined) delete rec[k]; else rec[k] = x;
      for (const k of unset) delete rec[k];
      let projected: Obj | null;
      if (kind === 'place') {
        const refs = placeRefs(v);
        projected = placeVisible(v, body.id, refs.visible, refs.any) ? pick(rec, KEYS.place) : null;
      } else projected = projectEntity(v, kind, rec);
      if (!projected) return null;
      const outPatch: Obj = {};
      const outUnset = new Set<string>();
      for (const [k, x] of Object.entries(patch)) {
        if (hasOwn(projected, k)) outPatch[k] = projected[k];
        else if (x === undefined && !keyHidden(v, kind, rec, k)) outUnset.add(k);
      }
      for (const k of unset) if (!keyHidden(v, kind, rec, k) && !hasOwn(projected, k)) outUnset.add(k);
      if (Object.keys(outPatch).length === 0 && outUnset.size === 0) return null;
      const out: Obj = { type: 'entity.patch', entity: kind, id: body.id, patch: outPatch };
      if (outUnset.size) out.unset = [...outUnset];
      return out as unknown as OpBody;
    }
    case 'entity.delete':
    case 'entity.restore': {
      if (!isEntityKind(body.entity) || typeof body.id !== 'string') return null;
      const kind = body.entity;
      const rec: unknown = getOwn(s[ENTITY_COLLECTION[kind]] as Obj, body.id);
      if (!isObj(rec)) return null;
      let visible: boolean;
      if (kind === 'place') {
        const refs = placeRefs(v);
        visible = refs.visible.has(body.id) || (v.isEditor && !refs.any.has(body.id));
      } else visible = projectEntity(v, kind, rec, { asActive: true }) !== null;
      if (!visible) return null;
      return { type: body.type, entity: kind, id: body.id } as OpBody;
    }
    case 'siblings.reorder': {
      // Judged on the two people's relationship visibility only, not on which links exist now
      // (links come and go without a visibility change, and the preview must not change with them).
      if (typeof body.parentId !== 'string') return null;
      const parentId = body.parentId;
      const childIds = strings(body.childIds).filter((c) => v.relVisible(c, parentId));
      return childIds.length ? { type: 'siblings.reorder', parentId, childIds } : null;
    }
    case 'batch': {
      if (!Array.isArray(body.ops)) return null;
      const ops = body.ops.map((p) => proposeBody(v, p, depth + 1)).filter((p): p is OpBody => p !== null);
      return ops.length ? { type: 'batch', ops } : null;
    }
    default:
      return projectOther(v, body, 'proposed');
  }
}

/** Structural and governance bodies, redacted the same way whether applied or proposed. */
function projectOther(v: Viewer, body: OpBody, mode: 'applied' | 'proposed'): OpBody | null {
  const s = v.state;
  switch (body.type) {
    case 'person.merge':
      return typeof body.keepId === 'string' && typeof body.mergeId === 'string' ? { type: 'person.merge', keepId: body.keepId, mergeId: body.mergeId } : null;
    case 'person.unmerge': {
      if (typeof body.keepId !== 'string' || typeof body.mergeId !== 'string' || !isObj(body.restore)) return null;
      const restore: Partial<Record<EntityKind, Obj[]>> = {};
      for (const [k, recs] of Object.entries(body.restore)) {
        if (!isEntityKind(k) || !Array.isArray(recs)) continue;
        const kept = recs
          .map((r) => (k === 'place' ? (v.isEditor && isObj(r) ? pick(r, KEYS.place) : null) : projectEntity(v, k, getOwn(s[ENTITY_COLLECTION[k]] as Obj, idKey(isObj(r) ? r.id : '')))))
          .filter((r): r is Obj => r !== null);
        if (kept.length) restore[k] = kept;
      }
      const out: Obj = { type: 'person.unmerge', keepId: body.keepId, mergeId: body.mergeId, restore };
      const claims = arr(body.claims).filter((c) => claimVisible(v, c)).map((c) => pick(c as unknown as Obj, CLAIM_KEYS));
      const members = arr(body.members).map((m) => projectMember(v, getOwn(s.members, idKey(isObj(m) ? m.userId : '')))).filter((m) => m !== null);
      if (claims.length) out.claims = claims;
      if (members.length) out.members = members;
      if (Array.isArray(body.founderIds)) out.founderIds = visibleFounders(v, body.founderIds);
      return out as unknown as OpBody;
    }
    case 'settings.patch': {
      if (!isObj(body.patch)) return null;
      const patch = pick(body.patch, SETTINGS_KEYS);
      if (Array.isArray(patch.founderIds)) patch.founderIds = visibleFounders(v, patch.founderIds);
      const out: Obj = { type: 'settings.patch', patch };
      const unset = strings(body.unset).filter((k) => SETTINGS_KEYS.includes(k));
      if (unset.length) out.unset = unset;
      return out as unknown as OpBody;
    }
    case 'member.put': {
      if (!isObj(body.member)) return null;
      const m = projectMember(v, mode === 'applied' ? getOwn(s.members, idKey(body.member.userId)) : body.member);
      return m ? ({ type: 'member.put', member: m } as unknown as OpBody) : null;
    }
    case 'member.patch': {
      if (typeof body.userId !== 'string' || !isObj(body.patch)) return null;
      const cur = getOwn(s.members, body.userId);
      if (!cur) return null;
      if (mode === 'applied' && cur.removedAt !== undefined && !v.isAdmin) return { type: 'member.remove', userId: body.userId };
      const allowed = v.isAdmin ? [...MEMBER_KEYS, 'removedAt'] : MEMBER_KEYS;
      const out: Obj = { type: 'member.patch', userId: body.userId, patch: pick(body.patch, allowed) };
      const unset = strings(body.unset).filter((k) => allowed.includes(k));
      if (unset.length) out.unset = unset;
      return out as unknown as OpBody;
    }
    case 'member.remove':
      return typeof body.userId === 'string' ? { type: 'member.remove', userId: body.userId } : null;
    case 'claim.request':
      return claimVisible(v, body.claim) ? ({ type: 'claim.request', claim: pick(body.claim, CLAIM_KEYS) } as unknown as OpBody) : null;
    case 'claim.decide': {
      const c = typeof body.id === 'string' ? getOwn(s.claims, body.id) : undefined;
      return claimVisible(v, c) ? { type: 'claim.decide', id: body.id, status: body.status } : null;
    }
    case 'governance.restore': {
      const out: Obj = { type: 'governance.restore' };
      const members = arr(body.members).map((m) => projectMember(v, isObj(m) ? getOwn(s.members, idKey(m.userId)) : undefined)).filter((m) => m !== null);
      const claims = arr(body.claims).map((c) => (isObj(c) ? getOwn(s.claims, idKey(c.id)) : undefined)).filter((c) => claimVisible(v, c)).map((c) => pick(c as unknown as Obj, CLAIM_KEYS));
      const suggestions = arr(body.suggestions).map((x) => projectSuggestion(v, isObj(x) ? getOwn(s.suggestions, idKey(x.id)) : undefined)).filter((x) => x !== null);
      const persons = arr(body.persons).map((p) => projectEntity(v, 'person', isObj(p) ? getOwn(s.persons, idKey(p.id)) : undefined)).filter((p) => p !== null);
      if (members.length) out.members = members;
      if (claims.length) out.claims = claims;
      if (suggestions.length) out.suggestions = suggestions;
      if (persons.length) out.persons = persons;
      return Object.keys(out).length > 1 ? (out as unknown as OpBody) : null;
    }
    default:
      return null;
  }
}
