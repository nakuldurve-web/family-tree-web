/**
 * Item 1: the wire mirrors core's projection-era model: the server-only op
 * entity.forget, Suggestion.hiddenOps, Attribute.group, core's id rule and the
 * batches projectOp builds. Every op shape core produces must parse without
 * losing a field.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  applyOp,
  ATTRIBUTE_GROUPS,
  emptyTree,
  OpError,
  projectOp,
  projectState,
  type OpBody,
  type Suggestion,
  type TreeState,
} from '@ft/core';
import {
  ATTRIBUTE_GROUP_VALUES,
  AttributeSchema,
  ClientOpBodySchema,
  ClientOpSchema,
  ENTITY_KINDS,
  EntityForgetSchema,
  IdSchema,
  MAX_ID,
  OP_TYPES,
  OpBodySchema,
  OpSchema,
  parseClientMessage,
  parseServerMessage,
  SeqOpSchema,
  SERVER_ONLY_OP_TYPES,
  SuggestionSchema,
  TreeStateSchema,
  UNSETTABLE_KEYS,
} from '../src/index';
import { attribute, location, minimalPerson, NOW, opOf, OWNER, sampleState, seqOpOf, suggestion, wire } from './fixtures';

const TODAY = { year: 2026, month: 12, day: 19 };
const uuid = (i: number) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
const client = (v: unknown) => parseClientMessage(JSON.stringify(v));
const server = (v: unknown) => parseServerMessage(JSON.stringify(v));

const forget: OpBody = { type: 'entity.forget', entity: 'attribute', id: 'a1' };
const redacted: Suggestion = { id: 's9', authorUserId: 'u-2', ops: [], hiddenOps: 2, status: 'pending', createdAt: NOW };

// ───────────── entity.forget ─────────────

describe('entity.forget', () => {
  it('is an op type with its own strict schema, for every entity kind', () => {
    expect(OP_TYPES).toContain('entity.forget');
    expect(OP_TYPES).toHaveLength(18);
    for (const entity of ENTITY_KINDS) {
      const body = { type: 'entity.forget', entity, id: 'x1' };
      expect(EntityForgetSchema.parse(body)).toEqual(body);
      expect(OpBodySchema.parse(body)).toEqual(body);
    }
  });

  it('rejects malformed forgets', () => {
    for (const bad of [
      { type: 'entity.forget', entity: 'person' },
      { type: 'entity.forget', entity: 'person', id: 'a.b' },
      { type: 'entity.forget', entity: 'member', id: 'x' },
      { type: 'entity.forget', entity: 'person', id: 'x', at: NOW },
    ]) {
      expect(OpBodySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('is the only server-only op type', () => {
    expect([...SERVER_ONLY_OP_TYPES]).toEqual(['entity.forget']);
  });

  it('is accepted in server messages: ops (alone and in projected batches) and SeqOp log entries', () => {
    const batch: OpBody = {
      type: 'batch',
      ops: [{ type: 'entity.delete', entity: 'attribute', id: 'a1', at: NOW }, forget],
    };
    expect(SeqOpSchema.safeParse(seqOpOf(forget, 3)).success).toBe(true);
    const r = server({ t: 'ops', ops: [seqOpOf(forget, 1), seqOpOf(batch, 2)] });
    expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
    if (r.ok) expect(r.msg).toEqual({ t: 'ops', ops: [seqOpOf(forget, 1), seqOpOf(batch, 2)] });
  });

  it('is rejected in client ops at any depth, with the op reported by index', () => {
    const deepBatch = (n: number): OpBody => {
      let b: OpBody = forget;
      for (let i = 0; i < n; i++) b = { type: 'batch', ops: [{ type: 'member.remove', userId: 'u-1' }, b] };
      return b;
    };
    const inSuggestion: OpBody = { type: 'suggestion.create', suggestion: { ...suggestion, ops: [{ type: 'batch', ops: [forget] }] } };
    const inRestore: OpBody = { type: 'governance.restore', suggestions: [{ ...suggestion, ops: [forget] }] };
    const cases: [string, OpBody, (string | number)[]][] = [
      ['top level', forget, ['type']],
      ['in a batch', deepBatch(1), ['ops', 1, 'type']],
      ['five batches deep', deepBatch(5), ['ops', 1, 'ops', 1, 'ops', 1, 'ops', 1, 'ops', 1, 'type']],
      ['in a suggestion', inSuggestion, ['suggestion', 'ops', 0, 'ops', 0, 'type']],
      ['in a restored suggestion', inRestore, ['suggestions', 0, 'ops', 0, 'type']],
    ];
    for (const [what, body, path] of cases) {
      // On its own, as a client body / client op …
      expect(OpBodySchema.safeParse(body).success, `${what}: valid body`).toBe(true);
      expect(OpSchema.safeParse(opOf(body)).success, `${what}: valid op`).toBe(true);
      const b = ClientOpBodySchema.safeParse(body);
      expect(b.success, `${what}: client body`).toBe(false);
      if (!b.success) expect(b.error.issues[0]?.path).toEqual(path);
      expect(ClientOpSchema.safeParse(opOf(body)).success, `${what}: client op`).toBe(false);
      // … and inside a client ops message, next to a valid op.
      const r = client({ t: 'ops', ops: [opOf({ type: 'member.remove', userId: 'u-1' }, { opId: uuid(1) }), opOf(body, { opId: uuid(2) })] });
      expect(r.ok, what).toBe(false);
      if (r.ok) continue;
      expect(r.error.code).toBe('invalid-message');
      expect(r.error.rejectedOps).toEqual([{ index: 1, opId: uuid(2), message: expect.stringMatching(/server/) }]);
      expect(r.error.issues[0]?.path).toEqual(['ops', 1, ...path]);
    }
  });
});

// ───────────── Suggestion.hiddenOps ─────────────

describe('Suggestion.hiddenOps', () => {
  it('is an optional positive integer; a projected copy may have no ops left', () => {
    expect(SuggestionSchema.parse(redacted)).toEqual(redacted);
    expect(SuggestionSchema.parse({ ...suggestion, hiddenOps: 1 })).toEqual({ ...suggestion, hiddenOps: 1 });
    for (const hiddenOps of [0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 2]) {
      expect(SuggestionSchema.safeParse({ ...redacted, hiddenOps }).success, String(hiddenOps)).toBe(false);
    }
  });

  it('is accepted from servers (projected ops and snapshots) and refused from clients at any depth', () => {
    const create: OpBody = { type: 'suggestion.create', suggestion: redacted };
    const restore: OpBody = { type: 'governance.restore', suggestions: [redacted] };
    const nested: OpBody = { type: 'batch', ops: [{ type: 'batch', ops: [restore] }] };
    const snap = sampleState();
    snap.suggestions = { s9: redacted };
    expect(server({ t: 'ops', ops: [seqOpOf(create, 1), seqOpOf(restore, 2), seqOpOf(nested, 3)] }).ok).toBe(true);
    expect(server({ t: 'snapshot', seq: 3, state: snap }).ok).toBe(true);

    const cases: [OpBody, (string | number)[]][] = [
      [create, ['suggestion', 'hiddenOps']],
      [restore, ['suggestions', 0, 'hiddenOps']],
      [nested, ['ops', 0, 'ops', 0, 'suggestions', 0, 'hiddenOps']],
    ];
    for (const [body, path] of cases) {
      const b = ClientOpBodySchema.safeParse(body);
      expect(b.success).toBe(false);
      if (!b.success) expect(b.error.issues.map((i) => i.path)).toEqual([path]);
      const r = client({ t: 'ops', ops: [opOf(body)] });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.rejectedOps?.[0]?.message).toMatch(/projected/);
    }
  });
});

// ───────────── Attribute.group ─────────────

describe('Attribute.group', () => {
  it('lists exactly core ATTRIBUTE_GROUPS', () => {
    expect([...ATTRIBUTE_GROUP_VALUES].sort()).toEqual([...ATTRIBUTE_GROUPS].sort());
  });

  it('accepts every attribute group and rejects the rest', () => {
    for (const group of ATTRIBUTE_GROUP_VALUES) expect(AttributeSchema.parse({ ...attribute, group })).toEqual({ ...attribute, group });
    for (const group of ['media', 'relationships', 'Names', '', null, 3]) {
      expect(AttributeSchema.safeParse({ ...attribute, group }).success, String(group)).toBe(false);
    }
  });

  it('can be patched and unset', () => {
    expect(UNSETTABLE_KEYS.attribute).toContain('group');
    expect(OpBodySchema.safeParse({ type: 'entity.patch', entity: 'attribute', id: 'a1', patch: { group: 'contact' } }).success).toBe(true);
    expect(OpBodySchema.safeParse({ type: 'entity.patch', entity: 'attribute', id: 'a1', patch: {}, unset: ['group'] }).success).toBe(true);
    expect(OpBodySchema.safeParse({ type: 'entity.patch', entity: 'attribute', id: 'a1', patch: { group: 'media' } }).success).toBe(false);
  });
});

// ───────────── ids ─────────────

/** Whether @ft/core accepts `id` as a record id (it refuses invalid ids with OpError 'invalid'). */
function coreAcceptsId(id: string): boolean {
  const s = emptyTree({ name: 'T' }, OWNER, NOW);
  try {
    applyOp(s, { type: 'entity.put', entity: 'person', value: { ...minimalPerson, id } }, { actor: OWNER, now: NOW });
    return true;
  } catch (e) {
    if (e instanceof OpError && e.code === 'invalid') return false;
    throw e;
  }
}

describe('IdSchema', () => {
  it('follows core id rule: 1 to 64 of [A-Za-z0-9_-], never "__proto__"', () => {
    for (const id of ['p1', 'A_b-9', '6f1c2a5e-8b7d-4c1e-9f3a-2b4c6d8e0a1b', 'x'.repeat(MAX_ID), '__proto', '___']) {
      expect(IdSchema.safeParse(id).success, id).toBe(true);
      expect(coreAcceptsId(id), id).toBe(true);
    }
    for (const id of ['a.b', 'legacy:42', 'x~y', '.', '..', '__proto__', '', 'x'.repeat(MAX_ID + 1), 'a b', 'é']) {
      expect(IdSchema.safeParse(id).success, id).toBe(false);
      expect(coreAcceptsId(id), id).toBe(false);
    }
  });

  it('agrees with core on arbitrary strings', () => {
    const ch = fc.constantFrom(...'aZ09_-.:~/ é'.split(''), '__proto__');
    const id = fc.oneof(fc.array(ch, { maxLength: 8 }).map((a) => a.join('')), fc.string({ maxLength: 70 }), fc.stringMatching(/^[A-Za-z0-9_-]{60,70}$/));
    fc.assert(
      fc.property(id, (s) => {
        expect(IdSchema.safeParse(s).success, JSON.stringify(s)).toBe(coreAcceptsId(s));
      }),
      { numRuns: 400 },
    );
  });
});

// ───────────── round trip of what core produces ─────────────

const ROUND_TRIP_VIEWERS = [OWNER, 'u-ed', 'u-co', 'u-vi'];

/** Parses `v` (after a JSON round trip) and expects the result to equal it field for field. */
function expectRoundTrip(v: unknown, what: string): void {
  const sent = wire(v);
  const r = OpBodySchema.safeParse(sent);
  expect(r.success, `${what}: ${r.success ? '' : JSON.stringify(r.error.issues.slice(0, 3))} ${JSON.stringify(v).slice(0, 300)}`).toBe(true);
  if (r.success) expect(r.data, what).toEqual(sent);
}

/** Every body nested in `b` (batch ops, suggestion ops), `b` included. */
function walk(b: OpBody): OpBody[] {
  const out: OpBody[] = [b];
  const sub: OpBody[] =
    b.type === 'batch'
      ? b.ops
      : b.type === 'suggestion.create'
        ? b.suggestion.ops
        : b.type === 'governance.restore'
          ? (b.suggestions ?? []).flatMap((s) => s.ops)
          : [];
  for (const s of sub) out.push(...walk(s));
  return out;
}

function suggestionsIn(b: OpBody): Suggestion[] {
  return walk(b).flatMap((x) => (x.type === 'suggestion.create' ? [x.suggestion] : x.type === 'governance.restore' ? (x.suggestions ?? []) : []));
}

/** A session that makes core produce every optional field of its inverses and projections. */
function roundTripScenario(): Array<{ body: OpBody; actor: string }> {
  const own = (body: OpBody) => ({ body, actor: OWNER });
  const person = (id: string, extra: object = {}): OpBody => ({
    type: 'entity.put',
    entity: 'person',
    value: { id, sex: 'unknown', living: 'living', createdBy: OWNER, createdAt: NOW, ...extra },
  });
  return [
    own(person('keep')),
    own(person('dup')),
    own(person('kid')),
    own(person('sec', { privacy: { attributes: 'admins' } })),
    own({ type: 'member.put', member: { userId: 'u-ed', role: 'editor', joinedAt: NOW } }),
    own({ type: 'member.put', member: { userId: 'u-co', role: 'contributor', joinedAt: NOW } }),
    own({ type: 'member.put', member: { userId: 'u-vi', role: 'viewer', joinedAt: NOW } }),
    own({ type: 'member.put', member: { userId: 'u-dup', role: 'viewer', joinedAt: NOW } }),
    // an approved claim sets the member's personId; merging moves both
    own({ type: 'claim.request', claim: { id: 'c1', personId: 'dup', userId: 'u-dup', status: 'pending', requestedAt: NOW } }),
    own({ type: 'claim.decide', id: 'c1', status: 'approved' }),
    // settings.patch / member.patch whose inverses must unset what they added
    own({ type: 'settings.patch', patch: { founderIds: ['dup'], referenceLocation: location } }),
    own({ type: 'member.patch', userId: 'u-ed', patch: { displayName: 'Ed' } }),
    own({ type: 'member.patch', userId: 'u-ed', patch: { role: 'editor' }, unset: ['displayName'] }),
    // attribute with a group; its delete reaches non-editors as delete + forget
    own({ type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'kid', key: 'custom.hobby', value: 'chess', sensitivity: 'normal', group: 'attributes' } }),
    own({ type: 'entity.patch', entity: 'attribute', id: 'a1', patch: { group: 'notes' } }),
    own({ type: 'entity.delete', entity: 'attribute', id: 'a1' }),
    // places follow the events that use them
    own({ type: 'entity.put', entity: 'place', value: { id: 'pl1', name: 'Pune' } }),
    own({ type: 'entity.put', entity: 'place', value: { id: 'pl2', name: 'Nashik' } }),
    own({ type: 'entity.put', entity: 'event', value: { id: 'e1', personId: 'kid', type: 'residence', placeId: 'pl1' } }),
    own({ type: 'entity.patch', entity: 'event', id: 'e1', patch: { placeId: 'pl2' } }),
    // delete + restore: the restore's inverse carries `at`
    own({ type: 'entity.put', entity: 'note', value: { id: 'no1', personId: 'kid', body: 'Hi', authorUserId: OWNER, createdAt: NOW } }),
    own({ type: 'entity.delete', entity: 'note', id: 'no1' }),
    own({ type: 'entity.restore', entity: 'note', id: 'no1' }),
    // a suggestion whose only op editors may not see
    {
      body: {
        type: 'suggestion.create',
        suggestion: {
          id: 's1',
          authorUserId: 'u-co',
          status: 'pending',
          createdAt: NOW,
          ops: [{ type: 'entity.put', entity: 'attribute', value: { id: 'a2', personId: 'sec', key: 'custom.x', value: 1, sensitivity: 'normal' } }],
        },
      },
      actor: 'u-co',
    },
    own({ type: 'suggestion.decide', id: 's1', status: 'rejected', comment: 'No' }),
    // merge: the unmerge inverse carries claims, members and founderIds
    own({ type: 'person.merge', keepId: 'keep', mergeId: 'dup' }),
    own({ type: 'batch', ops: [{ type: 'member.patch', userId: 'u-vi', patch: { displayName: 'Vi' } }, { type: 'entity.delete', entity: 'note', id: 'no1' }] }),
  ];
}

describe('every op shape core produces round-trips through the wire', () => {
  it('bodies, inverses, undo projections, per-viewer projections (with `before`) and snapshots', () => {
    let state: TreeState = emptyTree({ name: 'Round trip' }, OWNER, NOW, 'Owner');
    const seen: OpBody[] = [];
    const projected: OpBody[] = [];
    let now = NOW;
    for (const [i, { body, actor }] of roundTripScenario().entries()) {
      const what = `#${i} ${body.type}`;
      expectRoundTrip(body, what);
      now += 1000;
      const before = state;
      const { state: after, inverse } = applyOp(before, body, { actor, now });
      seen.push(body, ...inverse);
      for (const inv of inverse) expectRoundTrip(inv, `${what} inverse`);
      const undoBody: OpBody = { type: 'batch', ops: inverse };
      const undone = applyOp(after, undoBody, { actor: OWNER, now }).state;
      for (const viewer of ROUND_TRIP_VIEWERS) {
        const p = projectOp(body, after, viewer, TODAY, before);
        if (p) {
          expectRoundTrip(p, `${what} projected for ${viewer}`);
          projected.push(p);
        }
        const pu = projectOp(undoBody, undone, viewer, TODAY, after);
        if (pu) {
          expectRoundTrip(pu, `${what} undo projected for ${viewer}`);
          projected.push(pu);
        }
        const snap = wire(projectState(after, viewer, TODAY));
        const r = TreeStateSchema.safeParse(snap);
        expect(r.success, `${what} snapshot for ${viewer}`).toBe(true);
        if (r.success) expect(r.data).toEqual(snap);
      }
      state = after;
    }
    const all = [...seen, ...projected].flatMap(walk);
    // The shapes the task names, each produced by core at least once.
    expect(all.some((b) => b.type === 'entity.delete' && b.at !== undefined), 'entity.delete with at').toBe(true);
    expect(
      all.some((b) => b.type === 'person.unmerge' && !!b.claims?.length && !!b.members?.length && !!b.founderIds?.length),
      'person.unmerge with claims, members and founderIds',
    ).toBe(true);
    expect(all.some((b) => b.type === 'settings.patch' && b.unset?.includes('founderIds') && b.unset.includes('referenceLocation')), 'settings.patch unset').toBe(true);
    // core's inverse of member.patch is a governance.restore; the unset form comes from clients and is forwarded.
    expect(projected.some((b) => b.type === 'member.patch' && b.unset?.includes('displayName')), 'projected member.patch unset').toBe(true);
    expect(all.some((b) => b.type === 'entity.put' && b.entity === 'attribute' && b.value.group !== undefined), 'attribute with group').toBe(true);
    // Projection-only shapes.
    const batches = projected.filter((b) => b.type === 'batch');
    expect(batches.some((b) => walk(b).some((x) => x.type === 'entity.forget' && x.entity === 'attribute')), 'delete + forget batch').toBe(true);
    expect(batches.some((b) => walk(b).some((x) => x.type === 'entity.forget' && x.entity === 'place')), 'place forget').toBe(true);
    expect(batches.some((b) => b.type === 'batch' && b.ops[0]?.type === 'entity.put' && b.ops[0].entity === 'place'), 'place put companion first').toBe(true);
    expect(projected.flatMap(suggestionsIn).some((s) => s.hiddenOps === 1 && s.ops.length === 0), 'suggestion with hiddenOps').toBe(true);
  });
});
