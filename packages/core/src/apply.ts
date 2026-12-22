/**
 * Pure op application. `applyOp(state, body, ctx)` never mutates `state`; it
 * returns a new state sharing every untouched collection, plus inverse bodies
 * that restore the previous state when applied in order to the result.
 *
 * Invariants are checked after every leaf op on the records it touched, so a
 * batch fails as soon as one step would leave the tree invalid, and nothing of
 * the batch is kept (the draft is simply discarded).
 */
import type {
  ApplyResult,
  Claim,
  EntityKind,
  Id,
  MediaItem,
  Member,
  Millis,
  OpBody,
  OpErrorCode,
  Person,
  Suggestion,
  TermOverride,
  TreeSettings,
  TreeState,
  UserId,
} from './model';
import { AUTHORSHIP_FIELDS, CLAIM_UNAVAILABLE, OpError, RECORD_LIMITS } from './model';
import {
  COLLECTION_ENTITY,
  ENTITY_COLLECTION,
  cmpStr,
  hasOwn,
  isActive,
  isEntityKind,
  jsonClean,
  omitKeys,
  unique,
  type CollKey,
} from './internal/collections';
import { Draft } from './internal/draft';
import { deepEqual } from './internal/equal';
import {
  CLAIM_SHAPE,
  MEMBER_SHAPE,
  OPTIONAL_SETTINGS_KEYS,
  SETTINGS_SHAPE,
  SUGGESTION_SHAPE,
  bodyShapeError,
  isId,
  isIdArray,
  isMillis,
  isNum,
  isObj,
  isOpType,
  isStr,
  isStrArray,
  isUniqueIdArray,
  shapeError,
} from './internal/guards';
import { ownerChecks, personClaimChecks, settingsChecks, touchedChecks, type Violation } from './internal/checks';

export interface ApplyContext {
  actor: UserId;
  now: Millis;
}

const fail = (code: OpErrorCode, message: string): OpError => new OpError(code, message);
/** Safe rendering of an untrusted value in an error message (String() throws on null-prototype objects). */
const show = (v: unknown): string => (typeof v === 'string' ? v : typeof v);
const invalid = (message: string): OpError => fail('invalid', message);

type BodyOf<T extends OpBody['type']> = Extract<OpBody, { type: T }>;

/** Pure: returns a new state (structural sharing) and the inverse bodies, or throws OpError. */
export function applyOp(state: TreeState, body: OpBody, ctx: ApplyContext): ApplyResult {
  checkCtx(ctx);
  checkProtoKeys(body);
  const d = new Draft(state);
  const inverse = applyBody(d, body, ctx, 0);
  return { state: d.finish(), inverse };
}

/** Applies bodies in order, atomically; the inverse undoes all of them (last first). */
export function applyOps(state: TreeState, bodies: OpBody[], ctx: ApplyContext): ApplyResult {
  checkCtx(ctx);
  if (!Array.isArray(bodies)) throw invalid('applyOps needs an array of op bodies');
  checkProtoKeys(bodies);
  const d = new Draft(state);
  const inverses: OpBody[][] = [];
  for (const b of bodies) inverses.push(applyBody(d, b, ctx, 0));
  return { state: d.finish(), inverse: inverses.reverse().flat() };
}

function checkCtx(ctx: ApplyContext): void {
  if (!isObj(ctx) || !isStr(ctx.actor)) throw invalid('apply context needs actor and now');
  // Even for ops that store no time: replicas apply an op at its HLC time and clocks follow the
  // latest op, so one accepted unstorable time would make every later delete or decision invalid.
  if (!isMillis(ctx.now)) throw invalid(`apply time must be integer epoch milliseconds from 0 to ${RECORD_LIMITS.millis}`);
}

/** Rejects "__proto__" keys anywhere in a body: assigning them would rewrite prototypes. */
function checkProtoKeys(v: unknown, depth = 0): void {
  if (depth > 64 || typeof v !== 'object' || v === null) return;
  if (Array.isArray(v)) {
    for (const x of v) checkProtoKeys(x, depth + 1);
    return;
  }
  if (hasOwn(v, '__proto__')) throw invalid('"__proto__" is not an allowed key');
  for (const x of Object.values(v)) checkProtoKeys(x, depth + 1);
}

function applyBody(d: Draft, raw: unknown, ctx: ApplyContext, depth: number): OpBody[] {
  if (depth > RECORD_LIMITS.opDepth) throw invalid('op nesting too deep');
  if (!isObj(raw) || !isOpType(raw.type)) throw invalid(`unknown op type "${isObj(raw) ? show(raw.type) : typeof raw}"`);
  const body = raw as unknown as OpBody;
  let inv: OpBody[];
  switch (body.type) {
    case 'batch': {
      if (!Array.isArray(body.ops)) throw invalid('batch needs an ops array');
      const parts: OpBody[][] = [];
      for (const part of body.ops) parts.push(applyBody(d, part, ctx, depth + 1));
      return parts.reverse().flat();
    }
    case 'entity.put':
      inv = putEntity(d, body);
      break;
    case 'entity.patch':
      inv = patchEntity(d, body);
      break;
    case 'entity.delete':
      inv = deleteEntity(d, body, ctx);
      break;
    case 'entity.restore':
      inv = restoreEntity(d, body);
      break;
    case 'entity.forget':
      inv = forgetEntity(d, body);
      break;
    case 'siblings.reorder':
      inv = reorderSiblings(d, body);
      break;
    case 'person.merge':
      inv = mergePersons(d, body, ctx);
      break;
    case 'person.unmerge':
      inv = unmergePersons(d, body);
      break;
    case 'settings.patch':
      inv = patchSettings(d, body);
      break;
    case 'member.put':
      inv = putMember(d, body);
      break;
    case 'member.patch':
      inv = patchMember(d, body);
      break;
    case 'member.remove':
      inv = removeMember(d, body, ctx);
      break;
    case 'claim.request':
      inv = requestClaim(d, body);
      break;
    case 'claim.decide':
      inv = decideClaim(d, body, ctx);
      break;
    case 'suggestion.create':
      inv = createSuggestion(d, body, depth);
      break;
    case 'suggestion.decide':
      inv = decideSuggestion(d, body, ctx, depth);
      break;
    case 'governance.restore':
      inv = restoreGovernance(d, body);
      break;
  }
  validateTouched(d);
  return inv;
}

/** Runs invariant checks for everything written since the last pass; throws the first violation. */
function validateTouched(d: Draft): void {
  const violations: Violation[] = [];
  const seen = new Set<string>();
  const persons = new Set<Id>();
  let membersTouched = false;
  for (const { coll, id } of d.touched) {
    const key = `${coll}\u0000${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    violations.push(...touchedChecks(d, coll, id, COLLECTION_ENTITY[coll]));
    // The claim mirrors (Person.claimedBy ↔ Member.personId ↔ approved claims) only need a
    // re-check when this pass changed one of their inputs. Skipping persons whose claimedBy and
    // deletedAt are unchanged also lets a client apply edits to its projected copy, where
    // claimedBy is hidden from most viewers while Member.personId is not.
    if (coll === 'persons' && claimInputsChanged(d.previous('persons', id), d.get('persons', id))) persons.add(id);
    if (coll === 'members') {
      membersTouched = true;
      const pid = d.get('members', id)?.personId;
      if (isStr(pid)) persons.add(pid);
    }
    if (coll === 'claims') {
      const pid = d.get('claims', id)?.personId;
      if (isStr(pid)) persons.add(pid);
    }
  }
  for (const pid of persons) violations.push(...personClaimChecks(d, pid));
  if (membersTouched) violations.push(...ownerChecks(d));
  if (d.settingsTouched) violations.push(...settingsChecks(d));
  d.clearTouched();
  const first = violations[0];
  if (first) throw new OpError(first.op, first.message);
}

function claimInputsChanged(before: unknown, after: unknown): boolean {
  if (!isObj(before) || !isObj(after)) return true;
  return before.claimedBy !== after.claimedBy || before.deletedAt !== after.deletedAt;
}

// ───────────── small builders ─────────────

const restoreBody = (entity: EntityKind, id: Id): OpBody => ({ type: 'entity.restore', entity, id });

function patchBody(entity: EntityKind, id: Id, patch: Record<string, unknown>, unset?: string[]): OpBody {
  const b: Record<string, unknown> = { type: 'entity.patch', entity, id, patch };
  if (unset && unset.length) b.unset = unset;
  return b as unknown as OpBody;
}

function softDelete(d: Draft, coll: CollKey, id: Id, at: Millis): void {
  const r = d.getRaw(coll, id);
  if (r) d.setRaw(coll, id, { ...r, deletedAt: at });
}

function entityArgs(b: { entity: unknown; id?: unknown }): { kind: EntityKind; coll: CollKey } {
  if (!isEntityKind(b.entity)) throw invalid(`unknown entity kind "${show(b.entity)}"`);
  return { kind: b.entity, coll: ENTITY_COLLECTION[b.entity] };
}

function existingActive(d: Draft, coll: CollKey, kind: string, id: unknown): Record<string, unknown> {
  if (!isId(id)) throw invalid(`${kind} id must be a non-empty string`);
  const r = d.getRaw(coll, id);
  if (!r) throw fail('not-found', `${kind} ${id} does not exist`);
  if (r.deletedAt !== undefined) throw fail('deleted', `${kind} ${id} is deleted`);
  return r;
}

/**
 * Shallow merge used by every patch op. `undefined` values and `unset` keys
 * remove fields. Returns the merged record and the patch/unset that undo it.
 */
function mergePatch(
  old: Record<string, unknown>,
  patch: Record<string, unknown>,
  unset: readonly string[],
): { next: Record<string, unknown>; invPatch: Record<string, unknown>; invUnset: string[] } {
  for (const k of unset) {
    if (hasOwn(patch, k) && patch[k] !== undefined) throw invalid(`"${k}" is both patched and unset`);
  }
  const next: Record<string, unknown> = { ...old };
  const invPatch: Record<string, unknown> = {};
  const invUnset = new Set<string>();
  const remember = (k: string): void => {
    if (hasOwn(invPatch, k) || invUnset.has(k)) return;
    if (hasOwn(old, k) && old[k] !== undefined) invPatch[k] = old[k];
    else invUnset.add(k);
  };
  for (const [k, v] of Object.entries(patch)) {
    remember(k);
    if (v === undefined) delete next[k];
    else next[k] = jsonClean(v);
  }
  for (const k of unset) {
    remember(k);
    delete next[k];
  }
  return { next, invPatch, invUnset: [...invUnset] };
}

// ───────────── entity ops ─────────────

function putEntity(d: Draft, b: BodyOf<'entity.put'>): OpBody[] {
  const { kind, coll } = entityArgs(b);
  if (!isObj(b.value)) throw invalid('entity.put needs a value object');
  const value = jsonClean(b.value as Record<string, unknown>);
  if (!isId(value.id)) throw invalid(`${kind} needs an id of 1-${RECORD_LIMITS.id} characters from [A-Za-z0-9_-], got ${typeof value.id === 'string' ? JSON.stringify(value.id.slice(0, 80)) : typeof value.id}`);
  if (hasOwn(value, 'deletedAt')) throw invalid('entity.put cannot create a deleted record');
  if (kind === 'person' && hasOwn(value, 'claimedBy')) throw invalid('claimedBy is only set by approving a claim');
  if (d.getRaw(coll, value.id) !== undefined) throw fail('already-exists', `${kind} ${value.id} already exists`);
  d.setRaw(coll, value.id, value);
  return [{ type: 'entity.delete', entity: kind, id: value.id }];
}

function patchEntity(d: Draft, b: BodyOf<'entity.patch'>): OpBody[] {
  const { kind, coll } = entityArgs(b);
  const patch: unknown = b.patch;
  const unset: unknown = b.unset ?? [];
  if (!isObj(patch)) throw invalid('entity.patch needs a patch object');
  if (!isStrArray(unset)) throw invalid('entity.patch unset must be an array of keys');
  const old = existingActive(d, coll, kind, b.id);
  const authorship = AUTHORSHIP_FIELDS[kind] ?? [];
  const locked = [...(kind === 'person' ? ['id', 'deletedAt', 'claimedBy'] : ['id', 'deletedAt']), ...authorship];
  for (const k of [...Object.keys(patch), ...unset]) {
    if (!locked.includes(k)) continue;
    const why = k === 'deletedAt' ? ' (use delete/restore)' : k === 'claimedBy' ? ' (use claims)' : authorship.includes(k) ? ' (authorship is fixed when the record is created)' : '';
    throw invalid(`"${k}" cannot be patched${why}`);
  }
  // A personal term override belongs to its user (like authorship): its scope never changes, and a
  // family override never becomes someone's personal one.
  if (kind === 'termOverride' && (hasOwn(patch, 'scope') || unset.includes('scope')) && !deepEqual(patch.scope, old.scope) && (isObj(old.scope) || isObj(patch.scope))) {
    throw invalid('the scope of a personal term override cannot be patched (it is fixed when the override is created)');
  }
  if (kind === 'termOverride' && (hasOwn(patch, 'personId') || unset.includes('personId')) && patch.personId !== old.personId) {
    throw invalid('the person of a term override cannot be patched (it is fixed when the override is created)');
  }
  const { next, invPatch, invUnset } = mergePatch(old, patch, unset);
  d.setRaw(coll, b.id, next);
  return [patchBody(kind, b.id, invPatch, invUnset)];
}

function deleteEntity(d: Draft, b: BodyOf<'entity.delete'>, ctx: ApplyContext): OpBody[] {
  const { kind, coll } = entityArgs(b);
  if (b.at !== undefined && !isMillis(b.at)) throw invalid('entity.delete at must be epoch milliseconds');
  const at = b.at ?? ctx.now;
  existingActive(d, coll, kind, b.id);
  switch (kind) {
    case 'person':
      return deletePerson(d, b.id, at);
    case 'union': {
      const parts = deleteUnionCascade(d, b.id, at, new Set());
      return [...parts.unions, ...parts.events, ...parts.links];
    }
    case 'place': {
      softDelete(d, 'places', b.id, at);
      const inv: OpBody[] = [restoreBody('place', b.id)];
      for (const e of d.records('eventPlace', 'events', b.id)) {
        if (!isActive(e)) continue;
        d.set('events', e.id, omitKeys(e, ['placeId']));
        inv.push(patchBody('event', e.id, { placeId: b.id }));
      }
      return inv;
    }
    case 'name': {
      softDelete(d, 'names', b.id, at);
      const inv: OpBody[] = [restoreBody('name', b.id)];
      for (const n of d.records('nameVariant', 'names', b.id)) {
        if (!isActive(n)) continue;
        d.set('names', n.id, omitKeys(n, ['variantOf']));
        inv.push(patchBody('name', n.id, { variantOf: b.id }));
      }
      return inv;
    }
    default:
      softDelete(d, coll, b.id, at);
      return [restoreBody(kind, b.id)];
  }
}

/**
 * Deletes a union, its couple events, and detaches it from children's links
 * (links in `deletingLinks` are being deleted by the caller and keep their unionId).
 */
function deleteUnionCascade(
  d: Draft,
  uid: Id,
  at: Millis,
  deletingLinks: ReadonlySet<Id>,
): { unions: OpBody[]; events: OpBody[]; links: OpBody[] } {
  softDelete(d, 'unions', uid, at);
  const events: OpBody[] = [];
  for (const e of d.records('eventU', 'events', uid)) {
    if (!isActive(e)) continue;
    softDelete(d, 'events', e.id, at);
    events.push(restoreBody('event', e.id));
  }
  const links: OpBody[] = [];
  for (const l of d.records('linkUnion', 'parentLinks', uid)) {
    if (!isActive(l) || deletingLinks.has(l.id)) continue;
    d.set('parentLinks', l.id, omitKeys(l, ['unionId']));
    links.push(patchBody('parentLink', l.id, { unionId: uid }));
  }
  return { unions: [restoreBody('union', uid)], events, links };
}

/** Restore bodies for names, originals before the variants that reference them. */
function orderedNameRestores(names: ReadonlyArray<{ id: Id; variantOf?: Id }>): OpBody[] {
  const pending = new Map(names.map((n) => [n.id, n]));
  const out: OpBody[] = [];
  while (pending.size) {
    const before = pending.size;
    for (const n of [...pending.values()]) {
      if (n.variantOf === undefined || !pending.has(n.variantOf)) {
        out.push(restoreBody('name', n.id));
        pending.delete(n.id);
      }
    }
    if (pending.size === before) {
      for (const n of pending.values()) out.push(restoreBody('name', n.id));
      break;
    }
  }
  return out;
}

/**
 * Soft-deletes a person and everything that cannot exist without them. The
 * inverse restores referenced records before the records that point at them.
 */
function deletePerson(d: Draft, id: Id, at: Millis): OpBody[] {
  const p = d.get('persons', id) as Person;
  if (p.claimedBy !== undefined) throw fail('conflict', `person ${id} is claimed by ${p.claimedBy}; revoke the claim first`);
  softDelete(d, 'persons', id, at);
  const inv: OpBody[] = [restoreBody('person', id)];

  for (const q of d.records('personGuardian', 'persons', id)) {
    if (!isActive(q) || q.id === id) continue;
    const prev = q.managedBy ?? [];
    const rest = prev.filter((g) => g !== id);
    d.set('persons', q.id, rest.length ? { ...q, managedBy: rest } : omitKeys(q, ['managedBy']));
    inv.push(patchBody('person', q.id, { managedBy: prev }));
  }

  const ownLinks = new Set(
    [...d.records('linkChild', 'parentLinks', id), ...d.records('linkParent', 'parentLinks', id)].filter(isActive).map((l) => l.id),
  );
  const unionInv: OpBody[] = [];
  const unionEventInv: OpBody[] = [];
  const linkDetachInv: OpBody[] = [];
  for (const u of d.records('unionPartner', 'unions', id)) {
    if (!isActive(u)) continue;
    const parts = deleteUnionCascade(d, u.id, at, ownLinks);
    unionInv.push(...parts.unions);
    unionEventInv.push(...parts.events);
    linkDetachInv.push(...parts.links);
  }
  inv.push(...unionInv, ...unionEventInv, ...linkDetachInv);

  const names = d.records('nameP', 'names', id).filter(isActive);
  for (const n of names) softDelete(d, 'names', n.id, at);
  inv.push(...orderedNameRestores(names));

  for (const lid of [...ownLinks].sort()) {
    softDelete(d, 'parentLinks', lid, at);
    inv.push(restoreBody('parentLink', lid));
  }
  const simple: Array<[EntityKind, CollKey, Id[]]> = [
    ['tie', 'ties', d.lookup('tieP', id)],
    ['event', 'events', d.lookup('eventP', id)],
    ['attribute', 'attributes', d.lookup('attrP', id)],
    ['note', 'notes', d.lookup('noteP', id)],
  ];
  for (const [kind, coll, ids] of simple) {
    for (const rid of ids) {
      const r = d.getRaw(coll, rid);
      if (!r || r.deletedAt !== undefined) continue;
      softDelete(d, coll, rid, at);
      inv.push(restoreBody(kind, rid));
    }
  }
  for (const m of d.records('mediaP', 'media', id)) {
    if (!isActive(m)) continue;
    const rest = m.personIds.filter((x) => x !== id);
    if (rest.length === 0) {
      softDelete(d, 'media', m.id, at);
      inv.push(restoreBody('media', m.id));
    } else if (m.profileFor?.includes(id)) {
      // The profile choice goes with the person (profileFor stays within personIds).
      const profileFor = m.profileFor.filter((x) => x !== id);
      const next: MediaItem = { ...m, personIds: rest, profileFor };
      if (profileFor.length === 0) delete next.profileFor;
      d.set('media', m.id, next);
      inv.push(patchBody('media', m.id, { personIds: m.personIds, profileFor: m.profileFor }));
    } else {
      d.set('media', m.id, { ...m, personIds: rest });
      inv.push(patchBody('media', m.id, { personIds: m.personIds }));
    }
  }
  return inv;
}

function restoreEntity(d: Draft, b: BodyOf<'entity.restore'>): OpBody[] {
  const { kind, coll } = entityArgs(b);
  if (!isId(b.id)) throw invalid(`${kind} id must be a non-empty string`);
  const r = d.getRaw(coll, b.id);
  if (!r) throw fail('not-found', `${kind} ${b.id} does not exist`);
  if (r.deletedAt === undefined) throw invalid(`${kind} ${b.id} is not deleted`);
  d.setRaw(coll, b.id, omitKeys(r, ['deletedAt']));
  const at = r.deletedAt;
  return [{ type: 'entity.delete', entity: kind, id: b.id, ...(isNum(at) ? { at } : {}) }];
}

/**
 * Records that hold a reference to `id` (deleted ones included), which would dangle if it were
 * removed outright.
 */
function referrers(d: Draft, kind: EntityKind, id: Id): string[] {
  const out: string[] = [];
  const add = (what: string, ids: readonly string[]): void => {
    for (const x of ids) if (!(what === kind && x === id)) out.push(`${what} ${x}`);
  };
  switch (kind) {
    case 'person':
      add('name', d.lookup('nameP', id));
      add('parentLink', unique([...d.lookup('linkChild', id), ...d.lookup('linkParent', id)]));
      add('union', d.lookup('unionPartner', id));
      add('tie', d.lookup('tieP', id));
      add('event', d.lookup('eventP', id));
      add('attribute', d.lookup('attrP', id));
      add('note', d.lookup('noteP', id));
      add('media', d.lookup('mediaP', id));
      add('person', d.lookup('personGuardian', id));
      add('claim', d.lookup('claimP', id));
      add('member', d.lookup('memberP', id));
      if (d.settings.founderIds?.includes(id)) out.push('settings.founderIds');
      break;
    case 'union':
      add('parentLink', d.lookup('linkUnion', id));
      add('event', d.lookup('eventU', id));
      break;
    case 'place':
      add('event', d.lookup('eventPlace', id));
      break;
    case 'name':
      add('name', d.lookup('nameVariant', id));
      break;
    default:
      break;
  }
  return out;
}

/** Projection-only: removes a record outright. Idempotent; refuses while something references it. */
function forgetEntity(d: Draft, b: BodyOf<'entity.forget'>): OpBody[] {
  const { kind, coll } = entityArgs(b);
  if (!isId(b.id)) throw invalid(`${kind} id must be a non-empty string`);
  if (d.getRaw(coll, b.id) === undefined) return [];
  const refs = referrers(d, kind, b.id);
  if (refs.length) throw fail('conflict', `${kind} ${b.id} cannot be forgotten while ${refs.slice(0, 3).join(', ')} still reference it`);
  d.remove(coll, b.id);
  return [];
}

// ───────────── structural ops ─────────────

function reorderSiblings(d: Draft, b: BodyOf<'siblings.reorder'>): OpBody[] {
  if (!isIdArray(b.childIds)) throw invalid('siblings.reorder childIds must be an array of ids');
  if (new Set(b.childIds).size !== b.childIds.length) throw invalid('siblings.reorder childIds contains duplicates');
  existingActive(d, 'persons', 'person', b.parentId);
  const links = d
    .records('linkParent', 'parentLinks', b.parentId)
    .filter((l) => isActive(l) && isActive(d.get('persons', l.childId)));
  const byChild = new Map(links.map((l) => [l.childId, l]));
  for (const cid of b.childIds) {
    existingActive(d, 'persons', 'person', cid);
    if (!byChild.has(cid)) throw invalid(`${cid} is not an active child of ${b.parentId}`);
  }
  const listed = new Set(b.childIds);
  const plan: Array<[(typeof links)[number], number]> = b.childIds.map((c, i) => [byChild.get(c) as (typeof links)[number], i + 1]);
  // Unlisted children with a known rank keep their relative order after the listed ones;
  // unranked ones stay unranked (birth order is a fact we must not invent).
  const rest = links
    .filter((l) => !listed.has(l.childId) && l.siblingRank !== undefined)
    .sort((x, y) => (x.siblingRank as number) - (y.siblingRank as number) || cmpStr(x.childId, y.childId));
  rest.forEach((l, i) => plan.push([l, b.childIds.length + i + 1]));
  const inv: OpBody[] = [];
  for (const [l, rank] of plan) {
    if (l.siblingRank === rank) continue;
    d.set('parentLinks', l.id, { ...l, siblingRank: rank });
    inv.push(l.siblingRank === undefined ? patchBody('parentLink', l.id, {}, ['siblingRank']) : patchBody('parentLink', l.id, { siblingRank: l.siblingRank }));
  }
  return inv;
}

const termOwner = (o: TermOverride): string | undefined => (typeof o.scope === 'object' ? o.scope.userId : undefined);

/** Records the first (pre-op) version of every record it writes. */
class Tracker {
  readonly before = new Map<string, { coll: CollKey; rec: unknown }>();
  constructor(private readonly d: Draft) {}
  set(coll: CollKey, id: Id, rec: unknown): void {
    const key = `${coll}\u0000${id}`;
    if (!this.before.has(key)) this.before.set(key, { coll, rec: this.d.getRaw(coll, id) });
    this.d.setRaw(coll, id, rec);
  }
}

function mergePersons(d: Draft, b: BodyOf<'person.merge'>, ctx: ApplyContext): OpBody[] {
  const { keepId, mergeId } = b;
  if (!isId(keepId) || !isId(mergeId)) throw invalid('person.merge needs keepId and mergeId');
  if (keepId === mergeId) throw invalid('cannot merge a person into themselves');
  const keep = existingActive(d, 'persons', 'person', keepId) as unknown as Person;
  const merge = existingActive(d, 'persons', 'person', mergeId) as unknown as Person;
  if (keep.claimedBy !== undefined && merge.claimedBy !== undefined && keep.claimedBy !== merge.claimedBy) {
    throw fail('conflict', `${keepId} and ${mergeId} are claimed by different users`);
  }
  const t = new Tracker(d);
  const now = ctx.now;
  const swap = (x: Id): Id => (x === mergeId ? keepId : x);
  const swapIds = (xs: readonly Id[]): Id[] => unique(xs.map(swap));
  const swapAudience = <A>(a: A): A => (isObj(a) && Array.isArray(a.only) ? ({ only: swapIds(a.only as Id[]) } as A) : a);
  const swapPrivacy = (p: Person['privacy']): Person['privacy'] =>
    p && Object.fromEntries(Object.entries(p).map(([g, a]) => [g, swapAudience(a)]));
  const refsMerge = (a: unknown): boolean => isObj(a) && Array.isArray(a.only) && a.only.includes(mergeId);

  // The kept person: its own fields win; unknowns are filled from the duplicate.
  const k2: Person = { ...keep };
  if (merge.claimedBy !== undefined && keep.claimedBy === undefined) k2.claimedBy = merge.claimedBy;
  if (keep.placeholder && !merge.placeholder) delete k2.placeholder;
  if (keep.sex === 'unknown') k2.sex = merge.sex;
  if (keep.living === 'unknown') k2.living = merge.living;
  const guardians = swapIds([...(keep.managedBy ?? []), ...(merge.managedBy ?? [])]).filter((g) => g !== keepId);
  if (guardians.length) k2.managedBy = guardians;
  else delete k2.managedBy;
  if (keep.privacy) k2.privacy = swapPrivacy(keep.privacy) as Person['privacy'];
  t.set('persons', keepId, k2);
  t.set('persons', mergeId, omitKeys({ ...merge, deletedAt: now }, ['claimedBy']));

  for (const pid of unique([...d.lookup('personGuardian', mergeId), ...d.lookup('personOnly', mergeId)])) {
    if (pid === keepId || pid === mergeId) continue;
    const q = d.get('persons', pid);
    if (!q || !isActive(q)) continue;
    const q2: Person = { ...q };
    if (q.managedBy?.includes(mergeId)) q2.managedBy = swapIds(q.managedBy).filter((g) => g !== pid);
    if (q.privacy && Object.values(q.privacy).some(refsMerge)) q2.privacy = swapPrivacy(q.privacy) as Person['privacy'];
    t.set('persons', pid, q2);
  }

  // Unions: a union between the duplicate and someone the kept person already
  // has a union with is folded into the kept union.
  const unionRemap = new Map<Id, Id>();
  const keepUnionWith = new Map<Id, Id>();
  for (const u of d.records('unionPartner', 'unions', keepId)) {
    if (!isActive(u)) continue;
    const other = u.partners[0] === keepId ? u.partners[1] : u.partners[0];
    if (!keepUnionWith.has(other)) keepUnionWith.set(other, u.id);
  }
  for (const u of d.records('unionPartner', 'unions', mergeId)) {
    if (!isActive(u)) continue;
    const other = u.partners[0] === mergeId ? u.partners[1] : u.partners[0];
    if (other === keepId) throw fail('self-link', `${keepId} and ${mergeId} are partners in union ${u.id}`);
    const target = keepUnionWith.get(other);
    if (target !== undefined) {
      unionRemap.set(u.id, target);
      t.set('unions', u.id, { ...u, deletedAt: now });
    } else {
      const u2 = { ...u, partners: [swap(u.partners[0]), swap(u.partners[1])] as [Id, Id] };
      if (u.order) {
        const order: Record<Id, number> = {};
        for (const [k, v] of Object.entries(u.order)) if (!hasOwn(order, swap(k))) order[swap(k)] = v;
        u2.order = order;
      }
      t.set('unions', u.id, u2);
    }
  }

  const linkIds = unique([
    ...d.lookup('linkChild', mergeId),
    ...d.lookup('linkParent', mergeId),
    ...[...unionRemap.keys()].flatMap((u) => d.lookup('linkUnion', u)),
  ]).sort();
  for (const lid of linkIds) {
    const l = d.get('parentLinks', lid);
    if (!l || !isActive(l)) continue;
    const childId = swap(l.childId);
    const parentId = swap(l.parentId);
    if (childId === parentId) throw fail('self-link', `${keepId} and ${mergeId} are parent and child`);
    const moved = childId !== l.childId || parentId !== l.parentId;
    const dup = moved && d.records('linkChild', 'parentLinks', childId).some((o) => o.id !== lid && isActive(o) && o.parentId === parentId);
    if (dup) {
      t.set('parentLinks', lid, { ...l, deletedAt: now });
      continue;
    }
    const l2 = { ...l, childId, parentId };
    if (l.unionId !== undefined) l2.unionId = unionRemap.get(l.unionId) ?? l.unionId;
    t.set('parentLinks', lid, l2);
  }

  const eventIds = unique([...d.lookup('eventP', mergeId), ...[...unionRemap.keys()].flatMap((u) => d.lookup('eventU', u))]).sort();
  for (const eid of eventIds) {
    const e = d.get('events', eid);
    if (!e || !isActive(e)) continue;
    const e2 = { ...e };
    if (e.personId === mergeId) e2.personId = keepId;
    if (e.unionId !== undefined) e2.unionId = unionRemap.get(e.unionId) ?? e.unionId;
    t.set('events', eid, e2);
  }

  const keepPrimaryScripts = new Set(d.records('nameP', 'names', keepId).filter((n) => isActive(n) && n.primary).map((n) => n.script));
  for (const n of d.records('nameP', 'names', mergeId)) {
    if (!isActive(n)) continue;
    t.set('names', n.id, { ...n, personId: keepId, primary: n.primary && !keepPrimaryScripts.has(n.script) });
  }

  for (const tie of d.records('tieP', 'ties', mergeId)) {
    if (!isActive(tie)) continue;
    const fromId = swap(tie.fromId);
    const toId = swap(tie.toId);
    if (fromId === toId) throw fail('self-link', `${keepId} and ${mergeId} are joined by tie ${tie.id}`);
    const dup = d.records('tieP', 'ties', fromId).some((o) => o.id !== tie.id && isActive(o) && o.kind === tie.kind && o.fromId === fromId && o.toId === toId);
    t.set('ties', tie.id, dup ? { ...tie, deletedAt: now } : { ...tie, fromId, toId });
  }

  const keepKeys = new Set(d.records('attrP', 'attributes', keepId).filter(isActive).map((a) => a.key));
  for (const a of d.records('attrP', 'attributes', mergeId)) {
    if (!isActive(a)) continue;
    // The kept person's own value wins on a key clash; the duplicate's value is soft-deleted.
    t.set('attributes', a.id, keepKeys.has(a.key) ? { ...a, deletedAt: now } : { ...a, personId: keepId });
  }

  for (const nid of unique([...d.lookup('noteP', mergeId), ...d.lookup('noteOnly', mergeId)]).sort()) {
    const n = d.get('notes', nid);
    if (!n || !isActive(n)) continue;
    const n2 = { ...n };
    if (n.personId === mergeId) n2.personId = keepId;
    if (n.audience !== undefined) n2.audience = swapAudience(n.audience);
    t.set('notes', nid, n2);
  }

  // What each user calls the duplicate moves to the kept person, unless they have a word for them already.
  const named = new Set(d.records('termP', 'termOverrides', keepId).filter(isActive).map((o) => termOwner(o)));
  for (const o of d.records('termP', 'termOverrides', mergeId).sort((a, b) => cmpStr(a.id, b.id))) {
    if (!isActive(o)) continue;
    const owner = termOwner(o);
    t.set('termOverrides', o.id, named.has(owner) ? { ...o, deletedAt: now } : { ...o, personId: keepId });
    named.add(owner);
  }

  for (const mid of unique([...d.lookup('mediaP', mergeId), ...d.lookup('mediaOnly', mergeId)]).sort()) {
    const m = d.get('media', mid);
    if (!m || !isActive(m)) continue;
    const m2 = { ...m, personIds: swapIds(m.personIds) };
    if (m.audience !== undefined) m2.audience = swapAudience(m.audience);
    if (m.profileFor !== undefined) m2.profileFor = swapIds(m.profileFor);
    t.set('media', mid, m2);
  }

  // A pending claim that would duplicate the user's pending claim on (or claim of) the kept person is
  // rejected rather than moved; unmerge restores it verbatim.
  const keepPending = new Set(d.records('claimP', 'claims', keepId).filter((c) => c.status === 'pending').map((c) => c.userId));
  for (const c of d.records('claimP', 'claims', mergeId).sort((a, b) => cmpStr(a.id, b.id))) {
    const redundant = c.status === 'pending' && (keepPending.has(c.userId) || k2.claimedBy === c.userId);
    if (redundant) t.set('claims', c.id, { ...c, personId: keepId, status: 'rejected', decidedBy: ctx.actor, decidedAt: now });
    else {
      if (c.status === 'pending') keepPending.add(c.userId);
      t.set('claims', c.id, { ...c, personId: keepId });
    }
  }
  for (const m of d.records('memberP', 'members', mergeId)) t.set('members', m.userId, { ...m, personId: keepId });

  let founderPrev: Id[] | undefined;
  const founders = d.settings.founderIds;
  if (founders?.includes(mergeId)) {
    founderPrev = founders;
    d.setSettings({ ...d.settings, founderIds: swapIds(founders) });
  }

  const restore: Partial<Record<EntityKind, unknown[]>> = {};
  const claims: Claim[] = [];
  const members: Member[] = [];
  for (const { coll, rec } of t.before.values()) {
    const kind = COLLECTION_ENTITY[coll];
    if (kind) (restore[kind] ??= []).push(rec);
    else if (coll === 'claims') claims.push(rec as Claim);
    else if (coll === 'members') members.push(rec as Member);
  }
  const inv: Record<string, unknown> = { type: 'person.unmerge', keepId, mergeId, restore };
  if (claims.length) inv.claims = claims;
  if (members.length) inv.members = members;
  if (founderPrev) inv.founderIds = founderPrev;
  return [inv as unknown as OpBody];
}

/** Writes the carried records verbatim; its inverse carries the versions it replaced. */
function unmergePersons(d: Draft, b: BodyOf<'person.unmerge'>): OpBody[] {
  if (!isId(b.keepId) || !isId(b.mergeId)) throw invalid('person.unmerge needs keepId and mergeId');
  const restore: unknown = b.restore;
  if (!isObj(restore)) throw invalid('person.unmerge needs a restore object');
  const replaced = (coll: CollKey, recs: unknown, keyField: 'id' | 'userId', what: string): unknown[] => {
    if (recs === undefined) return [];
    if (!Array.isArray(recs)) throw invalid(`person.unmerge: ${what} must be an array`);
    const out: unknown[] = [];
    const seen = new Set<string>();
    for (const r of recs) {
      if (!isObj(r) || !isId(r[keyField])) throw invalid(`person.unmerge: malformed ${what} record`);
      const key = r[keyField] as string;
      if (seen.has(key)) throw invalid(`person.unmerge: ${what} ${key} appears twice`);
      seen.add(key);
      const cur = d.getRaw(coll, key);
      if (!cur) throw fail('not-found', `person.unmerge: ${what} ${key} does not exist`);
      out.push(cur);
      d.setRaw(coll, key, jsonClean(r));
    }
    return out;
  };
  const invRestore: Partial<Record<EntityKind, unknown[]>> = {};
  for (const [k, recs] of Object.entries(restore)) {
    if (!isEntityKind(k)) throw invalid(`person.unmerge: unknown entity kind "${k}"`);
    const cur = replaced(ENTITY_COLLECTION[k], recs, 'id', k);
    if (cur.length) invRestore[k] = cur;
  }
  const claims = replaced('claims', b.claims, 'id', 'claim');
  const members = replaced('members', b.members, 'userId', 'member');
  const inv: Record<string, unknown> = { type: 'person.unmerge', keepId: b.keepId, mergeId: b.mergeId, restore: invRestore };
  if (claims.length) inv.claims = claims;
  if (members.length) inv.members = members;
  if (b.founderIds !== undefined) {
    if (!isUniqueIdArray(b.founderIds)) throw invalid('person.unmerge founderIds must be unique ids');
    inv.founderIds = d.settings.founderIds ?? [];
    d.setSettings({ ...d.settings, founderIds: b.founderIds });
  }
  return [inv as unknown as OpBody];
}

// ───────────── governance ops ─────────────

function patchSettings(d: Draft, b: BodyOf<'settings.patch'>): OpBody[] {
  const patch: unknown = b.patch;
  const unset: unknown = b.unset ?? [];
  if (!isObj(patch)) throw invalid('settings.patch needs a patch object');
  if (!isStrArray(unset)) throw invalid('settings.patch unset must be an array of keys');
  for (const k of [...Object.keys(patch), ...unset]) if (!hasOwn(SETTINGS_SHAPE, k)) throw invalid(`unknown setting "${k}"`);
  for (const [k, v] of [...Object.entries(patch), ...unset.map((k) => [k, undefined] as const)]) {
    if (v === undefined && !(OPTIONAL_SETTINGS_KEYS as readonly string[]).includes(k)) throw invalid(`setting "${k}" is required`);
  }
  const { next, invPatch, invUnset } = mergePatch(d.settings as unknown as Record<string, unknown>, patch, unset);
  d.setSettings(next as unknown as TreeSettings);
  const inv: Record<string, unknown> = { type: 'settings.patch', patch: invPatch };
  if (invUnset.length) inv.unset = invUnset;
  return [inv as unknown as OpBody];
}

const restoreMembers = (members: Member[]): OpBody => ({ type: 'governance.restore', members });

function putMember(d: Draft, b: BodyOf<'member.put'>): OpBody[] {
  if (!isObj(b.member)) throw invalid('member.put needs a member object');
  const m = jsonClean(b.member as unknown as Record<string, unknown>);
  const msg = shapeError(m, MEMBER_SHAPE, 'member');
  if (msg) throw invalid(msg);
  if (m.role === 'owner') throw invalid('a new member cannot be the owner; transfer ownership with member.patch');
  if (m.removedAt !== undefined) throw invalid('member.put cannot add a removed member');
  const userId = m.userId as UserId;
  const prev = d.get('members', userId);
  if (prev && prev.removedAt === undefined) throw fail('already-exists', `member ${userId} already exists`);
  d.setRaw('members', userId, m);
  return prev ? [restoreMembers([prev])] : [{ type: 'member.remove', userId }];
}

function patchMember(d: Draft, b: BodyOf<'member.patch'>): OpBody[] {
  const patch: unknown = b.patch;
  const unset: unknown = b.unset ?? [];
  if (!isObj(patch)) throw invalid('member.patch needs a patch object');
  if (!isStrArray(unset)) throw invalid('member.patch unset must be an array of keys');
  for (const k of Object.keys(patch)) if (k === 'userId' || !hasOwn(MEMBER_SHAPE, k)) throw invalid(`member field "${k}" cannot be patched`);
  for (const k of unset) if (!['personId', 'displayName', 'removedAt'].includes(k)) throw invalid(`member field "${k}" cannot be unset`);
  if (!isId(b.userId)) throw invalid('member.patch needs a userId');
  const prev = d.get('members', b.userId);
  if (!prev) throw fail('not-found', `member ${b.userId} does not exist`);
  const { next } = mergePatch(prev as unknown as Record<string, unknown>, patch, unset);
  d.setRaw('members', b.userId, next);
  return [restoreMembers([prev])];
}

/**
 * Removes a member and releases their approved claims (revoked by the actor, now), clearing
 * Person.claimedBy and Member.personId so the node can be claimed again. The node is then
 * formerly claimed (its 'self' audience no longer falls back to admins, see model.ts Audience).
 */
function removeMember(d: Draft, b: BodyOf<'member.remove'>, ctx: ApplyContext): OpBody[] {
  if (!isId(b.userId)) throw invalid('member.remove needs a userId');
  const prev = d.get('members', b.userId);
  if (!prev) throw fail('not-found', `member ${b.userId} does not exist`);
  if (prev.removedAt !== undefined) throw fail('deleted', `member ${b.userId} was already removed`);
  if (prev.role === 'owner') throw fail('forbidden', 'the owner cannot be removed');
  const claims: Claim[] = [];
  const persons: Person[] = [];
  let next: Member = { ...prev, removedAt: ctx.now };
  for (const c of d.records('claimU', 'claims', b.userId).sort((x, y) => cmpStr(x.id, y.id))) {
    if (c.status !== 'approved') continue;
    claims.push(c);
    d.set('claims', c.id, { ...c, status: 'revoked', decidedBy: ctx.actor, decidedAt: ctx.now });
    const p = d.get('persons', c.personId);
    if (p && p.claimedBy === b.userId) {
      persons.push(p);
      d.set('persons', p.id, omitKeys(p, ['claimedBy']));
    }
    if (next.personId === c.personId) next = omitKeys(next, ['personId']);
  }
  d.set('members', b.userId, next);
  const inv: { type: 'governance.restore'; members: Member[]; claims?: Claim[]; persons?: Person[] } = { type: 'governance.restore', members: [prev] };
  if (claims.length) inv.claims = claims;
  if (persons.length) inv.persons = persons;
  return [inv];
}

function userHasApprovedClaim(d: Draft, userId: UserId, exceptClaim?: Id): boolean {
  return (
    d.records('claimU', 'claims', userId).some((c) => c.status === 'approved' && c.id !== exceptClaim) ||
    d.lookup('personClaim', userId).length > 0
  );
}

function requestClaim(d: Draft, b: BodyOf<'claim.request'>): OpBody[] {
  if (!isObj(b.claim)) throw invalid('claim.request needs a claim object');
  const c = jsonClean(b.claim as unknown as Record<string, unknown>);
  const msg = shapeError(c, CLAIM_SHAPE, 'claim');
  if (msg) throw invalid(msg);
  const claim = c as unknown as Claim;
  if (claim.status !== 'pending' || claim.decidedBy !== undefined || claim.decidedAt !== undefined) {
    throw invalid('a new claim must be pending and undecided');
  }
  if (d.get('claims', claim.id)) throw fail('already-exists', `claim ${claim.id} already exists`);
  // Refusals about the requester come first, so they never depend on the person's state.
  if (userHasApprovedClaim(d, claim.userId)) throw fail('conflict', `user ${claim.userId} has already claimed a person in this tree`);
  // The requester may not be able to see whether the person exists, is deleted or is claimed:
  // one message for all three (CLAIM_UNAVAILABLE). Placeholders are visible to every member.
  const raw = d.getRaw('persons', claim.personId);
  if (!raw) throw fail('not-found', CLAIM_UNAVAILABLE);
  if (raw.deletedAt !== undefined) throw fail('deleted', CLAIM_UNAVAILABLE);
  const p = raw as unknown as Person;
  if (p.placeholder) throw invalid(`person ${p.id} is a placeholder and cannot be claimed`);
  if (p.claimedBy !== undefined) throw fail('conflict', CLAIM_UNAVAILABLE);
  if (d.records('claimP', 'claims', claim.personId).some((x) => x.userId === claim.userId && x.status === 'pending')) {
    throw fail('conflict', `user ${claim.userId} already has a pending claim on ${claim.personId}`);
  }
  d.setRaw('claims', claim.id, claim);
  return [{ type: 'claim.decide', id: claim.id, status: 'rejected' }];
}

function decideClaim(d: Draft, b: BodyOf<'claim.decide'>, ctx: ApplyContext): OpBody[] {
  if (!isId(b.id)) throw invalid('claim.decide needs an id');
  if (b.status !== 'approved' && b.status !== 'rejected' && b.status !== 'revoked') throw invalid('invalid claim decision');
  const c = d.get('claims', b.id);
  if (!c) throw fail('not-found', `claim ${b.id} does not exist`);
  if (b.status === 'revoked' ? c.status !== 'approved' : c.status !== 'pending') {
    throw fail('conflict', `claim ${b.id} is ${c.status}; cannot mark it ${b.status}`);
  }
  const inv: { type: 'governance.restore'; claims: Claim[]; members?: Member[]; persons?: Person[] } = {
    type: 'governance.restore',
    claims: [c],
  };
  if (b.status === 'approved') {
    const p = existingActive(d, 'persons', 'person', c.personId) as unknown as Person;
    if (p.placeholder) throw invalid(`person ${p.id} is a placeholder and cannot be claimed`);
    if (p.claimedBy !== undefined) throw fail('conflict', `person ${p.id} is already claimed`);
    const m = d.get('members', c.userId);
    if (!m) throw fail('not-found', `user ${c.userId} is not a member`);
    if (m.removedAt !== undefined) throw fail('deleted', `member ${c.userId} was removed`);
    if (m.personId !== undefined || userHasApprovedClaim(d, c.userId, c.id)) {
      throw fail('conflict', `user ${c.userId} has already claimed a person in this tree`);
    }
    d.set('persons', p.id, { ...p, claimedBy: c.userId });
    d.set('members', m.userId, { ...m, personId: p.id });
    inv.persons = [p];
    inv.members = [m];
  } else if (b.status === 'revoked') {
    const p = d.get('persons', c.personId);
    if (p && p.claimedBy === c.userId) {
      d.set('persons', p.id, omitKeys(p, ['claimedBy']));
      inv.persons = [p];
    }
    const m = d.get('members', c.userId);
    if (m && m.personId === c.personId) {
      d.set('members', m.userId, omitKeys(m, ['personId']));
      inv.members = [m];
    }
  }
  d.set('claims', c.id, { ...c, status: b.status, decidedBy: ctx.actor, decidedAt: ctx.now });
  return [inv];
}

/** Op types that may not be proposed in a suggestion (internal inverses, projection-only ops and nested review). */
const NOT_SUGGESTIBLE = ['suggestion.create', 'suggestion.decide', 'governance.restore', 'person.unmerge', 'entity.forget'];

function suggestibleError(op: unknown, depth: number): string | null {
  const e = bodyShapeError(op, depth);
  if (e) return e;
  return notSuggestible(op as OpBody);
}

function notSuggestible(o: OpBody): string | null {
  if (NOT_SUGGESTIBLE.includes(o.type)) return `${o.type} cannot be suggested`;
  if (o.type === 'batch') {
    for (const p of o.ops) {
      const pe = notSuggestible(p);
      if (pe) return pe;
    }
  }
  return null;
}

/**
 * Stores a pending suggestion. Its ops sit one nesting level below this body. A record with
 * `hiddenOps` is a projected copy sent by a server (applied by clients); servers refuse to
 * accept one from a client in `authorize`.
 */
function createSuggestion(d: Draft, b: BodyOf<'suggestion.create'>, depth: number): OpBody[] {
  if (!isObj(b.suggestion)) throw invalid('suggestion.create needs a suggestion object');
  const s = jsonClean(b.suggestion as unknown as Record<string, unknown>);
  const msg = shapeError(s, SUGGESTION_SHAPE, 'suggestion');
  if (msg) throw invalid(msg);
  const sug = s as unknown as Suggestion;
  if (sug.status !== 'pending' || sug.decidedBy !== undefined || sug.decidedAt !== undefined) {
    throw invalid('a new suggestion must be pending and undecided');
  }
  if (sug.ops.length === 0 && sug.hiddenOps === undefined) throw invalid('a suggestion needs at least one op');
  for (const op of sug.ops) {
    const e = suggestibleError(op, depth + 1);
    if (e) throw invalid(`suggestion op: ${e}`);
  }
  if (d.get('suggestions', sug.id)) throw fail('already-exists', `suggestion ${sug.id} already exists`);
  d.setRaw('suggestions', sug.id, sug);
  return [{ type: 'suggestion.decide', id: sug.id, status: 'withdrawn' }];
}

function decideSuggestion(d: Draft, b: BodyOf<'suggestion.decide'>, ctx: ApplyContext, depth: number): OpBody[] {
  if (!isId(b.id)) throw invalid('suggestion.decide needs an id');
  if (b.status !== 'approved' && b.status !== 'rejected' && b.status !== 'withdrawn') throw invalid('invalid suggestion decision');
  if (b.comment !== undefined && !isStr(b.comment)) throw invalid('suggestion comment must be a string');
  const s = d.get('suggestions', b.id);
  if (!s) throw fail('not-found', `suggestion ${b.id} does not exist`);
  if (s.status !== 'pending') throw fail('conflict', `suggestion ${b.id} is already ${s.status}`);
  // The ops are applied one level below this body (as elements of Suggestion.ops), atomically
  // with it. A projected copy holds only the ops its viewer may see (see Suggestion.hiddenOps).
  const opsInverse: OpBody[] = [];
  if (b.status === 'approved') {
    const parts: OpBody[][] = [];
    for (const op of s.ops) parts.push(applyBody(d, op, ctx, depth + 1));
    opsInverse.push(...parts.reverse().flat());
  }
  const next: Suggestion = { ...s, status: b.status, decidedBy: ctx.actor, decidedAt: ctx.now };
  if (b.comment !== undefined) next.comment = b.comment;
  d.set('suggestions', s.id, next);
  return [{ type: 'governance.restore', suggestions: [s] }, ...opsInverse];
}

function restoreGovernance(d: Draft, b: BodyOf<'governance.restore'>): OpBody[] {
  const replace = (coll: CollKey, recs: unknown, keyField: 'id' | 'userId', what: string): unknown[] | undefined => {
    if (recs === undefined) return undefined;
    if (!Array.isArray(recs)) throw invalid(`governance.restore: ${what} must be an array`);
    const out: unknown[] = [];
    const seen = new Set<string>();
    for (const r of recs) {
      if (!isObj(r) || !isId(r[keyField])) throw invalid(`governance.restore: malformed ${what} record`);
      const key = r[keyField] as string;
      if (seen.has(key)) throw invalid(`governance.restore: ${what} ${key} appears twice`);
      seen.add(key);
      const cur = d.getRaw(coll, key);
      if (!cur) throw fail('not-found', `governance.restore: ${what} ${key} does not exist`);
      out.push(cur);
      d.setRaw(coll, key, jsonClean(r));
    }
    return out;
  };
  const inv: Record<string, unknown> = { type: 'governance.restore' };
  const persons = replace('persons', b.persons, 'id', 'person');
  const members = replace('members', b.members, 'userId', 'member');
  const claims = replace('claims', b.claims, 'id', 'claim');
  const suggestions = replace('suggestions', b.suggestions, 'id', 'suggestion');
  if (members) inv.members = members;
  if (claims) inv.claims = claims;
  if (suggestions) inv.suggestions = suggestions;
  if (persons) inv.persons = persons;
  return [inv as unknown as OpBody];
}
