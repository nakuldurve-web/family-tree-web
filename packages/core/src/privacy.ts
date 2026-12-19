/**
 * Privacy evaluation and per-viewer projection.
 *
 * Audience semantics (see `Audience` in model.ts): members ⊃ editors ⊃ admins by role;
 * 'self' = the person's claimant plus the claimants of its guardians, falling back to
 * admins only when none of those is claimed; `{ only }` = claimants of the listed
 * persons plus everyone 'self' covers. The 'self' set of a person always sees that
 * person's fields, and note authors always see their own notes.
 *
 * Projection is built by whitelisting known fields per record type, so unknown or
 * future fields are never forwarded, and anything in doubt is hidden.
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
import { ENTITY_COLLECTION, ENTITY_KINDS, getOwn, hasOwn, isEntityKind, strings, valuesOf } from './internal/collections';
import { isAudience, isObj } from './internal/guards';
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
  attribute: ['id', 'personId', 'key', 'value', 'sensitivity', 'consent', 'deletedAt'],
  place: ['id', 'name', 'names', 'location', 'deletedAt'],
  media: ['id', 'kind', 'storageKey', 'mime', 'bytes', 'personIds', 'caption', 'audience', 'uploadedBy', 'createdAt', 'deletedAt'],
  note: ['id', 'personId', 'body', 'authorUserId', 'audience', 'createdAt', 'deletedAt'],
  termOverride: ['id', 'scope', 'path', 'variant', 'term', 'deletedAt'],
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

  private minor(pid: Id): boolean {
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
    return claimants.size > 0 ? claimants.has(this.userId) : this.isAdmin;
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

  unionVisible(uid: unknown): boolean {
    if (typeof uid !== 'string') return false;
    const u: unknown = getOwn(this.state.unions, uid);
    if (!isObj(u) || (u.deletedAt !== undefined && !this.isEditor)) return false;
    const [a, b] = strings(u.partners);
    return a !== undefined && b !== undefined && this.relVisible(a, b);
  }

  /** Field groups an attribute belongs to; all of them must be visible. */
  static attributeGroups(a: Obj): FieldGroup[] {
    const groups: FieldGroup[] = [];
    if (typeof a.key === 'string' && a.key.startsWith('contact.')) groups.push('contact');
    if (a.sensitivity !== 'normal') groups.push('special');
    if (groups.length === 0) groups.push('attributes');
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

/** Projection of one entity record for the viewer, or null when hidden. */
function projectEntity(v: Viewer, kind: EntityKind, rec: unknown, opts: { asActive?: boolean } = {}): Obj | null {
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
        if (!v.unionVisible(rec.unionId) || !v.unionGroup(rec.unionId, 'dates')) return null;
        places = v.unionGroup(rec.unionId, 'places');
      } else return null;
      const out = base();
      if (places && rec.placeId !== undefined) out.placeId = rec.placeId;
      return out;
    }
    case 'attribute':
      return Viewer.attributeGroups(rec).every((g) => v.canSeeGroup(rec.personId, g)) ? base() : null;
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
  // Reviewers see the proposed ops redacted to what they may see; authors see what they wrote.
  out.ops = own ? ops : ops.map((op) => projectBody(v, op, 'proposed', 0)).filter((op) => op !== null);
  return out;
}

function projectSettings(s: TreeSettings): TreeSettings {
  return pick(s as unknown as Obj, SETTINGS_KEYS) as unknown as TreeSettings;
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

// ───────────── public API ─────────────

export function audienceFor(state: TreeState, personId: Id, group: FieldGroup, today: GregorianDay): Audience {
  return new Viewer(state, '', today).audienceFor(personId, group);
}

export function canSee(state: TreeState, viewer: UserId, personId: Id, group: FieldGroup, today: GregorianDay): boolean {
  const v = new Viewer(state, viewer, today);
  const p = v.person(personId);
  if (!p || (p.deletedAt !== undefined && !v.isEditor)) return false;
  return v.canSeeGroup(personId, group);
}

/** Field mask for one person: which field groups `viewer` may see. */
export function visibleGroups(state: TreeState, viewer: UserId, personId: Id, today: GregorianDay): Record<FieldGroup, boolean> {
  const out = {} as Record<FieldGroup, boolean>;
  for (const g of FIELD_GROUPS) out[g] = canSee(state, viewer, personId, g, today);
  return out;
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
  if (isObj(state.settings)) result.settings = projectSettings(state.settings as unknown as TreeSettings);
  return result;
}

/** An applied op as `viewer` may see it (redacted), or null if they should not receive it. `after` is the state after applying. */
export function projectOp(body: OpBody, after: TreeState, viewer: UserId, today: GregorianDay): OpBody | null {
  const v = new Viewer(after, viewer, today);
  if (!v.isMember) return null;
  return projectBody(v, body, 'applied', 0);
}

const PERSON_VISIBILITY_KEYS = ['privacy', 'living', 'managedBy', 'claimedBy'];
const EVENT_VISIBILITY_KEYS = ['type', 'date', 'personId', 'unionId'];
/** Patching these re-assigns a record to other people or another audience/group. */
const OWNERSHIP_KEYS = [
  'personId', 'personIds', 'childId', 'parentId', 'partners', 'fromId', 'toId', 'unionId', 'audience', 'key',
  'sensitivity', 'scope', 'authorUserId', 'uploadedBy',
];

/**
 * True when applying `body` can change what some viewer may see (privacy fields, roles, claims,
 * living status, guardians, merges, settings.privacy, membership, birth/death events, record
 * ownership). The server re-sends a fresh projected snapshot after such ops.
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

/**
 * Redacts one body. In 'applied' mode records are read from the viewer's state (the state
 * after the op); in 'proposed' mode (suggestion previews) put/patch values are evaluated as
 * if they were applied to the current state.
 */
function projectBody(v: Viewer, raw: unknown, mode: 'applied' | 'proposed', depth: number): OpBody | null {
  if (!isObj(raw) || depth > 16) return null;
  const body = raw as unknown as OpBody;
  const s = v.state;
  switch (body.type) {
    case 'entity.put': {
      if (!isEntityKind(body.entity) || !isObj(body.value)) return null;
      const kind = body.entity;
      const rec: unknown = mode === 'applied' ? getOwn(s[ENTITY_COLLECTION[kind]] as Obj, idKey(body.value.id)) : body.value;
      if (!isObj(rec)) return null;
      let value: Obj | null;
      if (kind === 'place') {
        const refs = placeRefs(v);
        value = mode === 'proposed' ? (v.isEditor ? pick(rec, KEYS.place) : null) : placeVisible(v, idKey(rec.id), refs.visible, refs.any) ? pick(rec, KEYS.place) : null;
      } else value = projectEntity(v, kind, rec);
      return value ? ({ type: 'entity.put', entity: kind, value } as unknown as OpBody) : null;
    }
    case 'entity.patch': {
      if (!isEntityKind(body.entity) || typeof body.id !== 'string' || !isObj(body.patch)) return null;
      const kind = body.entity;
      const patch: Obj = body.patch;
      const unset = strings(body.unset);
      const cur: unknown = getOwn(s[ENTITY_COLLECTION[kind]] as Obj, body.id);
      if (!isObj(cur)) return null;
      let rec: Obj = cur;
      if (mode === 'proposed') {
        rec = { ...cur };
        for (const [k, x] of Object.entries(patch)) if (x === undefined) delete rec[k]; else rec[k] = x;
        for (const k of unset) delete rec[k];
      }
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
      // A place is announced only to viewers who can (or could, before deletion) see it.
      let visible: boolean;
      if (kind === 'place') {
        const refs = placeRefs(v);
        visible = refs.visible.has(body.id) || (v.isEditor && !refs.any.has(body.id));
      } else visible = projectEntity(v, kind, rec, { asActive: true }) !== null;
      if (!visible) return null;
      return { type: body.type, entity: kind, id: body.id } as OpBody;
    }
    case 'siblings.reorder': {
      if (typeof body.parentId !== 'string') return null;
      const links = valuesOf(s.parentLinks).filter(
        (l) => isObj(l) && l.parentId === body.parentId && l.deletedAt === undefined && isObj(getOwn(s.persons, l.childId)),
      );
      const visible = links.filter((l) => v.relVisible(l.childId, l.parentId));
      if (visible.length === 0) return null;
      if (mode === 'proposed' || visible.length === links.length) {
        const childIds = strings(body.childIds).filter((c) => visible.some((l) => l.childId === c));
        return childIds.length ? { type: 'siblings.reorder', parentId: body.parentId, childIds } : null;
      }
      // Some siblings are hidden: send the resulting ranks of the visible links instead.
      const ops = visible
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((l) => ({ type: 'entity.patch', entity: 'parentLink', id: l.id, ...(l.siblingRank !== undefined ? { patch: { siblingRank: l.siblingRank } } : { patch: {}, unset: ['siblingRank'] }) }) as unknown as OpBody);
      return { type: 'batch', ops };
    }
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
      if (Array.isArray(body.founderIds)) out.founderIds = strings(body.founderIds);
      return out as unknown as OpBody;
    }
    case 'settings.patch': {
      if (!isObj(body.patch)) return null;
      const out: Obj = { type: 'settings.patch', patch: pick(body.patch, SETTINGS_KEYS) };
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
    case 'suggestion.create': {
      if (!isObj(body.suggestion)) return null;
      const sug = projectSuggestion(v, mode === 'applied' ? getOwn(s.suggestions, idKey(body.suggestion.id)) : body.suggestion);
      return sug ? ({ type: 'suggestion.create', suggestion: sug } as unknown as OpBody) : null;
    }
    case 'suggestion.decide': {
      if (typeof body.id !== 'string') return null;
      const sug = getOwn(s.suggestions, body.id);
      const shown = projectSuggestion(v, sug);
      if (body.status !== 'approved' || mode === 'proposed') {
        return shown ? ({ type: 'suggestion.decide', id: body.id, status: body.status, ...(typeof body.comment === 'string' ? { comment: body.comment } : {}) } as OpBody) : null;
      }
      // An approval applies the suggestion's ops: send their redacted effects, plus the
      // updated suggestion record (as a verbatim restore) to those who can see it.
      const effects = arr(sug?.ops).map((op) => projectBody(v, op, 'applied', depth + 1)).filter((op): op is OpBody => op !== null);
      const ops: OpBody[] = shown ? [{ type: 'governance.restore', suggestions: [shown as never] }, ...effects] : effects;
      return ops.length ? { type: 'batch', ops } : null;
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
    case 'batch': {
      if (!Array.isArray(body.ops)) return null;
      const ops = body.ops.map((p) => projectBody(v, p, mode, depth + 1)).filter((p): p is OpBody => p !== null);
      return ops.length ? { type: 'batch', ops } : null;
    }
    default:
      return null;
  }
}
