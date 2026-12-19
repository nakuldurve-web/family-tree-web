import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  applyOp,
  emptyTree,
  projectOp,
  projectState,
  type EntityKind,
  type OpBody,
  type TreeState,
} from '@ft/core';
import {
  ENTITY_KINDS,
  MAX_BODY_ISSUES,
  MAX_OP_DEPTH,
  OP_BODY_SCHEMAS,
  OP_TYPES,
  OpBodySchema,
  OpSchema,
  SeqOpSchema,
  TreeStateSchema,
  UNSETTABLE_KEYS,
} from '../src/index';
import {
  allBodies,
  claim,
  ENTITY_FIXTURES,
  HLC,
  location,
  member,
  minimalPerson,
  NOW,
  OP_ID,
  opOf,
  OWNER,
  PATCH_FIXTURES,
  seqOpOf,
  suggestion,
  wire,
} from './fixtures';

function issues(schema: z.ZodTypeAny, v: unknown): z.ZodIssue[] {
  const r = schema.safeParse(v);
  return r.success ? [] : r.error.issues;
}
const parses = (v: unknown): boolean => OpBodySchema.safeParse(v).success;

/** A batch nested `levels` bodies deep (levels = 1 is a plain batch with one leaf). */
function nested(levels: number, leaf: unknown = { type: 'member.remove', userId: 'u-1' }): unknown {
  let b: unknown = leaf;
  for (let i = 0; i < levels; i++) b = { type: 'batch', ops: [b] };
  return b;
}

describe('OpBodySchema: valid bodies', () => {
  it('covers every op type', () => {
    const seen = new Set(allBodies().map((b) => b.type));
    expect([...seen].sort()).toEqual([...OP_TYPES].sort());
  });

  it.each(allBodies().map((b, i) => [i, b.type, b] as const))('#%i %s parses unchanged after a JSON round trip', (_i, _t, body) => {
    const r = OpBodySchema.safeParse(wire(body));
    expect(r.success, JSON.stringify(r.success ? null : r.error.issues)).toBe(true);
    if (r.success) expect(r.data).toEqual(wire(body));
  });

  it('accepts an entity.put and entity.patch for every entity kind', () => {
    for (const k of ENTITY_KINDS) {
      expect(parses({ type: 'entity.put', entity: k, value: ENTITY_FIXTURES[k] }), `put ${k}`).toBe(true);
      expect(parses({ type: 'entity.patch', entity: k, id: 'x', patch: PATCH_FIXTURES[k].patch }), `patch ${k}`).toBe(true);
      const unsetKey = PATCH_FIXTURES[k].unsetKey;
      if (unsetKey) expect(parses({ type: 'entity.patch', entity: k, id: 'x', patch: {}, unset: [unsetKey] }), `unset ${k}`).toBe(true);
      expect(parses({ type: 'entity.delete', entity: k, id: 'x' }), `delete ${k}`).toBe(true);
      expect(parses({ type: 'entity.restore', entity: k, id: 'x' }), `restore ${k}`).toBe(true);
    }
  });

  it('accepts every unsettable key of every entity kind', () => {
    for (const k of ENTITY_KINDS) {
      for (const key of UNSETTABLE_KEYS[k]) {
        expect(parses({ type: 'entity.patch', entity: k, id: 'x', patch: {}, unset: [key] }), `${k}.${key}`).toBe(true);
      }
    }
  });

  it('accepts an empty patch, an empty batch and an empty governance.restore', () => {
    expect(parses({ type: 'entity.patch', entity: 'person', id: 'p1', patch: {} })).toBe(true);
    expect(parses({ type: 'batch', ops: [] })).toBe(true);
    expect(parses({ type: 'governance.restore' })).toBe(true);
    expect(parses({ type: 'person.unmerge', keepId: 'a', mergeId: 'b', restore: {} })).toBe(true);
  });
});

describe('OpBodySchema: dispatch errors', () => {
  it('rejects non-objects, missing and unknown op types', () => {
    for (const v of [null, 1, 'batch', [], [{ type: 'batch', ops: [] }]]) expect(parses(v)).toBe(false);
    expect(issues(OpBodySchema, {})[0]).toMatchObject({ code: 'invalid_union_discriminator', path: ['type'] });
    expect(issues(OpBodySchema, { type: 'person.create' })[0]).toMatchObject({ path: ['type'] });
    expect(issues(OpBodySchema, { type: 'toString' })[0]).toMatchObject({ path: ['type'] });
    expect(issues(OpBodySchema, { type: '__proto__' })[0]).toMatchObject({ path: ['type'] });
  });

  it('rejects unknown keys on every op type', () => {
    for (const body of allBodies()) {
      const found = issues(OpBodySchema, { ...wire(body) as object, extra: true });
      expect(found.map((i) => i.code), body.type).toContain('unrecognized_keys');
    }
  });

  it('checks the value against the schema of the named entity', () => {
    expect(parses({ type: 'entity.put', entity: 'name', value: ENTITY_FIXTURES.person })).toBe(false);
    expect(parses({ type: 'entity.put', entity: 'people', value: ENTITY_FIXTURES.person })).toBe(false);
    expect(parses({ type: 'entity.put', entity: 'person' })).toBe(false);
    const found = issues(OpBodySchema, { type: 'entity.put', entity: 'person', value: { ...minimalPerson, sex: 'x' } });
    expect(found[0]?.path).toEqual(['value', 'sex']);
  });

  it('rejects bad entity.delete / entity.restore arguments', () => {
    expect(parses({ type: 'entity.delete', entity: 'person', id: 'p1', at: -5 })).toBe(false);
    expect(parses({ type: 'entity.delete', entity: 'claim', id: 'c1' })).toBe(false);
    expect(parses({ type: 'entity.restore', entity: 'person', id: 'p 1' })).toBe(false);
    expect(parses({ type: 'entity.restore', entity: 'person', id: 'p1', at: NOW })).toBe(false);
  });

  it('rejects bad structural and governance bodies', () => {
    expect(parses({ type: 'siblings.reorder', parentId: 'p1', childIds: 'p2' })).toBe(false);
    expect(parses({ type: 'person.merge', keepId: 'p1' })).toBe(false);
    expect(parses({ type: 'person.unmerge', keepId: 'a', mergeId: 'b', restore: { claim: [claim] } })).toBe(false);
    expect(parses({ type: 'person.unmerge', keepId: 'a', mergeId: 'b', restore: { person: [{ id: 'p' }] } })).toBe(false);
    expect(parses({ type: 'person.unmerge', keepId: 'a', mergeId: 'b', restore: {}, founderIds: ['x', 'x'] })).toBe(false);
    expect(parses({ type: 'member.put', member: { ...member, role: 'god' } })).toBe(false);
    expect(parses({ type: 'member.remove' })).toBe(false);
    expect(parses({ type: 'claim.request', claim: { ...claim, status: 'maybe' } })).toBe(false);
    expect(parses({ type: 'claim.decide', id: 'c1', status: 'pending' })).toBe(false);
    expect(parses({ type: 'suggestion.decide', id: 's1', status: 'pending' })).toBe(false);
    expect(parses({ type: 'suggestion.create', suggestion: { ...suggestion, ops: [{ type: 'nope' }] } })).toBe(false);
    expect(parses({ type: 'governance.restore', members: [{ userId: 'u-1' }] })).toBe(false);
    expect(parses({ type: 'batch' })).toBe(false);
    expect(parses({ type: 'batch', ops: {} })).toBe(false);
  });
});

describe('entity.patch rules', () => {
  const patch = (entity: EntityKind, p: Record<string, unknown>, unset?: string[]) => ({
    type: 'entity.patch',
    entity,
    id: 'x',
    patch: p,
    ...(unset ? { unset } : {}),
  });

  it('uses the partial schema of the named entity without id', () => {
    expect(issues(OpBodySchema, patch('person', { id: 'p9' })).map((i) => i.code)).toContain('unrecognized_keys');
    expect(issues(OpBodySchema, patch('person', { colour: 'red' })).map((i) => i.code)).toContain('unrecognized_keys');
    expect(parses(patch('name', { sex: 'male' }))).toBe(false);
    expect(issues(OpBodySchema, patch('person', { sex: 'f' }))[0]?.path).toEqual(['patch', 'sex']);
    expect(parses(patch('union', { partners: ['a'] }))).toBe(false);
  });

  it('rejects locked keys in patch', () => {
    for (const k of ENTITY_KINDS) {
      expect(issues(OpBodySchema, patch(k, { deletedAt: NOW }))[0], k).toMatchObject({ path: ['patch', 'deletedAt'] });
    }
    expect(issues(OpBodySchema, patch('person', { claimedBy: 'u-1' }))[0]).toMatchObject({ path: ['patch', 'claimedBy'] });
  });

  it('only lets optional, unlocked keys be unset', () => {
    expect(issues(OpBodySchema, patch('person', {}, ['sex']))[0]).toMatchObject({ path: ['unset', 0] });
    expect(issues(OpBodySchema, patch('person', {}, ['placeholder', 'claimedBy']))[0]).toMatchObject({ path: ['unset', 1] });
    expect(parses(patch('person', {}, ['deletedAt']))).toBe(false);
    expect(parses(patch('person', {}, ['id']))).toBe(false);
    expect(parses(patch('person', {}, ['nickname']))).toBe(false);
    expect(parses(patch('attribute', {}, ['value']))).toBe(false);
    expect(parses(patch('termOverride', {}, ['term']))).toBe(false);
    expect(parses(patch('event', {}, ['personId', 'unionId', 'date', 'observedParts']))).toBe(true);
  });

  it('rejects a key that is both patched and unset', () => {
    expect(issues(OpBodySchema, patch('tie', { label: 'x' }, ['label']))[0]).toMatchObject({ path: ['unset', 0] });
  });
});

describe('settings.patch and member.patch rules', () => {
  it('settings.patch: partial settings, only optional settings unset', () => {
    expect(parses({ type: 'settings.patch', patch: { referenceLocation: location, packs: ['india'] } })).toBe(true);
    expect(parses({ type: 'settings.patch', patch: {}, unset: ['founderIds', 'referenceLocation'] })).toBe(true);
    expect(parses({ type: 'settings.patch', patch: {}, unset: ['name'] })).toBe(false);
    expect(parses({ type: 'settings.patch', patch: {}, unset: ['theme'] })).toBe(false);
    expect(parses({ type: 'settings.patch', patch: { theme: 'dark' } })).toBe(false);
    expect(parses({ type: 'settings.patch', patch: { minorAge: 200 } })).toBe(false);
    expect(parses({ type: 'settings.patch', patch: { founderIds: ['p1'] }, unset: ['founderIds'] })).toBe(false);
  });

  it('member.patch: no userId in patch, only optional member fields unset', () => {
    expect(parses({ type: 'member.patch', userId: 'u-1', patch: { role: 'viewer', personId: 'p1' } })).toBe(true);
    expect(parses({ type: 'member.patch', userId: 'u-1', patch: { userId: 'u-2' } })).toBe(false);
    expect(parses({ type: 'member.patch', userId: 'u-1', patch: {}, unset: ['role'] })).toBe(false);
    expect(parses({ type: 'member.patch', userId: 'u-1', patch: {}, unset: ['personId', 'displayName', 'removedAt'] })).toBe(true);
    expect(parses({ type: 'member.patch', userId: 'u-1', patch: { displayName: 'A' }, unset: ['displayName'] })).toBe(false);
  });
});

describe('nested batches', () => {
  it('reports the full path of an invalid op deep inside batches and suggestions', () => {
    const bad = { type: 'entity.put', entity: 'person', value: { ...minimalPerson, living: 'maybe' } };
    const body = { type: 'batch', ops: [{ type: 'member.remove', userId: 'u-1' }, { type: 'batch', ops: [bad] }] };
    expect(issues(OpBodySchema, body)[0]?.path).toEqual(['ops', 1, 'ops', 0, 'value', 'living']);
    const viaSuggestion = { type: 'batch', ops: [{ type: 'suggestion.create', suggestion: { ...suggestion, ops: [body] } }] };
    expect(issues(OpBodySchema, viaSuggestion)[0]?.path).toEqual(['ops', 0, 'suggestion', 'ops', 0, 'ops', 1, 'ops', 0, 'value', 'living']);
  });

  it('reports every invalid op, not just the first', () => {
    const body = {
      type: 'batch',
      ops: [
        { type: 'member.remove', userId: 'bad id' },
        { type: 'member.remove', userId: 'ok' },
        { type: 'claim.decide', id: 'c', status: 'nah' },
      ],
    };
    expect(issues(OpBodySchema, body).map((i) => i.path[1])).toEqual([0, 2]);
  });

  it(`allows ${MAX_OP_DEPTH} nested ops arrays and rejects one more`, () => {
    // A standalone body at depth 0 plus MAX_OP_DEPTH nested `ops` arrays.
    expect(parses(nested(MAX_OP_DEPTH))).toBe(true);
    const deep = issues(OpBodySchema, nested(MAX_OP_DEPTH + 1));
    expect(deep).toHaveLength(1);
    expect(deep[0]?.message).toMatch(/nested/);
    expect(deep[0]?.path.filter((p) => p === 'ops')).toHaveLength(MAX_OP_DEPTH + 1);
  });

  it(`caps the issues one body reports at ${MAX_BODY_ISSUES}, however deep the failures sit`, () => {
    // Without a cap every nesting level re-copies every issue below it (CPU grows with depth × issues).
    const leaves = Array.from({ length: 500 }, () => ({ type: 'member.remove', userId: 'bad id' }));
    for (const levels of [0, 1, 6]) {
      const found = issues(OpBodySchema, nested(levels, { type: 'batch', ops: leaves }));
      expect(found, `levels ${levels}`).toHaveLength(MAX_BODY_ISSUES + 1);
      expect(found.slice(0, MAX_BODY_ISSUES).every((i) => i.path.at(-1) === 'userId')).toBe(true);
      expect(found[MAX_BODY_ISSUES]?.message).toMatch(/only the first/);
      expect(found[MAX_BODY_ISSUES]?.path).toEqual(Array.from({ length: levels }, () => ['ops', 0]).flat());
    }
    // Under the cap nothing is dropped or added.
    expect(issues(OpBodySchema, nested(3, { type: 'batch', ops: leaves.slice(0, MAX_BODY_ISSUES) }))).toHaveLength(MAX_BODY_ISSUES);
  });

  it('survives hostile nesting without overflowing the stack', () => {
    expect(parses(nested(5000))).toBe(false);
    let s: unknown = { type: 'member.remove', userId: 'u' };
    for (let i = 0; i < 2000; i++) s = { type: 'suggestion.create', suggestion: { ...suggestion, ops: [s] } };
    expect(parses(s)).toBe(false);
  });
});

describe('OpSchema and SeqOpSchema', () => {
  it('accept every body with an envelope', () => {
    for (const body of allBodies()) {
      expect(OpSchema.parse(wire(opOf(body)))).toEqual(wire(opOf(body)));
      expect(SeqOpSchema.parse(wire(seqOpOf(body, 42)))).toEqual(wire(seqOpOf(body, 42)));
    }
  });

  it('validate opId, actor and hlc', () => {
    const body: OpBody = { type: 'member.remove', userId: 'u-1' };
    expect(issues(OpSchema, { ...opOf(body), opId: 'not-a-uuid' })[0]?.path).toEqual(['opId']);
    expect(issues(OpSchema, { ...opOf(body), actor: 'has space' })[0]?.path).toEqual(['actor']);
    expect(issues(OpSchema, { ...opOf(body), hlc: '2024-01-01' })[0]?.path).toEqual(['hlc']);
    expect(OpSchema.safeParse({ ...opOf(body), hlc: '00lp8xk3c00:0000:node:with:colons' }).success).toBe(true);
    expect(OpSchema.safeParse({ ...opOf(body), hlc: '00lp8xk3c00:0000:' }).success).toBe(false);
    expect(OpSchema.safeParse({ ...opOf(body), opId: OP_ID.toUpperCase() }).success).toBe(true);
    const missing: Record<string, unknown> = { ...opOf(body) };
    delete missing.hlc;
    expect(issues(OpSchema, missing)[0]?.path).toEqual(['hlc']);
  });

  it('reports envelope and body issues together, and rejects unknown keys', () => {
    const found = issues(OpSchema, { type: 'member.remove', userId: 'bad id', opId: 'x', actor: OWNER, hlc: HLC });
    expect(found.map((i) => i.path[0]).sort()).toEqual(['opId', 'userId']);
    expect(issues(OpSchema, { ...opOf({ type: 'member.remove', userId: 'u' }), seq: 3 }).map((i) => i.code)).toContain('unrecognized_keys');
    expect(OpSchema.safeParse('op').success).toBe(false);
    expect(OpSchema.safeParse(null).success).toBe(false);
  });

  it('SeqOp needs a positive integer seq', () => {
    const body: OpBody = { type: 'member.remove', userId: 'u-1' };
    for (const seq of [0, -1, 1.5, '3', null]) expect(SeqOpSchema.safeParse({ ...opOf(body), seq }).success, String(seq)).toBe(false);
    expect(SeqOpSchema.safeParse(opOf(body)).success).toBe(false);
  });

  it('keeps an own "__proto__" key as an unknown key and does not pollute prototypes', () => {
    const raw = '{"type":"member.remove","userId":"u","opId":"' + OP_ID + '","actor":"a","hlc":"' + HLC + '","__proto__":{"polluted":1}}';
    const found = issues(OpSchema, JSON.parse(raw));
    expect(found.map((i) => i.code)).toContain('unrecognized_keys');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('every op type has its own schema', () => {
  it('OP_BODY_SCHEMAS lists exactly the op types', () => {
    expect(Object.keys(OP_BODY_SCHEMAS).sort()).toEqual([...OP_TYPES].sort());
    expect(OP_TYPES).toHaveLength(18);
  });
});

// ───────────── compatibility with @ft/core ─────────────

const TODAY = { year: 2026, month: 12, day: 19 };

function expectBody(body: unknown, what: string): void {
  const r = OpBodySchema.safeParse(wire(body));
  expect(r.success, `${what}: ${r.success ? '' : JSON.stringify(r.error.issues.slice(0, 3))} ${JSON.stringify(body).slice(0, 300)}`).toBe(true);
}

function expectState(state: TreeState, what: string): void {
  const r = TreeStateSchema.safeParse(wire(state));
  expect(r.success, `${what}: ${r.success ? '' : JSON.stringify(r.error.issues.slice(0, 3))}`).toBe(true);
}

/** A realistic edit session: every body, every inverse and every state must be valid on the wire. */
function scenario(): OpBody[] {
  const p = (id: string, extra: object = {}) => ({ type: 'entity.put', entity: 'person', value: { id, sex: 'unknown', living: 'living', createdBy: OWNER, createdAt: NOW, ...extra } }) as OpBody;
  const put = (entity: EntityKind, value: object) => ({ type: 'entity.put', entity, value }) as OpBody;
  return [
    p('gf', { sex: 'male', living: 'deceased' }),
    p('gm', { sex: 'female', living: 'deceased' }),
    p('dad', { sex: 'male' }),
    p('mum', { sex: 'female' }),
    p('me', { sex: 'female', privacy: { contact: 'self' } }),
    p('bro', { sex: 'male' }),
    p('dup', { sex: 'male', placeholder: true }),
    put('union', { id: 'u-gp', partners: ['gf', 'gm'], kind: 'marriage', status: 'widowed', start: { parts: { calendar: 'gregorian', year: 1950 } } }),
    put('union', { id: 'u-p', partners: ['dad', 'mum'], kind: 'marriage', status: 'current', order: { dad: 1, mum: 1 } }),
    put('parentLink', { id: 'l1', childId: 'dad', parentId: 'gf', kind: 'birth', unionId: 'u-gp' }),
    put('parentLink', { id: 'l2', childId: 'dad', parentId: 'gm', kind: 'birth', unionId: 'u-gp' }),
    put('parentLink', { id: 'l3', childId: 'me', parentId: 'dad', kind: 'birth', unionId: 'u-p', siblingRank: 2 }),
    put('parentLink', { id: 'l4', childId: 'bro', parentId: 'dad', kind: 'birth', unionId: 'u-p', siblingRank: 1 }),
    put('parentLink', { id: 'l5', childId: 'dup', parentId: 'mum', kind: 'birth' }),
    put('name', { id: 'n1', personId: 'me', kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: 'Asha' }], primary: true }),
    put('name', { id: 'n2', personId: 'me', kind: 'birth', script: 'Deva', parts: [{ type: 'given', value: 'आशा' }], primary: true, variantOf: 'n1' }),
    put('place', { id: 'pl1', name: 'Pune', location }),
    put('event', { id: 'e1', personId: 'me', type: 'birth', date: { parts: { calendar: 'gregorian', year: 1990, month: 5, day: 1 } }, placeId: 'pl1' }),
    put('event', { id: 'e2', personId: 'gf', type: 'death', date: { parts: { calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 15 } }, observeBy: 'hindu' }),
    put('event', { id: 'e3', unionId: 'u-p', type: 'marriage' }),
    put('attribute', { id: 'a1', personId: 'me', key: 'contact.email', value: 'asha@example.com', sensitivity: 'normal' }),
    put('attribute', { id: 'a2', personId: 'gf', key: 'india.gotra', value: 'Kashyap', sensitivity: 'special', consent: { grantedBy: OWNER, at: NOW } }),
    put('media', { id: 'm1', kind: 'photo', storageKey: 'k/m1', mime: 'image/jpeg', bytes: 100, personIds: ['me'], uploadedBy: OWNER, createdAt: NOW }),
    put('note', { id: 'no1', personId: 'gf', body: 'Ran the village school.', authorUserId: OWNER, createdAt: NOW }),
    put('tie', { id: 't1', fromId: 'gm', toId: 'me', kind: 'godparent' }),
    put('termOverride', { id: 'to1', scope: 'family', path: 'F.Z', variant: 'india/mr', term: 'Akka' }),
    { type: 'entity.patch', entity: 'person', id: 'dad', patch: { living: 'deceased' } },
    { type: 'entity.patch', entity: 'person', id: 'dup', patch: {}, unset: ['placeholder'] },
    { type: 'entity.patch', entity: 'event', id: 'e1', patch: { description: 'Home birth' }, unset: ['placeId'] },
    { type: 'siblings.reorder', parentId: 'dad', childIds: ['bro', 'me'] },
    { type: 'settings.patch', patch: { founderIds: ['gf'], referenceLocation: location } },
    { type: 'settings.patch', patch: {}, unset: ['referenceLocation'] },
    { type: 'member.put', member: { userId: 'u-1', role: 'editor', displayName: 'Asha', joinedAt: NOW } },
    { type: 'member.put', member: { userId: 'u-2', role: 'contributor', joinedAt: NOW } },
    { type: 'member.patch', userId: 'u-1', patch: { displayName: 'Asha J' } },
    { type: 'claim.request', claim: { id: 'c1', personId: 'me', userId: 'u-1', status: 'pending', requestedAt: NOW } },
    { type: 'claim.decide', id: 'c1', status: 'approved' },
    {
      type: 'suggestion.create',
      suggestion: {
        id: 's1',
        authorUserId: 'u-2',
        status: 'pending',
        createdAt: NOW,
        ops: [put('person', { id: 'cousin', sex: 'female', living: 'living', createdBy: 'u-2', createdAt: NOW }), { type: 'batch', ops: [put('parentLink', { id: 'l6', childId: 'cousin', parentId: 'gm', kind: 'birth' })] }],
      },
    },
    { type: 'suggestion.decide', id: 's1', status: 'approved', comment: 'Thanks!' },
    { type: 'person.merge', keepId: 'bro', mergeId: 'dup' },
    { type: 'entity.delete', entity: 'note', id: 'no1' },
    { type: 'entity.restore', entity: 'note', id: 'no1' },
    { type: 'batch', ops: [{ type: 'entity.delete', entity: 'tie', id: 't1' }, { type: 'entity.patch', entity: 'union', id: 'u-gp', patch: { status: 'ended' } }] },
    { type: 'claim.decide', id: 'c1', status: 'revoked' },
    { type: 'member.remove', userId: 'u-2' },
    { type: 'entity.delete', entity: 'person', id: 'cousin' },
  ];
}

describe('compatibility with @ft/core', () => {
  it('every body, inverse, resulting state and per-viewer projection is valid on the wire', () => {
    let state = emptyTree({ name: 'Joshi', packs: ['india'], defaultVariant: 'india/mr' }, OWNER, NOW, 'Owner');
    expectState(state, 'initial');
    let now = NOW;
    const inverseTypes = new Set<string>();
    const projectedTypes = new Set<string>();
    for (const [i, body] of scenario().entries()) {
      const what = `#${i} ${body.type}`;
      expectBody(body, what);
      now += 1000;
      const { state: next, inverse } = applyOp(state, body, { actor: OWNER, now });
      expectState(next, what);
      for (const inv of inverse) {
        inverseTypes.add(inv.type);
        expectBody(inv, `${what} inverse`);
      }
      // Undo must also be sendable: apply the inverse and check the state again.
      const undone = inverse.reduce((s, inv) => applyOp(s, inv, { actor: OWNER, now }).state, next);
      expectState(undone, `${what} undone`);
      for (const viewer of [OWNER, 'u-1', 'u-2']) {
        const projected = projectOp(body, next, viewer, TODAY, state);
        if (projected) {
          expectBody(projected, `${what} projected for ${viewer}`);
          for (const p of projected.type === 'batch' ? [projected, ...projected.ops] : [projected]) projectedTypes.add(p.type);
        }
        expectState(projectState(next, viewer, TODAY), `${what} state for ${viewer}`);
      }
      state = next;
    }
    expect(inverseTypes).toContain('person.unmerge');
    expect(inverseTypes).toContain('governance.restore');
    expect(inverseTypes).toContain('entity.patch');
    // A contributor (u-2) holds no tombstones: quiet deletes reach them as delete + forget.
    expect(projectedTypes).toContain('entity.forget');
  });

  it('the scenario exercises every op type except unmerge/restore (inverses) and entity.forget (projections)', () => {
    const types = new Set(scenario().map((b) => b.type));
    expect(OP_TYPES.filter((t) => !types.has(t)).sort()).toEqual(['entity.forget', 'governance.restore', 'person.unmerge']);
  });
});
