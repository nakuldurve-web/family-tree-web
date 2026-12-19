/**
 * Who may apply which op.
 *
 * - owner: everything;
 * - admin: everything except creating/changing/removing an owner (including revoking the owner's
 *   claim) and blanking the tree name;
 * - editor: entity and structural ops, own claim requests and suggestions, deciding suggestions
 *   whose ops they could apply themselves; never settings, membership or claim decisions;
 * - contributor/viewer: "self edits" on their own claimed person (and minors they guard),
 *   own claim requests and own suggestions (contributor only); anything else becomes a
 *   suggestion for contributors and is denied for viewers.
 *
 * Hardening beyond the role table: an editor may not change what protects a person whose 'self'
 * is someone else (claimed by another member, or guarded by another member's claimed person):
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
import type { AuthDecision, EntityKind, Id, OpBody, Role, TreeState, UserId } from './model';
import { RECORD_LIMITS } from './model';
import { ENTITY_COLLECTION, getOwn, isActive, isEntityKind, strings, valuesOf } from './internal/collections';
import { deepEqual, mapId } from './internal/equal';
import { isObj } from './internal/guards';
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

interface Ctx {
  state: TreeState;
  actor: UserId;
  role: Role;
  /** Persons the actor may self-edit: their claimed person and minors managed by it. */
  self: ReadonlySet<Id>;
}

/** Permission check for an actor proposing a body. */
export function authorize(state: TreeState, actor: UserId, body: OpBody): AuthDecision {
  const m = activeMember(state, actor);
  if (!m) return deny('not a member of this tree');
  return decide({ state, actor, role: m.role, self: selfSet(state, actor) }, body, 0);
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
    // It writes suggestion records verbatim: a projected copy would replace the full suggestion
    // with its redaction, and an entity.forget inside one would wait to be approved.
    for (const sug of arr(body.suggestions)) {
      if (isObj(sug) && sug.hiddenOps !== undefined) return deny('a suggestion with hidden ops is a projected copy and cannot be restored');
      if (isObj(sug) && arr(sug.ops).some((op) => holdsForget(op, depth + 1))) return deny('entity.forget is sent by servers only');
    }
  }
  switch (c.role) {
    case 'owner':
      return ALLOW;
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

/** A suggestion may only be approved by someone allowed to apply its ops directly. */
function canApprove(c: Ctx, suggestionId: unknown, depth: number): AuthDecision {
  const s = typeof suggestionId === 'string' ? getOwn(c.state.suggestions, suggestionId) : undefined;
  if (!s) return ALLOW; // applyOp reports the missing suggestion
  // The ops sit one level below the decide body, as applyOp counts them.
  const d = combine(arr(s.ops).map((op) => decide(c, op as OpBody, depth + 1)));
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
      return privacyControlViolation(c, body) ? deny("only the person (or their guardian) can change a claimed person's visibility") : ALLOW;
    case 'siblings.reorder':
      return ALLOW;
    case 'person.merge':
      return protectedFrom(c, body.keepId) || protectedFrom(c, body.mergeId)
        ? deny('merging a person who is claimed (or guarded) by someone else requires an admin')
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

/** A person with a claimed 'self' that does not include the actor. */
function protectedFrom(c: Ctx, pid: unknown): boolean {
  if (typeof pid !== 'string') return false;
  const claimants = selfClaimants(c.state, pid);
  return claimants.size > 0 && !claimants.has(c.actor);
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
    selfClaimants(c.state, pid).size > 0 || restoredPersons.some((r) => r.id === pid && recordClaimants(c, r).size > 0);
  if (claimed(keepId) || claimed(mergeId)) return 'undoing a merge of a claimed or guarded person requires an admin';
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
  const denied = "only the person (or their guardian) can change a claimed person's visibility";
  // A carried tombstone deletes the record: judge it like entity.delete.
  if (next.deletedAt !== undefined && cur.deletedAt === undefined) {
    if (privacyControlViolation(c, { type: 'entity.delete', entity: kind, id: String(cur.id) })) return denied;
  }
  const patch: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const k of new Set([...Object.keys(cur), ...Object.keys(next)])) {
    if (k === 'id' || same(next[k], cur[k])) continue;
    if (next[k] === undefined) unset.push(k);
    else patch[k] = next[k];
  }
  const asPatch = { type: 'entity.patch', entity: kind, id: cur.id, patch, unset } as unknown as EntityBody;
  return privacyControlViolation(c, asPatch) ? denied : null;
}

function privacyControlViolation(c: Ctx, body: EntityBody): boolean {
  if (!isEntityKind(body.entity)) return false;
  const kind = body.entity;
  if (body.type === 'entity.put') {
    const v: unknown = body.value;
    if (!isObj(v)) return false;
    return kind === 'media' && v.audience !== undefined && strings(v.personIds).some((p) => protectedFrom(c, p));
  }
  if (body.type === 'entity.delete') {
    // A birth event decides minor status; without it a minor falls under adult defaults.
    const cur = currentRecord(c, kind, body.id);
    return kind === 'event' && cur?.type === 'birth' && protectedFrom(c, cur.personId);
  }
  if (body.type !== 'entity.patch' || !isObj(body.patch)) return false;
  const touched = new Set([...Object.keys(body.patch), ...strings(body.unset)]);
  const cur = currentRecord(c, kind, body.id);
  if (!cur) return false;
  if (kind === 'event' && (cur.type === 'birth' || body.patch.type === 'birth') && (touched.has('date') || touched.has('type')) && protectedFrom(c, cur.personId)) {
    return true;
  }
  if (kind === 'person') return PROTECTING_PERSON_FIELDS.some((f) => touched.has(f)) && protectedFrom(c, body.id);
  // Re-assigning a record to another person (or another field group) changes which audience governs it.
  const reassigning = REASSIGN_FIELDS[kind]?.some((f) => touched.has(f)) ?? false;
  if (reassigning && protectedFrom(c, cur.personId)) return true;
  if (kind === 'media') {
    const before = strings(cur.personIds);
    const after = touched.has('personIds') ? strings(body.patch.personIds) : before;
    // The uploader always sees their media.
    if (touched.has('audience') || touched.has('uploadedBy')) return [...before, ...after].some((p) => protectedFrom(c, p));
    // Without an audience every linked person's 'media' audience must allow, so dropping a
    // protected person widens it; with one, adding a protected person exposes them to it.
    if (cur.audience === undefined) return before.some((p) => !after.includes(p) && protectedFrom(c, p));
    return after.some((p) => !before.includes(p) && protectedFrom(c, p));
  }
  // Authors always see their notes; a note without an audience follows its person's 'notes' audience.
  if (kind === 'note') {
    return ['audience', 'authorUserId', 'personId'].some((f) => touched.has(f)) && cur.authorUserId !== c.actor && protectedFrom(c, cur.personId);
  }
  return false;
}

