/**
 * Who may apply which op.
 *
 * - owner: everything (but governance.restore, below);
 * - admin: everything except creating/changing/removing an owner (including revoking the owner's
 *   claim) and blanking the tree name;
 * - editor: entity and structural ops, own claim requests and suggestions, deciding suggestions
 *   whose ops they could apply themselves; never settings, membership or claim decisions;
 * - contributor/viewer: "self edits" on their own claimed person (and minors they guard),
 *   own claim requests and own suggestions (contributor only); anything else becomes a
 *   suggestion for contributors and is denied for viewers.
 *
 * Authorship (every role, owners included): a new record (entity.put) must name its author in its
 * authorship fields (model.ts AUTHORSHIP_FIELDS: Person.createdBy, MediaItem.uploadedBy,
 * Note.authorUserId) and in any consent it records (Attribute.consent.grantedBy, also when a patch
 * writes one); entity.patch may never change authorship. The author is the actor, except for the ops
 * of a suggestion being approved, whose author is the suggestion's author (so approvals keep working).
 * A suggestion must be authored by its creator and its ops must be authored by them. Ops the server
 * applies itself skip authorize, and stored inverses never create records, so both keep the
 * recorded authors.
 *
 * No blind writes: an editor may only patch, delete or restore a record their own projection holds
 * (projectState for the editor on the caller's day); a missing record is refused the same way unless
 * an earlier put of the same body creates it. Deleting a person the editor sees still deletes the
 * person's hidden records with it; the stored inverse of that deletion (an undo, judged with
 * `storedInverse`) may restore them, and nothing else may.
 *
 * governance.restore (every role, owners included) is accepted only as a stored inverse from the
 * host's log (`AuthorizeOptions.fromLog`, an undo): it writes member, claim, person and suggestion
 * records verbatim, so a client could otherwise take over a claim or forge a suggestion's author.
 *
 * Personal term overrides (`TermOverride.scope.userId`) follow the authorship rule: created only for
 * the author, and applyOp never changes a personal scope.
 *
 * Minors: an editor may not change the visibility-deciding fields of any minor (core isMinor on the
 * caller's day) unless they are the minor's 'self' (the minor's or a guardian's claimant), whether or
 * not the minor has a guardian or claimant: the fields listed below, plus any change of the people of
 * a media item showing a minor, the audience or person of any note about a minor (their own included),
 * re-pointing a name, event, attribute or note onto a minor, deleting a minor's guardian (which drops
 * the minor's managedBy), merging a minor, and restoring a deleted minor without the birth event
 * that makes them one (a restored person's deleted births no longer count).
 *
 * Hardening beyond the role table: an editor may not change what protects a person whose 'self'
 * is someone else (claimed by another member, or guarded by another member's claimed person, or
 * formerly claimed: an approved claim on them ended, so their 'self' admits nobody but their
 * guardians' claimants):
 * person.privacy/managedBy/living (living decides the deceased/minor defaults); the audience or
 * uploader of their media, or dropping them from a media item's people, and the audience, author or person of notes the editor did not write
 * (uploaders and authors always see their own records); the person, key, sensitivity or pack
 * field group of their names, events and attributes (which decide the governing audience and
 * field groups; a group can only narrow, but moving it can still widen one viewer's view); the date
 * or type of their birth events, or deleting them (birth decides minor status); nor merge
 * such a person in either direction (a merge keeps one node's privacy and living status and
 * unions the guardians, so it can re-label the other node's data). Owners and admins remain
 * unrestricted.
 *
 * Projection-only bodies are never accepted from clients, whatever the role: entity.forget, and
 * suggestion records carrying `hiddenOps` (a redacted copy) in suggestion.create or
 * governance.restore, which also may not restore a suggestion holding an entity.forget.
 *
 * Internal inverse ops carry records that are written verbatim, so they are checked against the
 * state: person.unmerge from an admin may not touch the owner's member record or create an owner;
 * from an editor it must involve two people nobody has claimed (directly or as guardian) and may
 * only re-point records between them (no member records, claimedBy changes or approved claims,
 * and no protected-field changes on other people). Other unmerges need an admin.
 */
import type { GregorianDay } from '@ft/dates';
import type { AuthDecision, EntityKind, Id, LifeEvent, OpBody, Role, TreeState, UserId } from './model';
import { birthEventsByPerson, isMinorGiven } from './graph';
import { AUTHORSHIP_FIELDS, RECORD_LIMITS } from './model';
import { ENTITY_COLLECTION, getOwn, isActive, isEntityKind, strings, valuesOf } from './internal/collections';
import { deepEqual, mapId } from './internal/equal';
import { isObj } from './internal/guards';
import { createVisibility, type Visibility } from './privacy';
import { activeMember } from './selectors';

const ALLOW: AuthDecision = { kind: 'allow' };
const SUGGEST: AuthDecision = { kind: 'suggest' };
const deny = (reason: string): AuthDecision => ({ kind: 'deny', reason });

const SELF_PERSON_FIELDS = ['sex', 'living', 'privacy'];
/** Person fields that decide who may see the person's data. */
const PROTECTING_PERSON_FIELDS = ['privacy', 'managedBy', 'living'];

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Fields that move a person-scoped record to another person or field group. */
const REASSIGN_FIELDS: Partial<Record<EntityKind, readonly string[]>> = {
  name: ['personId'],
  event: ['personId', 'unionId'],
  attribute: ['personId', 'key', 'sensitivity', 'group'],
};

const BLIND = 'editors can only change records they can see';
const PRIVACY = "only the person (or their guardian) can change a claimed person's or a minor's visibility";

interface Ctx {
  state: TreeState;
  actor: UserId;
  role: Role;
  /** Persons the actor may self-edit: their claimed person and minors managed by it. */
  self: ReadonlySet<Id>;
  /** Whom new records must name as their author: the actor, or the author of a suggestion being approved. */
  author: UserId;
  /** `${kind}\0${id}` of records an entity.put in the body being judged creates. */
  created: ReadonlySet<string>;
  /** `${kind}\0${id}` of records an entity.restore in the body being judged restores. */
  restored: ReadonlySet<string>;
  /** The body is a stored inverse of the actor's own op, replayed by the host (see `AuthorizeOptions`). */
  storedInverse: boolean;
  /** The body is a stored inverse of any member's op, taken from the host's log (see `AuthorizeOptions`). */
  fromLog: boolean;
  facts: Facts;
}

/** Host-supplied context for `authorize`. */
export interface AuthorizeOptions {
  /**
   * Set only by a host judging a stored inverse (an undo) of an op the actor applied themselves,
   * taken from its own log, never for a body a client sent. It lets an editor take back the
   * records their own deletion of a person removed that are hidden from them (see the module doc);
   * every other rule applies as usual.
   */
  storedInverse?: boolean;
  /**
   * Set only by a host judging a stored inverse (an undo) taken from its own log, of anyone's op
   * (implied by `storedInverse`). governance.restore writes member, claim, person and suggestion
   * records verbatim (claimants, authors, roles), so it is accepted only then: a client sending
   * one could hand itself someone's claim or forge a suggestion in another member's name.
   */
  fromLog?: boolean;
}

/** Answers that need an index or the actor's projection, built on first use. */
class Facts {
  private vis: Visibility | undefined;
  private wards: Map<Id, Id[]> | undefined;
  private births: Map<Id, LifeEvent[]> | undefined;

  constructor(
    private readonly state: TreeState,
    private readonly actor: UserId,
    readonly today: GregorianDay,
  ) {}

  get visibility(): Visibility {
    this.vis ??= createVisibility(this.state, this.actor, this.today);
    return this.vis;
  }

  /** Birth events of a person, deleted ones included. */
  birthsOf(pid: Id): LifeEvent[] {
    this.births ??= birthEventsByPerson(this.state);
    return this.births.get(pid) ?? [];
  }

  /** Active persons that `pid` guards (managedBy). */
  wardsOf(pid: Id): Id[] {
    if (!this.wards) {
      this.wards = new Map();
      for (const p of valuesOf(this.state.persons)) {
        if (!isActive(p)) continue;
        for (const g of strings(p.managedBy)) this.wards.set(g, [...(this.wards.get(g) ?? []), p.id]);
      }
    }
    return this.wards.get(pid) ?? [];
  }
}

/** Today's date in UTC, for callers that pass no day. */
function utcToday(): GregorianDay {
  const d = new Date();
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/**
 * Permission check for an actor proposing a body. `today` decides who is a minor and what the
 * actor's projection holds; pass the day the host projects with (defaults to the UTC day now).
 */
export function authorize(state: TreeState, actor: UserId, body: OpBody, today?: GregorianDay, opts: AuthorizeOptions = {}): AuthDecision {
  const m = activeMember(state, actor);
  if (!m) return deny('not a member of this tree');
  const ctx: Ctx = {
    state,
    actor,
    role: m.role,
    self: selfSet(state, actor),
    author: actor,
    created: touchedKeys(body),
    restored: touchedKeys(body, new Set(), 0, 'entity.restore'),
    storedInverse: opts.storedInverse === true,
    fromLog: opts.fromLog === true || opts.storedInverse === true,
    facts: new Facts(state, actor, today ?? utcToday()),
  };
  return decide(ctx, body, 0);
}

/**
 * Keys of the records entity.puts in `body` create (through batches, not into suggestions), or
 * with `type` 'entity.restore', of the records its entity.restores restore.
 */
function touchedKeys(body: unknown, out = new Set<string>(), depth = 0, type: 'entity.put' | 'entity.restore' = 'entity.put'): Set<string> {
  if (!isObj(body) || depth > RECORD_LIMITS.opDepth) return out;
  if (body.type === 'batch') for (const op of arr(body.ops)) touchedKeys(op, out, depth + 1, type);
  else if (body.type !== type || !isEntityKind(body.entity)) return out;
  else if (type === 'entity.put' && isObj(body.value) && typeof body.value.id === 'string') out.add(`${body.entity}\u0000${body.value.id}`);
  else if (type === 'entity.restore' && typeof body.id === 'string') out.add(`${body.entity}\u0000${body.id}`);
  return out;
}

function selfSet(state: TreeState, actor: UserId): Set<Id> {
  const own = valuesOf(state.persons).filter((p) => isActive(p) && p.claimedBy === actor).map((p) => p.id);
  const out = new Set<Id>(own);
  if (own.length) {
    for (const p of valuesOf(state.persons)) {
      if (isActive(p) && strings(p.managedBy).some((g) => own.includes(g))) out.add(p.id);
    }
  }
  return out;
}

/** Claimants who count as 'self' for a person: its own claimant and its guardians' claimants. */
function selfClaimants(state: TreeState, pid: Id): Set<UserId> {
  const out = new Set<UserId>();
  const p = getOwn(state.persons, pid);
  if (!p) return out;
  if (p.claimedBy !== undefined) out.add(p.claimedBy);
  for (const g of strings(p.managedBy)) {
    const gp = getOwn(state.persons, g);
    if (gp?.claimedBy !== undefined) out.add(gp.claimedBy);
  }
  return out;
}

function combine(parts: AuthDecision[]): AuthDecision {
  const denied = parts.find((p) => p.kind === 'deny');
  if (denied) return denied;
  return parts.some((p) => p.kind === 'suggest') ? SUGGEST : ALLOW;
}

function decide(c: Ctx, body: OpBody, depth: number): AuthDecision {
  if (!isObj(body) || typeof body.type !== 'string') return deny('malformed op');
  if (depth > RECORD_LIMITS.opDepth) return deny('op nesting too deep');
  if (body.type === 'batch') {
    if (!Array.isArray(body.ops)) return deny('malformed batch');
    return combine(body.ops.map((p) => decide(c, p, depth + 1)));
  }
  // Bodies that only a server's privacy projection produces.
  if (body.type === 'entity.forget') return deny('entity.forget is sent by servers only');
  if (body.type === 'suggestion.create' && isObj(body.suggestion) && body.suggestion.hiddenOps !== undefined) {
    return deny('a suggestion with hidden ops is a projected copy and cannot be submitted');
  }
  if (body.type === 'governance.restore') {
    // It writes governance records verbatim (Person.claimedBy, authors, roles): only undo may.
    if (!c.fromLog) return deny('governance.restore is only applied as an undo (it writes member, claim, person and suggestion records verbatim)');
    // It writes suggestion records verbatim: a projected copy would replace the full suggestion
    // with its redaction, and an entity.forget inside one would wait to be approved.
    for (const sug of arr(body.suggestions)) {
      if (isObj(sug) && sug.hiddenOps !== undefined) return deny('a suggestion with hidden ops is a projected copy and cannot be restored');
      if (isObj(sug) && arr(sug.ops).some((op) => holdsForget(op, depth + 1))) return deny('entity.forget is sent by servers only');
    }
  }
  // Authorship binds every role, owners included.
  const forged = body.type === 'suggestion.create' ? suggestionAuthorship(c, body, depth) : authorshipViolation(body, c.author);
  if (forged) return deny(forged);
  switch (c.role) {
    case 'owner':
      // An approval applies ops on the suggestion author's behalf: their authorship is checked.
      return body.type === 'suggestion.decide' && body.status === 'approved' ? canApprove(c, body.id, depth) : ALLOW;
    case 'admin':
      return adminRule(c, body, depth);
    case 'editor':
      return editorRule(c, body, depth);
    case 'contributor':
    case 'viewer':
      return memberRule(c, body);
  }
}

/** Whether a (proposed) body contains entity.forget, through batches. */
function holdsForget(body: unknown, depth: number): boolean {
  if (!isObj(body) || depth > RECORD_LIMITS.opDepth) return false;
  if (body.type === 'entity.forget') return true;
  return body.type === 'batch' && arr(body.ops).some((op) => holdsForget(op, depth + 1));
}

/**
 * Why a leaf body forges authorship (see the module doc), or null. `author` is whom new records
 * must name: the actor, or the author of the suggestion whose ops are judged.
 */
function authorshipViolation(body: unknown, author: UserId): string | null {
  if (!isObj(body) || !isEntityKind(body.entity)) return null;
  const kind = body.entity;
  const fields = AUTHORSHIP_FIELDS[kind] ?? [];
  if (body.type === 'entity.put') {
    const v: unknown = body.value;
    if (!isObj(v)) return null; // applyOp rejects it
    for (const f of fields) if (v[f] !== author) return `a new ${kind} must name its author (${f}: ${author})`;
    if (kind === 'attribute' && v.consent !== undefined && !(isObj(v.consent) && v.consent.grantedBy === author)) {
      return 'consent can only be recorded in your own name';
    }
    if (kind === 'termOverride' && isObj(v.scope) && v.scope.userId !== author) return 'a personal term override can only be created for yourself';
    return null;
  }
  if (body.type === 'entity.patch') {
    const p: unknown = body.patch;
    const touched = [...(isObj(p) ? Object.keys(p) : []), ...strings(body.unset)];
    const f = fields.find((x) => touched.includes(x));
    if (f !== undefined) return `${f} cannot be changed: authorship is fixed when the record is created`;
    if (kind === 'attribute' && isObj(p) && p.consent !== undefined && !(isObj(p.consent) && p.consent.grantedBy === author)) {
      return 'consent can only be recorded in your own name';
    }
    if (kind === 'termOverride' && isObj(p) && isObj(p.scope) && p.scope.userId !== author) return 'a personal term override can only be created for yourself';
  }
  return null;
}

/** A suggestion is authored by its creator, and so are the records its ops create (through batches). */
function suggestionAuthorship(c: Ctx, body: Extract<OpBody, { type: 'suggestion.create' }>, depth: number): string | null {
  const sug: unknown = body.suggestion;
  if (!isObj(sug)) return null; // applyOp rejects it
  if (sug.authorUserId !== c.actor) return 'suggestions must be authored by yourself';
  const walk = (op: unknown, d: number): string | null => {
    if (!isObj(op) || d > RECORD_LIMITS.opDepth) return null;
    if (op.type === 'batch') {
      for (const x of arr(op.ops)) {
        const why = walk(x, d + 1);
        if (why) return why;
      }
      return null;
    }
    return authorshipViolation(op, c.actor);
  };
  for (const op of arr(sug.ops)) {
    const why = walk(op, depth + 1);
    if (why) return `suggestion op: ${why}`;
  }
  return null;
}

/**
 * A suggestion may only be approved by someone allowed to apply its ops directly. Authorship
 * of its ops is judged against the suggestion's author.
 */
function canApprove(c: Ctx, suggestionId: unknown, depth: number): AuthDecision {
  const s = typeof suggestionId === 'string' ? getOwn(c.state.suggestions, suggestionId) : undefined;
  if (!s) return ALLOW; // applyOp reports the missing suggestion
  const created = new Set(c.created);
  const restored = new Set(c.restored);
  for (const op of arr(s.ops)) {
    touchedKeys(op, created, depth + 1);
    touchedKeys(op, restored, depth + 1, 'entity.restore');
  }
  const onBehalf: Ctx = { ...c, author: s.authorUserId, created, restored };
  // The ops sit one level below the decide body, as applyOp counts them.
  const d = combine(arr(s.ops).map((op) => decide(onBehalf, op as OpBody, depth + 1)));
  return d.kind === 'allow' ? ALLOW : deny(`approving this suggestion requires permission for its ops${d.kind === 'deny' ? `: ${d.reason}` : ''}`);
}

function adminRule(c: Ctx, body: OpBody, depth: number): AuthDecision {
  const ownerOnly = deny('only the owner can create, change or remove the owner');
  const isOwner = (u: unknown): boolean => typeof u === 'string' && getOwn(c.state.members, u)?.role === 'owner';
  const touchesOwner = (members: unknown): boolean => arr(members).some((m) => !isObj(m) || m.role === 'owner' || isOwner(m.userId));
  switch (body.type) {
    case 'member.put':
      return isObj(body.member) && (body.member.role === 'owner' || isOwner(body.member.userId)) ? ownerOnly : ALLOW;
    case 'member.patch':
      return isOwner(body.userId) || (isObj(body.patch) && body.patch.role === 'owner') ? ownerOnly : ALLOW;
    case 'member.remove':
      return isOwner(body.userId) ? ownerOnly : ALLOW;
    case 'governance.restore':
    case 'person.unmerge':
      // Both write member records verbatim.
      return touchesOwner(body.members) ? ownerOnly : ALLOW;
    case 'claim.decide': {
      // Revoking clears the claimant's Member.personId.
      const cl = typeof body.id === 'string' ? getOwn(c.state.claims, body.id) : undefined;
      return body.status === 'revoked' && cl && isOwner(cl.userId) ? ownerOnly : ALLOW;
    }
    case 'settings.patch': {
      const p: unknown = body.patch;
      const blank = isObj(p) && Object.prototype.hasOwnProperty.call(p, 'name') && (typeof p.name !== 'string' || p.name.trim() === '');
      return blank || arr(body.unset).includes('name') ? deny('only the owner can blank the tree name') : ALLOW;
    }
    case 'suggestion.decide':
      return body.status === 'approved' ? canApprove(c, body.id, depth) : ALLOW;
    default:
      return ALLOW;
  }
}

function editorRule(c: Ctx, body: OpBody, depth: number): AuthDecision {
  switch (body.type) {
    case 'entity.put':
    case 'entity.patch':
    case 'entity.delete':
    case 'entity.restore':
      if (body.type !== 'entity.put' && blindWrite(c, body)) return deny(BLIND);
      return privacyControlViolation(c, body) ? deny(PRIVACY) : ALLOW;
    case 'siblings.reorder':
      return ALLOW;
    case 'person.merge':
      return guarded(c, body.keepId) || guarded(c, body.mergeId)
        ? deny('merging a person who is claimed (or guarded) by someone else, or a minor, requires an admin')
        : ALLOW;
    case 'person.unmerge': {
      const why = unmergeViolation(c, body);
      return why ? deny(why) : ALLOW;
    }
    case 'claim.request':
      return isObj(body.claim) && body.claim.userId === c.actor ? ALLOW : deny('claims can only be requested for yourself');
    case 'suggestion.create':
      return isObj(body.suggestion) && body.suggestion.authorUserId === c.actor ? ALLOW : deny('suggestions must be authored by yourself');
    case 'suggestion.decide':
      return body.status === 'approved' ? canApprove(c, body.id, depth) : ALLOW;
    default:
      return deny(`${body.type} requires an admin`);
  }
}

function memberRule(c: Ctx, body: OpBody): AuthDecision {
  const fallback = c.role === 'contributor' ? SUGGEST : deny('viewers can only edit their own profile');
  switch (body.type) {
    case 'claim.request':
      return isObj(body.claim) && body.claim.userId === c.actor ? ALLOW : fallback;
    case 'suggestion.create':
      if (c.role !== 'contributor') return deny('viewers cannot make suggestions');
      return isObj(body.suggestion) && body.suggestion.authorUserId === c.actor ? ALLOW : deny('suggestions must be authored by yourself');
    case 'suggestion.decide': {
      const s = typeof body.id === 'string' ? getOwn(c.state.suggestions, body.id) : undefined;
      if (body.status === 'withdrawn' && s?.authorUserId === c.actor) return ALLOW;
      return deny('only reviewers can decide suggestions');
    }
    case 'person.unmerge':
      return deny('person.unmerge requires an editor');
    case 'governance.restore':
      return deny('governance.restore requires an admin');
    case 'entity.put':
    case 'entity.patch':
    case 'entity.delete':
    case 'entity.restore':
      return isSelfEdit(c, body) ? ALLOW : fallback;
    default:
      return fallback;
  }
}

type EntityBody = Extract<OpBody, { type: 'entity.put' | 'entity.patch' | 'entity.delete' | 'entity.restore' }>;

function currentRecord(c: Ctx, kind: EntityKind, id: unknown): Record<string, unknown> | undefined {
  if (typeof id !== 'string') return undefined;
  const r: unknown = getOwn(c.state[ENTITY_COLLECTION[kind]] as Record<string, unknown>, id);
  return isObj(r) ? r : undefined;
}

/** Whether `r` (a record of `kind`) belongs to the actor's self set. */
function belongsToSelf(c: Ctx, kind: EntityKind, r: Record<string, unknown>, creating: boolean): boolean {
  const mine = (pid: unknown): boolean => typeof pid === 'string' && c.self.has(pid);
  switch (kind) {
    case 'name':
    case 'attribute':
      return mine(r.personId);
    case 'event':
      return mine(r.personId) && r.unionId === undefined;
    case 'note':
      return mine(r.personId) && r.authorUserId === c.actor;
    case 'media': {
      const ids = Array.isArray(r.personIds) ? r.personIds : [];
      return ids.length > 0 && ids.every(mine) && (!creating || r.uploadedBy === c.actor);
    }
    case 'termOverride':
      return isObj(r.scope) && r.scope.userId === c.actor;
    default:
      return false;
  }
}

function isSelfEdit(c: Ctx, body: EntityBody): boolean {
  if (!isEntityKind(body.entity)) return false;
  const kind = body.entity;
  if (body.type === 'entity.put') return isObj(body.value) && kind !== 'person' && belongsToSelf(c, kind, body.value, true);
  const cur = currentRecord(c, kind, body.id);
  if (!cur) return false;
  if (body.type === 'entity.patch') {
    if (!isObj(body.patch)) return false;
    const keys = [...Object.keys(body.patch), ...strings(body.unset)];
    if (kind === 'person') return c.self.has(body.id) && keys.every((k) => SELF_PERSON_FIELDS.includes(k));
    const next = { ...cur, ...body.patch };
    return belongsToSelf(c, kind, cur, false) && belongsToSelf(c, kind, next, false);
  }
  return kind !== 'person' && belongsToSelf(c, kind, cur, false);
}

/**
 * A person with a claimed 'self' that does not include the actor, or one nobody is 'self' for
 * because they (or a guardian) are formerly claimed: their 'self' then admits nobody.
 */
function protectedFrom(c: Ctx, pid: unknown): boolean {
  if (typeof pid !== 'string') return false;
  const claimants = selfClaimants(c.state, pid);
  if (claimants.size > 0) return !claimants.has(c.actor);
  return c.facts.visibility.selfReleased(pid);
}

/** A minor the actor is not 'self' for (as claimant or guardian's claimant). */
function minorFrom(c: Ctx, pid: unknown): boolean {
  return typeof pid === 'string' && c.facts.visibility.isMinor(pid) && !selfClaimants(c.state, pid).has(c.actor);
}

/** Whose visibility-deciding fields an editor may not change. */
function guarded(c: Ctx, pid: unknown): boolean {
  return protectedFrom(c, pid) || minorFrom(c, pid);
}

/** A patch, delete or restore of a record the editor's projection does not hold (missing ones included, unless the body creates them). */
function blindWrite(c: Ctx, body: Exclude<EntityBody, { type: 'entity.put' }>): boolean {
  const id: unknown = body.id;
  if (!isEntityKind(body.entity) || typeof id !== 'string') return false; // applyOp rejects it
  if (c.created.has(`${body.entity}\u0000${id}`) && !currentRecord(c, body.entity, id)) return false;
  if (c.facts.visibility.holds(body.entity, id)) return false;
  return !(c.storedInverse && undoesPersonDeletion(c, body));
}

/**
 * Whether a leaf of a stored inverse only takes back part of a person's deletion: deleting a
 * person the editor sees also deletes (or unlinks) that person's records, hidden ones included,
 * so the inverse of their own deletion must stay applicable. Accepted for a record hidden from the
 * editor: restoring it while it is still deleted in the same instant as a person (or union) it
 * belongs to, which is deleted and visible to the editor as a tombstone; and putting deleted
 * people the editor sees back on a media item, changing nothing else. Only for stored inverses:
 * a client can choose an op's time (its HLC, or `at`), so the instant alone does not prove which
 * deletion removed a record, while a stored inverse lists exactly what its op removed.
 */
function undoesPersonDeletion(c: Ctx, body: Exclude<EntityBody, { type: 'entity.put' }>): boolean {
  const kind = body.entity;
  const cur = currentRecord(c, kind, body.id);
  if (!cur) return false;
  const deletedTombstone = (k: 'person' | 'union', pid: unknown): Record<string, unknown> | undefined => {
    const r = currentRecord(c, k, pid);
    return r && r.deletedAt !== undefined && c.facts.visibility.holds(k, String(pid)) ? r : undefined;
  };
  if (body.type === 'entity.restore') {
    if (cur.deletedAt === undefined) return false;
    const owners: Array<['person' | 'union', unknown]> = [];
    for (const f of ['personId', 'childId', 'parentId', 'fromId', 'toId']) if (cur[f] !== undefined) owners.push(['person', cur[f]]);
    for (const p of strings(cur.personIds)) owners.push(['person', p]);
    if (kind === 'union') for (const p of arr(cur.partners)) owners.push(['person', p]);
    if (cur.unionId !== undefined) owners.push(['union', cur.unionId]);
    return owners.some(([k, pid]) => deletedTombstone(k, pid)?.deletedAt === cur.deletedAt);
  }
  if (body.type !== 'entity.patch' || kind !== 'media' || cur.deletedAt !== undefined || !isObj(body.patch)) return false;
  if (Object.keys(body.patch).join() !== 'personIds' || strings(body.unset).length > 0) return false;
  const before = strings(cur.personIds);
  const after = arr(body.patch.personIds);
  const added = after.filter((p) => !before.includes(p as string));
  return (
    after.length === new Set(after).size &&
    before.every((p) => after.includes(p)) &&
    added.length > 0 &&
    added.every((p) => deletedTombstone('person', p) !== undefined)
  );
}

/**
 * Whether restoring a deleted minor (one the actor is not 'self' for) would end their minority:
 * a deleted person's deleted birth events count (core isMinorGiven), a restored person's do not,
 * so restoring the person without the birth that makes them a minor puts their data under adult
 * defaults. Allowed when the same body restores such a birth, and for stored inverses (the undo of
 * a person's deletion restores its births too).
 */
function restoreEndsMinority(c: Ctx, pid: unknown): boolean {
  if (c.storedInverse || typeof pid !== 'string' || !minorFrom(c, pid)) return false;
  const p = getOwn(c.state.persons, pid);
  if (!p || p.deletedAt === undefined) return false;
  const births = c.facts.birthsOf(pid);
  const minorBy = (es: LifeEvent[]): boolean => isMinorGiven(c.state, pid, c.facts.today, es);
  const kept = births.filter((e) => isActive(e) || c.restored.has(`event\u0000${e.id}`));
  // isMinorGiven counts every given birth for a deleted person: give it only those that will be active.
  return !minorBy(kept);
}

/** `selfClaimants` for a person record that is not (yet) in the state, e.g. one carried by an unmerge. */
function recordClaimants(c: Ctx, rec: Record<string, unknown>): Set<UserId> {
  const claimants = new Set<UserId>();
  if (typeof rec.claimedBy === 'string') claimants.add(rec.claimedBy);
  for (const g of strings(rec.managedBy)) {
    const gp = getOwn(c.state.persons, g);
    if (gp?.claimedBy !== undefined) claimants.add(gp.claimedBy);
  }
  return claimants;
}

const MOVED_CLAIM = 'undoing a merge that moved a claim requires an admin';

/** Why an editor may not apply this person.unmerge, or null when it only re-points records between the two people. */
function unmergeViolation(c: Ctx, body: Extract<OpBody, { type: 'person.unmerge' }>): string | null {
  const { keepId, mergeId } = body;
  if (typeof keepId !== 'string' || typeof mergeId !== 'string') return null; // applyOp rejects it
  const same = (a: unknown, b: unknown): boolean => deepEqual(mapId(a, mergeId, keepId), mapId(b, mergeId, keepId));
  // Re-pointing references between keepId and mergeId (privacy `only` lists, guardians, media
  // people) grants nothing only while neither has a claimant or claimed guardian, before and after.
  const restoredPersons = isObj(body.restore) ? arr(body.restore.person).filter(isObj) : [];
  const claimed = (pid: Id): boolean =>
    selfClaimants(c.state, pid).size > 0 ||
    c.facts.visibility.selfReleased(pid) ||
    restoredPersons.some((r) => r.id === pid && recordClaimants(c, r).size > 0) ||
    arr(body.claims).some((cl) => isObj(cl) && cl.personId === pid && cl.status === 'revoked');
  if (claimed(keepId) || claimed(mergeId)) return 'undoing a merge of a claimed or guarded person requires an admin';
  if (minorFrom(c, keepId) || minorFrom(c, mergeId)) return 'undoing a merge of a minor requires an admin';
  if (body.members !== undefined && (!Array.isArray(body.members) || body.members.length > 0)) return MOVED_CLAIM;
  for (const cl of arr(body.claims)) {
    if (!isObj(cl)) return 'malformed claim';
    const cur = getOwn(c.state.claims, typeof cl.id === 'string' ? cl.id : '');
    if (!cur) continue; // applyOp reports it
    if (cl.status === 'approved' || cur.status === 'approved') return MOVED_CLAIM;
    // A merge only re-points claims, and rejects a pending one that became redundant.
    const flipped = cl.status !== cur.status;
    if (flipped && !((cl.status === 'pending' && cur.status === 'rejected') || (cl.status === 'rejected' && cur.status === 'pending'))) {
      return 'person.unmerge may only re-point claims between the merged people';
    }
    const free = flipped ? ['status', 'decidedBy', 'decidedAt'] : [];
    const strip = (x: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(x).filter(([k]) => !free.includes(k)));
    if (!same(strip(cl), strip(cur as unknown as Record<string, unknown>))) return 'person.unmerge may only re-point claims between the merged people';
  }
  if (body.founderIds !== undefined && !same(body.founderIds, c.state.settings.founderIds)) {
    return 'person.unmerge may only re-point founders between the merged people';
  }
  const restore: unknown = body.restore;
  if (!isObj(restore)) return null; // applyOp rejects it
  for (const [k, recs] of Object.entries(restore)) {
    if (!isEntityKind(k)) continue; // applyOp rejects it
    for (const r of arr(recs)) {
      if (!isObj(r)) continue;
      const cur = currentRecord(c, k, r.id);
      if (!cur) continue;
      const why = restoredRecordViolation(c, k, r, cur, same);
      if (why) return why;
    }
  }
  return null;
}

/**
 * A record an unmerge would write, judged like an editor's delete (when it carries a tombstone)
 * and patch of the fields that differ from the current record (differences a merge's id
 * re-pointing explains are ignored).
 */
function restoredRecordViolation(
  c: Ctx,
  kind: EntityKind,
  next: Record<string, unknown>,
  cur: Record<string, unknown>,
  same: (a: unknown, b: unknown) => boolean,
): string | null {
  if (kind === 'person' && next.claimedBy !== cur.claimedBy) return MOVED_CLAIM;
  const patch: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const k of new Set([...Object.keys(cur), ...Object.keys(next)])) {
    if (k === 'id' || same(next[k], cur[k])) continue;
    if (next[k] === undefined) unset.push(k);
    else patch[k] = next[k];
  }
  // Rewriting (or deleting, or restoring) a record beyond re-pointing it is a write like any other.
  if (Object.keys(patch).length === 0 && unset.length === 0) return null;
  if (!c.facts.visibility.holds(kind, String(cur.id))) return BLIND;
  const fields = AUTHORSHIP_FIELDS[kind] ?? [];
  if (fields.some((f) => Object.prototype.hasOwnProperty.call(patch, f) || unset.includes(f))) return 'person.unmerge may not change authorship';
  // A carried tombstone deletes the record: judge it like entity.delete.
  if (next.deletedAt !== undefined && cur.deletedAt === undefined) {
    if (privacyControlViolation(c, { type: 'entity.delete', entity: kind, id: String(cur.id) })) return PRIVACY;
  }
  const asPatch = { type: 'entity.patch', entity: kind, id: cur.id, patch, unset } as unknown as EntityBody;
  return privacyControlViolation(c, asPatch) ? PRIVACY : null;
}

/**
 * Whether an editor's entity op changes what protects someone they are not 'self' for (see the
 * module doc): `guarded` people (claimed, guarded or formerly claimed by others, and minors) for
 * person fields, birth events, re-assignments and media audiences; minors also for any change of
 * a media item's people and any note's audience or person.
 */
function privacyControlViolation(c: Ctx, body: EntityBody): boolean {
  if (!isEntityKind(body.entity)) return false;
  const kind = body.entity;
  if (body.type === 'entity.put') {
    const v: unknown = body.value;
    if (!isObj(v)) return false;
    return kind === 'media' && v.audience !== undefined && strings(v.personIds).some((p) => guarded(c, p));
  }
  if (body.type === 'entity.restore') return kind === 'person' && restoreEndsMinority(c, body.id);
  if (body.type === 'entity.delete') {
    const cur = currentRecord(c, kind, body.id);
    // A birth event decides minor status; without it a minor falls under adult defaults.
    if (kind === 'event') return cur?.type === 'birth' && guarded(c, cur.personId);
    // Deleting a guardian drops it from its wards' managedBy, which can end their minor status.
    if (kind === 'person' && typeof body.id === 'string') return c.facts.wardsOf(body.id).some((w) => guarded(c, w));
    return false;
  }
  if (body.type !== 'entity.patch' || !isObj(body.patch)) return false;
  const touched = new Set([...Object.keys(body.patch), ...strings(body.unset)]);
  const cur = currentRecord(c, kind, body.id);
  if (!cur) return false;
  if (kind === 'event' && (cur.type === 'birth' || body.patch.type === 'birth') && (touched.has('date') || touched.has('type')) && guarded(c, cur.personId)) {
    return true;
  }
  if (kind === 'person') return PROTECTING_PERSON_FIELDS.some((f) => touched.has(f)) && guarded(c, body.id);
  // Re-assigning a record to another person (or another field group) changes which audience governs it.
  const reassigning = REASSIGN_FIELDS[kind]?.some((f) => touched.has(f)) ?? false;
  if (reassigning && guarded(c, cur.personId)) return true;
  // Re-pointing a record onto a minor puts it under the minor's audiences.
  if ((reassigning || kind === 'note') && touched.has('personId') && minorFrom(c, (body.patch as Record<string, unknown>).personId)) return true;
  if (kind === 'media') {
    const before = strings(cur.personIds);
    const after = touched.has('personIds') ? strings(body.patch.personIds) : before;
    // The uploader always sees their media.
    if (touched.has('audience') || touched.has('uploadedBy')) return [...before, ...after].some((p) => guarded(c, p));
    if (!touched.has('personIds')) return false;
    // A minor's media keeps its people: adding someone shows it to their 'self' when it has an
    // audience, and dropping someone widens it when it has none.
    if ([...before, ...after].some((p) => minorFrom(c, p))) return true;
    // Without an audience every linked person's 'media' audience must allow, so dropping a
    // protected person widens it; with one, adding a protected person exposes them to it.
    if (cur.audience === undefined) return before.some((p) => !after.includes(p) && protectedFrom(c, p));
    return after.some((p) => !before.includes(p) && protectedFrom(c, p));
  }
  // Authors always see their notes; a note without an audience follows its person's 'notes' audience.
  if (kind === 'note') {
    if (!['audience', 'authorUserId', 'personId'].some((f) => touched.has(f))) return false;
    return minorFrom(c, cur.personId) || (cur.authorUserId !== c.actor && protectedFrom(c, cur.personId));
  }
  return false;
}

