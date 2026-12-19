import { expect } from 'vitest';
import type { FamilyDate, GregorianDay } from '@ft/dates';
import {
  applyOps,
  emptyTree,
  OpError,
  type ApplyContext,
  type Attribute,
  type EntityKind,
  type EntityMap,
  type LifeEvent,
  type Name,
  type OpBody,
  type OpErrorCode,
  type ParentLink,
  type ParentLinkKind,
  type Person,
  type Role,
  type TreeState,
  type Union,
  type UserId,
} from '../src/index';

export const NOW = 1_700_000_000_000;
export const TODAY: GregorianDay = { year: 2026, month: 12, day: 19 };
export const OWNER = 'u-owner';

export const ctx = (actor: UserId = OWNER, now = NOW): ApplyContext => ({ actor, now });

export function base(): TreeState {
  return emptyTree({ name: 'Test tree' }, OWNER, NOW, 'Owner');
}

export function gdate(year: number, month?: number, day?: number, extra: Partial<FamilyDate> = {}): FamilyDate {
  const parts: FamilyDate['parts'] = { calendar: 'gregorian', year };
  if (month !== undefined) parts.month = month;
  if (day !== undefined) parts.day = day;
  return { parts, ...extra };
}

export const person = (id: string, extra: Partial<Person> = {}): Person => ({
  id,
  sex: 'unknown',
  living: 'living',
  createdBy: OWNER,
  createdAt: NOW,
  ...extra,
});

export const name = (id: string, personId: string, given: string, extra: Partial<Name> = {}): Name => ({
  id,
  personId,
  kind: 'birth',
  script: 'Latn',
  parts: [{ type: 'given', value: given }],
  primary: true,
  ...extra,
});

export const link = (id: string, childId: string, parentId: string, kind: ParentLinkKind = 'birth', extra: Partial<ParentLink> = {}): ParentLink => ({
  id,
  childId,
  parentId,
  kind,
  ...extra,
});

export const union = (id: string, a: string, b: string, extra: Partial<Union> = {}): Union => ({
  id,
  partners: [a, b],
  kind: 'marriage',
  status: 'current',
  ...extra,
});

export const event = (id: string, personId: string, type: LifeEvent['type'], date?: FamilyDate, extra: Partial<LifeEvent> = {}): LifeEvent => ({
  id,
  personId,
  type,
  ...(date ? { date } : {}),
  ...extra,
});

export const attr = (id: string, personId: string, key: string, value: Attribute['value'], extra: Partial<Attribute> = {}): Attribute => ({
  id,
  personId,
  key,
  value,
  sensitivity: 'normal',
  ...extra,
});

export function put<K extends EntityKind>(entity: K, value: EntityMap[K]): OpBody {
  return { type: 'entity.put', entity, value } as OpBody;
}

export function apply(state: TreeState, ...bodies: OpBody[]): TreeState {
  return applyOps(state, bodies, ctx()).state;
}

export function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

export function expectOpError(fn: () => unknown, code: OpErrorCode): OpError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(OpError);
    expect((e as OpError).code, (e as OpError).message).toBe(code);
    return e as OpError;
  }
  throw new Error(`expected OpError ${code}, but nothing was thrown`);
}

/** Adds a member and, when `personId` is given, approves their claim on it. */
export function withMember(state: TreeState, userId: UserId, role: Role, personId?: string): TreeState {
  let s = state;
  if (role === 'owner') {
    s = apply(s, { type: 'member.put', member: { userId, role: 'admin', joinedAt: NOW } }, { type: 'member.patch', userId, patch: { role: 'owner' } });
  } else {
    s = apply(s, { type: 'member.put', member: { userId, role, displayName: userId, joinedAt: NOW } });
  }
  if (personId !== undefined) s = claim(s, userId, personId);
  return s;
}

export function claim(state: TreeState, userId: UserId, personId: string): TreeState {
  const id = `claim-${userId}-${personId}`;
  return apply(
    state,
    { type: 'claim.request', claim: { id, personId, userId, status: 'pending', requestedAt: NOW } },
    { type: 'claim.decide', id, status: 'approved' },
  );
}

/** Removes records created by an op (ids absent from `prev`) after checking they are inactive tombstones. */
export function withoutNewRecords(after: TreeState, prev: TreeState): TreeState {
  const out: Record<string, unknown> = { ...after };
  for (const [coll, recs] of Object.entries(after)) {
    if (coll === 'settings') continue;
    const prevColl = (prev as unknown as Record<string, Record<string, unknown>>)[coll] ?? {};
    const kept: Record<string, unknown> = {};
    for (const [id, rec] of Object.entries(recs as Record<string, Record<string, unknown>>)) {
      if (Object.prototype.hasOwnProperty.call(prevColl, id)) {
        kept[id] = rec;
        continue;
      }
      const inactive =
        rec.deletedAt !== undefined ||
        rec.removedAt !== undefined ||
        (coll === 'claims' && rec.status === 'rejected') ||
        (coll === 'suggestions' && rec.status === 'withdrawn');
      expect(inactive, `${coll}/${id} created by the op is still active after undo`).toBe(true);
    }
    out[coll] = kept;
  }
  return out as unknown as TreeState;
}

/** A small three-generation family used by many tests. */
export function family(): TreeState {
  return apply(
    base(),
    put('person', person('gf', { sex: 'male', living: 'deceased' })),
    put('person', person('gm', { sex: 'female', living: 'deceased' })),
    put('person', person('dad', { sex: 'male' })),
    put('person', person('mum', { sex: 'female' })),
    put('person', person('me', { sex: 'female' })),
    put('person', person('bro', { sex: 'male' })),
    put('union', union('u-gp', 'gf', 'gm')),
    put('union', union('u-p', 'dad', 'mum')),
    put('parentLink', link('l-dad-gf', 'dad', 'gf', 'birth', { unionId: 'u-gp' })),
    put('parentLink', link('l-dad-gm', 'dad', 'gm', 'birth', { unionId: 'u-gp' })),
    put('parentLink', link('l-me-dad', 'me', 'dad', 'birth', { unionId: 'u-p', siblingRank: 2 })),
    put('parentLink', link('l-me-mum', 'me', 'mum', 'birth', { unionId: 'u-p', siblingRank: 2 })),
    put('parentLink', link('l-bro-dad', 'bro', 'dad', 'birth', { unionId: 'u-p', siblingRank: 1 })),
    put('parentLink', link('l-bro-mum', 'bro', 'mum', 'birth', { unionId: 'u-p', siblingRank: 1 })),
    put('name', name('n-me', 'me', 'Asha')),
    put('name', name('n-dad', 'dad', 'Ravi')),
    put('event', event('e-me-birth', 'me', 'birth', gdate(1990, 5, 1))),
    put('event', event('e-bro-birth', 'bro', 'birth', gdate(1988))),
  );
}
