/**
 * Invariant checks shared by applyOp (on the records an op touched) and
 * validateState (on everything). Each check returns violations carrying both
 * the OpError code applyOp throws and the issue code validateState reports.
 */
import type { EntityKind, Id, OpErrorCode } from '../model';
import { ENTITY_COLLECTION, getOwn, hasOwn, isActive, strings, type CollKey } from './collections';
import type { Draft } from './draft';
import {
  CLAIM_SHAPE,
  ENTITY_SHAPES,
  MEMBER_SHAPE,
  SETTINGS_SHAPE,
  SUGGESTION_SHAPE,
  bodyShapeError,
  isObj,
  shapeError,
} from './guards';

export interface Violation {
  op: OpErrorCode;
  issue: string;
  message: string;
  ids: Id[];
}

const viol = (op: OpErrorCode, issue: string, message: string, ids: Id[]): Violation => ({ op, issue, message, ids });

interface Ref {
  coll: CollKey;
  id: string;
  field: string;
  /** Issue code used instead of missing-ref/deleted-ref (orphan names and events). */
  issue?: string;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
/** Safe rendering of a possibly corrupt id (String() throws on null-prototype objects). */
const show = (v: unknown): string => (typeof v === 'string' ? v : typeof v);

function refsOf(kind: EntityKind, r: Record<string, unknown>): Ref[] {
  const refs: Ref[] = [];
  const add = (coll: CollKey, id: unknown, field: string, issue?: string): void => {
    const s = str(id);
    if (s !== undefined) refs.push(issue ? { coll, id: s, field, issue } : { coll, id: s, field });
  };
  switch (kind) {
    case 'person':
      for (const g of strings(r.managedBy)) add('persons', g, 'managedBy');
      break;
    case 'name':
      add('persons', r.personId, 'personId', 'orphan-name');
      add('names', r.variantOf, 'variantOf');
      break;
    case 'parentLink':
      add('persons', r.childId, 'childId');
      add('persons', r.parentId, 'parentId');
      add('unions', r.unionId, 'unionId');
      break;
    case 'union':
      for (const p of strings(r.partners)) add('persons', p, 'partners');
      break;
    case 'tie':
      add('persons', r.fromId, 'fromId');
      add('persons', r.toId, 'toId');
      break;
    case 'event':
      add('persons', r.personId, 'personId', 'orphan-event');
      add('unions', r.unionId, 'unionId', 'orphan-event');
      add('places', r.placeId, 'placeId');
      break;
    case 'attribute':
    case 'note':
      add('persons', r.personId, 'personId');
      break;
    case 'media':
      for (const p of strings(r.personIds)) add('persons', p, 'personIds');
      break;
    case 'place':
    case 'termOverride':
      break;
  }
  return refs;
}

/**
 * Shape, references and record-local rules. Deleted records only need a valid
 * shape and references that exist (they may point at other deleted records).
 */
export function recordChecks(d: Draft, kind: EntityKind, key: string, rec: unknown): Violation[] {
  const shapeMsg = shapeError(rec, ENTITY_SHAPES[kind], kind);
  if (shapeMsg || !isObj(rec)) return [viol('invalid', 'invalid-record', shapeMsg ?? `${kind} must be an object`, [key])];
  const id = rec.id as string;
  const out: Violation[] = [];
  if (id !== key) out.push(viol('invalid', 'key-mismatch', `${kind} stored under "${key}" has id "${id}"`, [key]));
  const active = rec.deletedAt === undefined;

  if (active && kind === 'event' && (rec.personId === undefined) === (rec.unionId === undefined)) {
    out.push(viol('invalid', 'event-owner', 'an event needs exactly one of personId / unionId', [id]));
  }

  for (const ref of refsOf(kind, rec)) {
    const target = d.get(ref.coll, ref.id) as { deletedAt?: unknown } | undefined;
    if (target === undefined) {
      out.push(
        viol('not-found', active ? (ref.issue ?? 'missing-ref') : 'dangling-ref', `${kind} ${id}: ${ref.field} "${ref.id}" does not exist`, [id, ref.id]),
      );
    } else if (active && target.deletedAt !== undefined) {
      out.push(viol('deleted', ref.issue ?? 'deleted-ref', `${kind} ${id}: ${ref.field} "${ref.id}" is deleted`, [id, ref.id]));
    }
  }
  if (!active || out.length > 0) return out;

  switch (kind) {
    case 'person':
      if (strings(rec.managedBy).includes(id)) out.push(viol('self-link', 'self-link', `person ${id} cannot manage itself`, [id]));
      break;
    case 'media': {
      const people = strings(rec.personIds);
      const stray = strings(rec.profileFor).filter((p) => !people.includes(p));
      if (stray.length > 0) out.push(viol('invalid', 'profile-person', `media ${id}: profileFor names people who are not in personIds`, [id, ...stray]));
      break;
    }
    case 'termOverride':
      if (rec.personId !== undefined && !isObj(rec.scope)) {
        out.push(viol('invalid', 'invalid-record', `term override ${id}: a word for one person is always one user's own`, [id]));
      }
      break;
    case 'name': {
      const vo = str(rec.variantOf);
      if (vo !== undefined) {
        const orig = d.get('names', vo);
        if (vo === id) out.push(viol('invalid', 'invalid-record', `name ${id} cannot be a variant of itself`, [id]));
        else if (orig && orig.personId !== rec.personId) {
          out.push(viol('invalid', 'variant-person', `name ${id} is a variant of another person's name`, [id, vo]));
        }
      }
      break;
    }
    case 'parentLink': {
      if (rec.childId === rec.parentId) out.push(viol('self-link', 'self-link', `person ${String(rec.childId)} cannot be their own parent`, [id]));
      const uid = str(rec.unionId);
      if (uid !== undefined) {
        const u = d.get('unions', uid);
        if (u && !strings(u.partners).includes(rec.parentId as string)) {
          out.push(viol('invalid', 'link-union-partner', `parent link ${id}: parent is not a partner of union ${uid}`, [id, uid]));
        }
      }
      break;
    }
    case 'union': {
      const [a, b] = strings(rec.partners);
      if (a === b) out.push(viol('self-link', 'self-link', `union ${id} needs two distinct partners`, [id]));
      if (isObj(rec.order)) {
        for (const k of Object.keys(rec.order)) {
          if (k !== a && k !== b) out.push(viol('invalid', 'invalid-record', `union ${id}: order key "${k}" is not a partner`, [id]));
        }
      }
      break;
    }
    case 'tie':
      if (rec.fromId === rec.toId) out.push(viol('self-link', 'self-link', `tie ${id} links a person to themselves`, [id]));
      break;
    default:
      break;
  }
  return out;
}

/** True when `ancestor` is reachable from `start` by walking active parent links upward. */
export function isAncestor(d: Draft, start: Id, ancestor: Id): boolean {
  const seen = new Set<Id>([start]);
  const queue: Id[] = [start];
  while (queue.length) {
    const x = queue.shift() as Id;
    for (const l of d.records('linkChild', 'parentLinks', x)) {
      if (!isActive(l)) continue;
      if (l.parentId === ancestor) return true;
      if (!seen.has(l.parentId)) {
        seen.add(l.parentId);
        queue.push(l.parentId);
      }
    }
  }
  return false;
}

/** Uniqueness and acyclicity rules for an active, well-formed record. */
export function uniquenessChecks(d: Draft, kind: EntityKind, rec: Record<string, unknown>, opts: { cycles: boolean }): Violation[] {
  const id = rec.id as string;
  const out: Violation[] = [];
  if (kind === 'name' && rec.primary === true) {
    const clash = d
      .records('nameP', 'names', rec.personId as string)
      .filter((n) => isActive(n) && n.primary && n.script === rec.script);
    if (clash.length > 1) {
      out.push(
        viol('conflict', 'duplicate-primary-name', `person ${String(rec.personId)} has more than one primary ${String(rec.script)} name`, clash.map((n) => n.id).sort()),
      );
    }
  } else if (kind === 'attribute') {
    const clash = d.records('attrP', 'attributes', rec.personId as string).filter((a) => isActive(a) && a.key === rec.key);
    if (clash.length > 1) {
      out.push(
        viol('conflict', 'duplicate-attribute', `person ${String(rec.personId)} has more than one "${String(rec.key)}" attribute`, clash.map((a) => a.id).sort()),
      );
    }
  } else if (kind === 'parentLink') {
    const childId = rec.childId as string;
    const links = d.records('linkChild', 'parentLinks', childId).filter(isActive);
    const dups = links.filter((l) => l.parentId === rec.parentId);
    if (dups.length > 1) {
      out.push(viol('duplicate-link', 'duplicate-link', `${childId} is already linked to parent ${String(rec.parentId)}`, dups.map((l) => l.id).sort()));
    }
    const births = links.filter((l) => l.kind === 'birth');
    if (rec.kind === 'birth' && births.length > 2) {
      out.push(
        viol('too-many-birth-parents', 'too-many-birth-parents', `${childId} would have more than two birth parents`, [childId, ...births.map((l) => l.id).sort()]),
      );
    }
    if (opts.cycles && rec.childId !== rec.parentId && isAncestor(d, rec.parentId as string, childId)) {
      out.push(viol('cycle', 'cycle', `link ${id} would make ${childId} their own ancestor`, [id, childId]));
    }
  }
  return out;
}

/**
 * Rules that live on *other* records but depend on fields of `rec`, so they must be re-checked
 * when `rec` changes: links attached to a union must name one of its partners as the parent,
 * and script variants must stay on the same person as their original name.
 */
export function dependentChecks(d: Draft, kind: EntityKind, rec: Record<string, unknown>): Violation[] {
  const id = rec.id as string;
  const out: Violation[] = [];
  if (kind === 'union') {
    const partners = strings(rec.partners);
    for (const l of d.records('linkUnion', 'parentLinks', id)) {
      if (isActive(l) && !partners.includes(l.parentId)) {
        out.push(viol('invalid', 'link-union-partner', `parent link ${l.id}: parent is not a partner of union ${id}`, [l.id, id]));
      }
    }
  } else if (kind === 'name') {
    for (const n of d.records('nameVariant', 'names', id)) {
      if (isActive(n) && n.id !== id && n.personId !== rec.personId) {
        out.push(viol('invalid', 'variant-person', `name ${n.id} is a variant of another person's name`, [n.id, id]));
      }
    }
  }
  return out;
}

/** A record that just became deleted must not leave active records pointing at it. */
export function deletedReferrers(d: Draft, kind: EntityKind, id: Id): Violation[] {
  const out: Violation[] = [];
  const check = (what: string, recs: Array<{ id: string; deletedAt?: number }>): void => {
    const live = recs.filter((r) => r.deletedAt === undefined && r.id !== id);
    if (live.length) out.push(viol('conflict', 'deleted-ref', `${kind} ${id} is still referenced by active ${what}`, [id, ...live.map((r) => r.id)]));
  };
  if (kind === 'person') {
    const p = d.get('persons', id);
    if (p?.claimedBy !== undefined) out.push(viol('conflict', 'claim-mismatch', `person ${id} is claimed; revoke the claim before deleting`, [id]));
    check('names', d.records('nameP', 'names', id));
    check('parent links', [...d.records('linkChild', 'parentLinks', id), ...d.records('linkParent', 'parentLinks', id)]);
    check('unions', d.records('unionPartner', 'unions', id));
    check('ties', d.records('tieP', 'ties', id));
    check('events', d.records('eventP', 'events', id));
    check('attributes', d.records('attrP', 'attributes', id));
    check('notes', d.records('noteP', 'notes', id));
    check('media', d.records('mediaP', 'media', id));
    check('persons (managedBy)', d.records('personGuardian', 'persons', id));
  } else if (kind === 'union') {
    check('parent links', d.records('linkUnion', 'parentLinks', id));
    check('events', d.records('eventU', 'events', id));
  } else if (kind === 'place') {
    check('events', d.records('eventPlace', 'events', id));
  } else if (kind === 'name') {
    check('names (variantOf)', d.records('nameVariant', 'names', id));
  }
  return out;
}

// ───────────── governance ─────────────

export function memberChecks(d: Draft, key: string, m: unknown): Violation[] {
  const msg = shapeError(m, MEMBER_SHAPE, 'member');
  if (msg || !isObj(m)) return [viol('invalid', 'invalid-record', msg ?? 'member must be an object', [key])];
  const out: Violation[] = [];
  const userId = m.userId as string;
  if (userId !== key) out.push(viol('invalid', 'key-mismatch', `member stored under "${key}" has userId "${userId}"`, [key]));
  if (m.role === 'owner' && m.removedAt !== undefined) out.push(viol('forbidden', 'owner-removed', 'the owner cannot be removed', [userId]));
  const pid = str(m.personId);
  if (pid !== undefined) {
    const p = d.get('persons', pid);
    if (!p) out.push(viol('not-found', 'member-mismatch', `member ${userId}: person ${pid} does not exist`, [userId, pid]));
    else if (p.claimedBy !== userId) {
      out.push(viol('invalid', 'member-mismatch', `member ${userId}.personId must mirror an approved claim on ${pid}`, [userId, pid]));
    }
  } else {
    const claimed = d.records('personClaim', 'persons', userId);
    if (claimed.length) {
      out.push(viol('invalid', 'member-mismatch', `member ${userId} has claimed ${show(claimed[0]?.id)} but personId is not set`, [userId, ...claimed.map((p) => show(p.id))]));
    }
  }
  return out;
}

export function ownerChecks(d: Draft): Violation[] {
  const hasOwner = Object.values(d.coll('members')).some((m) => isObj(m) && m.role === 'owner' && m.removedAt === undefined);
  return hasOwner ? [] : [viol('invalid', 'no-owner', 'the tree must keep an active owner', [])];
}

export function personClaimChecks(d: Draft, pid: Id): Violation[] {
  const p = d.get('persons', pid);
  if (!isObj(p)) return [];
  const out: Violation[] = [];
  const u = str(p.claimedBy);
  if (u !== undefined) {
    if (p.deletedAt !== undefined) out.push(viol('invalid', 'claim-mismatch', `deleted person ${pid} is still claimed`, [pid]));
    const m = d.get('members', u);
    if (!m || m.personId !== pid) out.push(viol('invalid', 'member-mismatch', `person ${pid} is claimed by ${u} but the member record does not point at it`, [pid, u]));
    const approved = d.records('claimP', 'claims', pid).some((c) => c.userId === u && c.status === 'approved');
    if (!approved) out.push(viol('invalid', 'claim-mismatch', `person ${pid} is claimed by ${u} without an approved claim`, [pid, u]));
    const others = d.records('personClaim', 'persons', u).filter((q) => q.id !== pid);
    if (others.length) out.push(viol('conflict', 'duplicate-claim', `user ${u} has claimed more than one person`, [pid, ...others.map((q) => q.id)]));
  }
  for (const m of d.records('memberP', 'members', pid)) {
    if (m.userId !== u) out.push(viol('invalid', 'member-mismatch', `member ${m.userId} points at ${pid}, which they have not claimed`, [m.userId, pid]));
  }
  return out;
}

export function claimChecks(d: Draft, key: string, c: unknown): Violation[] {
  const msg = shapeError(c, CLAIM_SHAPE, 'claim');
  if (msg || !isObj(c)) return [viol('invalid', 'invalid-record', msg ?? 'claim must be an object', [key])];
  const out: Violation[] = [];
  const id = c.id as string;
  if (id !== key) out.push(viol('invalid', 'key-mismatch', `claim stored under "${key}" has id "${id}"`, [key]));
  const p = d.get('persons', c.personId as string);
  if (!p) out.push(viol('not-found', 'dangling-ref', `claim ${id}: person ${String(c.personId)} does not exist`, [id]));
  else if (c.status === 'approved' && p.claimedBy !== c.userId) {
    const pid = c.personId as string;
    out.push(viol('invalid', 'claim-mismatch', `approved claim ${id} does not match ${pid}.claimedBy`, [id, pid]));
  }
  return out;
}

export function suggestionChecks(key: string, s: unknown): Violation[] {
  const msg = shapeError(s, SUGGESTION_SHAPE, 'suggestion');
  if (msg || !isObj(s)) return [viol('invalid', 'invalid-record', msg ?? 'suggestion must be an object', [key])];
  const out: Violation[] = [];
  if (s.id !== key) out.push(viol('invalid', 'key-mismatch', `suggestion stored under "${key}" has id "${String(s.id)}"`, [key]));
  const ops = s.ops as unknown[];
  // A projected copy may have had every op redacted; it then says how many are hidden.
  if (ops.length === 0 && s.hiddenOps === undefined) out.push(viol('invalid', 'invalid-record', `suggestion ${key} has no ops`, [key]));
  for (const op of ops) {
    // Suggestion.ops is one nesting level below the body that created the suggestion.
    const e = bodyShapeError(op, 1);
    if (e) {
      out.push(viol('invalid', 'invalid-record', `suggestion ${key}: ${e}`, [key]));
      break;
    }
  }
  return out;
}

export function settingsChecks(d: Draft): Violation[] {
  const s = d.settings;
  const msg = shapeError(s, SETTINGS_SHAPE, 'settings');
  if (msg) return [viol('invalid', 'invalid-settings', msg, [])];
  const out: Violation[] = [];
  for (const f of s.founderIds ?? []) {
    if (!d.get('persons', f)) out.push(viol('not-found', 'dangling-ref', `founder ${f} does not exist`, [f]));
  }
  return out;
}

/** Checks for one touched record (used after every op). */
export function touchedChecks(d: Draft, coll: CollKey, id: string, kind: EntityKind | undefined): Violation[] {
  if (kind) {
    const rec = d.get(ENTITY_COLLECTION[kind], id);
    const out = recordChecks(d, kind, id, rec);
    if (out.length || !isObj(rec)) return out;
    if (rec.deletedAt === undefined) return [...uniquenessChecks(d, kind, rec, { cycles: true }), ...dependentChecks(d, kind, rec)];
    return deletedReferrers(d, kind, id);
  }
  if (coll === 'members') return memberChecks(d, id, d.get('members', id));
  if (coll === 'claims') return claimChecks(d, id, d.get('claims', id));
  if (coll === 'suggestions') return suggestionChecks(id, d.get('suggestions', id));
  return [];
}

export { getOwn, hasOwn };
