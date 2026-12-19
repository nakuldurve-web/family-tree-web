/**
 * Random multi-user sessions against real @ft/core: every body a client may
 * send, every inverse core produces (undo), every per-viewer projection the
 * server would broadcast and every projected snapshot must parse on the wire.
 * Complements property.test.ts, which projects for the owner only and covers
 * fewer op kinds: here governance ops, suggestions, privacy overrides and five
 * viewers (owner, admin, editor, contributor, viewer with a claimed node) run.
 * Projections get the state before the op, so they include entity.forget and the
 * place companions core adds.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { applyOp, emptyTree, OpError, projectOp, projectState, type EntityKind, type OpBody, type TreeState } from '@ft/core';
import { OpBodySchema, TreeStateSchema } from '../src/index';
import { NOW, OWNER, wire } from './fixtures';

const P = ['p0', 'p1', 'p2', 'p3'];
const USERS = [OWNER, 'u-ad', 'u-ed', 'u-co', 'u-vi'];
const TODAY = { year: 2026, month: 12, day: 19 };

const pid = fc.constantFrom(...P);
const member = fc.constantFrom(...USERS.slice(1));
const anyUser = fc.constantFrom(...USERS);
const role = fc.constantFrom('admin' as const, 'editor' as const, 'contributor' as const, 'viewer' as const);
const audience = fc.oneof(fc.constantFrom('members', 'editors', 'admins', 'self'), fc.record({ only: fc.subarray(P) }));
const group = fc.constantFrom('names', 'dates', 'places', 'contact', 'attributes', 'special', 'media', 'notes', 'relationships');
const privacy = fc.dictionary(group, audience, { maxKeys: 3 });
/** A small id space per kind so ops often hit existing records. */
const rid = (prefix: string) => fc.integer({ min: 0, max: 2 }).map((i) => `${prefix}${i}`);
const opt = <T>(a: fc.Arbitrary<T>) => fc.option(a, { nil: undefined });
const date = fc.constantFrom(
  { parts: { calendar: 'gregorian', year: 2015, month: 3, day: 1 } }, // makes a minor
  { parts: { calendar: 'gregorian', year: 1950 } },
  { parts: { calendar: 'hindu-amanta', masa: 'chaitra', paksha: 'shukla', tithi: 3 } },
);
const put = (entity: EntityKind, value: object): OpBody => ({ type: 'entity.put', entity, value }) as OpBody;
const patch = (entity: EntityKind, id: string, p: object, unset?: string[]): OpBody =>
  ({ type: 'entity.patch', entity, id, patch: p, ...(unset ? { unset } : {}) }) as OpBody;
const PREFIX: Record<string, string> = { person: 'p', name: 'n', parentLink: 'l', union: 'u', event: 'e', place: 'pl', note: 'no', media: 'm', attribute: 'a', tie: 't' };

const leafBody: fc.Arbitrary<OpBody> = fc.oneof(
  fc.record({ id: pid, living: fc.constantFrom('living', 'deceased'), privacy: opt(privacy), managedBy: opt(fc.subarray(P, { maxLength: 2 })) }).map(({ id, living, privacy, managedBy }) =>
    put('person', { id, sex: 'female', living, createdBy: OWNER, createdAt: NOW, ...(privacy ? { privacy } : {}), ...(managedBy ? { managedBy } : {}) }),
  ),
  fc.record({ id: pid, privacy }).map(({ id, privacy }) => patch('person', id, { privacy })),
  fc.record({ id: pid, m: fc.subarray(P, { maxLength: 2 }) }).map(({ id, m }) => patch('person', id, { managedBy: m })),
  pid.map((id) => patch('person', id, {}, ['privacy', 'managedBy'])),
  fc.record({ id: rid('n'), p: pid }).map(({ id, p }) => put('name', { id, personId: p, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: 'A' }], primary: false })),
  fc.record({ id: rid('l'), c: pid, p: pid, u: opt(rid('u')) }).map(({ id, c, p, u }) => put('parentLink', { id, childId: c, parentId: p, kind: 'birth', ...(u ? { unionId: u } : {}) })),
  fc.record({ id: rid('u'), a: pid, b: pid, start: opt(date) }).map(({ id, a, b, start }) => put('union', { id, partners: [a, b], kind: 'marriage', status: 'current', ...(start ? { start } : {}) })),
  fc.record({ id: rid('e'), p: pid, d: date, pl: opt(rid('pl')), t: fc.constantFrom('birth', 'death', 'residence') }).map(({ id, p, d, pl, t }) =>
    put('event', { id, personId: p, type: t, date: d, ...(pl ? { placeId: pl } : {}) }),
  ),
  fc.record({ id: rid('e'), u: rid('u'), pl: opt(rid('pl')) }).map(({ id, u, pl }) => put('event', { id, unionId: u, type: 'marriage', ...(pl ? { placeId: pl } : {}) })),
  fc.record({ id: rid('e'), pl: rid('pl') }).map(({ id, pl }) => patch('event', id, { placeId: pl })),
  rid('e').map((id) => patch('event', id, { description: 'x' }, ['placeId', 'date'])),
  rid('pl').map((id) => put('place', { id, name: 'Pune' })),
  fc.record({ id: rid('a'), p: pid, key: fc.constantFrom('contact.email', 'india.gotra', 'custom.x'), s: fc.constantFrom('normal', 'special') }).map(({ id, p, key, s }) =>
    put('attribute', { id, personId: p, key, value: 'v', sensitivity: s }),
  ),
  fc.record({ id: rid('m'), ps: fc.subarray(P, { minLength: 1 }), a: opt(audience), by: anyUser }).map(({ id, ps, a, by }) =>
    put('media', { id, kind: 'photo', storageKey: `k/${id}`, mime: 'image/jpeg', bytes: 1, personIds: ps, uploadedBy: by, createdAt: NOW, ...(a ? { audience: a } : {}) }),
  ),
  fc.record({ id: rid('no'), p: opt(pid), a: opt(audience), by: anyUser }).map(({ id, p, a, by }) =>
    put('note', { id, body: 'b', authorUserId: by, createdAt: NOW, ...(p ? { personId: p } : {}), ...(a ? { audience: a } : {}) }),
  ),
  fc.record({ id: rid('t'), f: pid, t: pid }).map(({ id, f, t }) => put('tie', { id, fromId: f, toId: t, kind: 'godparent' })),
  fc.record({ id: rid('to'), scope: fc.oneof(fc.constant('family'), member.map((userId) => ({ userId }))) }).map(({ id, scope }) =>
    put('termOverride', { id, scope, path: 'F.Z', variant: 'india/mr', term: 'Akka' }),
  ),
  fc.record({ entity: fc.constantFrom<EntityKind>('person', 'name', 'parentLink', 'union', 'event', 'place', 'note', 'media', 'attribute', 'tie'), n: fc.integer({ min: 0, max: 3 }), type: fc.constantFrom('entity.delete', 'entity.restore') }).map(
    ({ entity, n, type }) => ({ type, entity, id: `${PREFIX[entity]}${entity === 'person' ? n : n % 3}` }) as OpBody,
  ),
  fc.record({ parentId: pid, childIds: fc.uniqueArray(pid, { maxLength: 3 }) }).map((b) => ({ type: 'siblings.reorder', ...b }) as OpBody),
  fc.record({ keepId: pid, mergeId: pid }).map((b) => ({ type: 'person.merge', ...b }) as OpBody),
  fc.record({ id: rid('c'), p: pid, u: member }).map(({ id, p, u }) => ({ type: 'claim.request', claim: { id, personId: p, userId: u, status: 'pending', requestedAt: NOW } }) as OpBody),
  fc.record({ id: rid('c'), status: fc.constantFrom('approved', 'rejected', 'revoked') }).map(({ id, status }) => ({ type: 'claim.decide', id, status }) as OpBody),
  fc.record({ u: member, r: role }).map(({ u, r }) => ({ type: 'member.put', member: { userId: u, role: r, joinedAt: NOW } }) as OpBody),
  fc.record({ u: member, r: role }).map(({ u, r }) => ({ type: 'member.patch', userId: u, patch: { role: r, displayName: 'D' } }) as OpBody),
  member.map((u) => ({ type: 'member.patch', userId: u, patch: {}, unset: ['displayName', 'personId'] }) as OpBody),
  member.map((u) => ({ type: 'member.remove', userId: u }) as OpBody),
  fc.record({ f: fc.subarray(P, { maxLength: 2 }), minorAge: fc.constantFrom(18, 21) }).map(({ f, minorAge }) => ({ type: 'settings.patch', patch: { founderIds: f, minorAge } }) as OpBody),
  fc.constant({ type: 'settings.patch', patch: {}, unset: ['founderIds'] } as OpBody),
);

const suggestionCreate = fc.record({ id: rid('s'), ops: fc.array(leafBody, { minLength: 1, maxLength: 3 }) }).map(
  ({ id, ops }) => ({ type: 'suggestion.create', suggestion: { id, authorUserId: 'u-co', status: 'pending', createdAt: NOW, ops } }) as OpBody,
);
const suggestionDecide = fc.record({ id: rid('s'), status: fc.constantFrom('approved', 'rejected', 'withdrawn') }).map(({ id, status }) => ({ type: 'suggestion.decide', id, status }) as OpBody);
const body = fc.oneof(
  { weight: 8, arbitrary: leafBody },
  { weight: 1, arbitrary: suggestionCreate },
  { weight: 1, arbitrary: suggestionDecide },
  { weight: 1, arbitrary: fc.array(leafBody, { minLength: 1, maxLength: 3 }).map((ops) => ({ type: 'batch', ops }) as OpBody) },
);

/** Four people, one member per role, and a viewer who has claimed p1. */
function seeded(): TreeState {
  let s = emptyTree({ name: 'Fuzz' }, OWNER, NOW, 'Owner');
  const apply = (b: OpBody) => (s = applyOp(s, b, { actor: OWNER, now: NOW }).state);
  for (const id of P) apply(put('person', { id, sex: 'male', living: 'living', createdBy: OWNER, createdAt: NOW }));
  apply({ type: 'member.put', member: { userId: 'u-ad', role: 'admin', joinedAt: NOW } });
  apply({ type: 'member.put', member: { userId: 'u-ed', role: 'editor', joinedAt: NOW } });
  apply({ type: 'member.put', member: { userId: 'u-co', role: 'contributor', joinedAt: NOW } });
  apply({ type: 'member.put', member: { userId: 'u-vi', role: 'viewer', joinedAt: NOW } });
  apply({ type: 'claim.request', claim: { id: 'cx', personId: 'p1', userId: 'u-vi', status: 'pending', requestedAt: NOW } });
  apply({ type: 'claim.decide', id: 'cx', status: 'approved' });
  return s;
}

function expectWire(schema: typeof OpBodySchema | typeof TreeStateSchema, v: unknown, what: string): void {
  const r = schema.safeParse(wire(v));
  expect(r.success, r.success ? '' : `${what}: ${JSON.stringify(r.error.issues.slice(0, 2))} in ${JSON.stringify(v).slice(0, 400)}`).toBe(true);
}

/** Applies `b`, or returns null when core refuses it (refusals are expected for random ops). */
function tryApply(s: TreeState, b: OpBody, actor: string, now: number) {
  try {
    return applyOp(s, b, { actor, now });
  } catch (e) {
    if (e instanceof OpError) return null;
    throw e;
  }
}

describe('random multi-user core sessions', () => {
  it('every body, inverse, projection and projected snapshot is valid on the wire', () => {
    let applied = 0;
    fc.assert(
      fc.property(fc.array(fc.tuple(body, anyUser), { minLength: 1, maxLength: 25 }), (steps) => {
        let state = seeded();
        steps.forEach(([b, actor], i) => {
          expectWire(OpBodySchema, b, 'body');
          const before = state;
          const r = tryApply(state, b, actor, NOW + i + 1);
          if (!r) return;
          applied++;
          state = r.state;
          for (const inv of r.inverse) expectWire(OpBodySchema, inv, 'inverse');
          // The undo itself is broadcast after it is applied.
          const undone = tryApply(state, { type: 'batch', ops: r.inverse }, OWNER, NOW + i + 1);
          if (undone) expectWire(TreeStateSchema, undone.state, 'undone state');
          for (const viewer of USERS) {
            // With `before`, projections also announce places entering or leaving the viewer's copy.
            const projected = projectOp(b, state, viewer, TODAY, before);
            if (projected) expectWire(OpBodySchema, projected, `projected for ${viewer}`);
            if (undone) {
              const projectedUndo = projectOp({ type: 'batch', ops: r.inverse }, undone.state, viewer, TODAY, state);
              if (projectedUndo) expectWire(OpBodySchema, projectedUndo, `projected undo for ${viewer}`);
            }
            expectWire(TreeStateSchema, projectState(state, viewer, TODAY), `snapshot for ${viewer}`);
          }
        });
        expectWire(TreeStateSchema, state, 'final state');
      }),
      { numRuns: 200 },
    );
    // Guard against generators whose ops core always refuses.
    expect(applied).toBeGreaterThan(400);
  }, 60_000);
});
