import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  applyOp,
  emptyTree,
  OpError,
  projectOp,
  projectState,
  type Audience,
  type EntityKind,
  type LifeEvent,
  type Name,
  type OpBody,
  type Person,
  type TreeState,
  type Union,
} from '@ft/core';
import type { DateParts, FamilyDate } from '@ft/dates';
import {
  buildPath,
  clipText,
  DatePartsSchema,
  ENTITY_KINDS,
  ENTITY_SCHEMAS,
  exceedsBytes,
  FamilyDateSchema,
  jsonDepth,
  LifeEventSchema,
  matchPath,
  MAX_OP_DEPTH,
  NameSchema,
  OpBodySchema,
  OpSchema,
  parseClientMessage,
  parseServerMessage,
  ClientOpSchema,
  PersonSchema,
  TreeStateSchema,
  UnionSchema,
  utf8ByteLength,
} from '../src/index';
import { allBodies, ENTITY_FIXTURES, HLC, NOW, OP_ID, OWNER, wire } from './fixtures';

// ───────────── arbitraries for valid records ─────────────

const idArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/).filter((s) => s !== '__proto__');
const millisArb = fc.integer({ min: 0, max: 4_102_444_800_000 });
const textArb = fc.string({ maxLength: 40 });
const yearArb = fc.integer({ min: -9999, max: 9999 });

const audienceArb: fc.Arbitrary<Audience> = fc.oneof(
  fc.constantFrom<Audience>('members', 'editors', 'admins', 'self'),
  fc.record({ only: fc.array(idArb, { maxLength: 3 }) }),
);

const datePartsArb: fc.Arbitrary<DateParts> = fc.oneof(
  fc.record(
    { calendar: fc.constant('gregorian' as const), year: yearArb, month: fc.integer({ min: 1, max: 12 }), day: fc.integer({ min: 1, max: 31 }) },
    { requiredKeys: ['calendar'] },
  ),
  fc.record(
    {
      calendar: fc.constantFrom('hindu-amanta' as const, 'hindu-purnimanta' as const),
      year: yearArb,
      masa: fc.constantFrom('chaitra' as const, 'shravana' as const, 'bhadrapada' as const, 'phalguna' as const),
      adhik: fc.boolean(),
      paksha: fc.constantFrom('shukla' as const, 'krishna' as const),
      tithi: fc.integer({ min: 1, max: 15 }),
    },
    { requiredKeys: ['calendar'] },
  ),
  fc.record(
    {
      calendar: fc.constantFrom('chinese-lunar' as const, 'korean-lunar' as const, 'vietnamese-lunar' as const),
      year: yearArb,
      month: fc.integer({ min: 1, max: 12 }),
      leapMonth: fc.boolean(),
      day: fc.integer({ min: 1, max: 30 }),
    },
    { requiredKeys: ['calendar'] },
  ),
  fc.record(
    {
      calendar: fc.constantFrom('hijri' as const, 'hebrew' as const, 'bikram-sambat' as const, 'bangla' as const),
      year: yearArb,
      month: fc.integer({ min: 1, max: 13 }),
      day: fc.integer({ min: 1, max: 32 }),
    },
    { requiredKeys: ['calendar'] },
  ),
);

const familyDateArb: fc.Arbitrary<FamilyDate> = fc.record(
  {
    parts: datePartsArb,
    qualifier: fc.constantFrom('exact' as const, 'about' as const, 'before' as const, 'after' as const, 'calculated' as const, 'estimated' as const),
    rangeEnd: datePartsArb,
    original: textArb,
    approx: fc.record({ year: yearArb, month: fc.integer({ min: 1, max: 12 }), day: fc.integer({ min: 1, max: 31 }) }, { requiredKeys: ['year'] }),
  },
  { requiredKeys: ['parts'] },
);

const personArb: fc.Arbitrary<Person> = fc.record(
  {
    id: idArb,
    sex: fc.constantFrom('female' as const, 'male' as const, 'other' as const, 'unknown' as const),
    living: fc.constantFrom('living' as const, 'deceased' as const, 'unknown' as const),
    placeholder: fc.boolean(),
    claimedBy: idArb,
    managedBy: fc.uniqueArray(idArb, { maxLength: 3 }),
    privacy: fc.dictionary(fc.constantFrom('names', 'dates', 'contact', 'special', 'media'), audienceArb, { maxKeys: 3 }),
    createdBy: fc.string({ maxLength: 64 }),
    createdAt: millisArb,
    deletedAt: millisArb,
  },
  { requiredKeys: ['id', 'sex', 'living', 'createdBy', 'createdAt'] },
);

const nameArb: fc.Arbitrary<Name> = fc.record(
  {
    id: idArb,
    personId: idArb,
    kind: fc.constantFrom('birth' as const, 'married' as const, 'alias' as const, 'religious' as const, 'nickname' as const),
    script: fc.constantFrom('Latn', 'Deva', 'Arab', 'Hang', 'Gujr'),
    parts: fc.array(fc.record({ type: fc.constantFrom('given' as const, 'surname' as const, 'nasab' as const, 'generation' as const), value: textArb }), { maxLength: 4 }),
    primary: fc.boolean(),
    variantOf: idArb,
  },
  { requiredKeys: ['id', 'personId', 'kind', 'script', 'parts', 'primary'] },
);

const unionArb: fc.Arbitrary<Union> = fc.record(
  {
    id: idArb,
    partners: fc.tuple(idArb, idArb),
    kind: fc.constantFrom('marriage' as const, 'partnership' as const, 'engagement' as const, 'unknown' as const),
    status: fc.constantFrom('current' as const, 'divorced' as const, 'widowed' as const, 'ended' as const),
    start: familyDateArb,
    end: familyDateArb,
    order: fc.dictionary(idArb, fc.integer({ min: 1, max: 9 }), { maxKeys: 2 }),
  },
  { requiredKeys: ['id', 'partners', 'kind', 'status'] },
);

const eventArb: fc.Arbitrary<LifeEvent> = fc.record(
  {
    id: idArb,
    personId: idArb,
    type: fc.constantFrom('birth' as const, 'death' as const, 'custom' as const, 'thread-ceremony' as const),
    customType: textArb,
    date: familyDateArb,
    placeId: idArb,
    description: textArb,
    observeBy: fc.constantFrom('gregorian' as const, 'hindu' as const, 'hijri' as const),
    observedParts: datePartsArb,
  },
  { requiredKeys: ['id', 'type'] },
);

describe('valid records always parse unchanged', () => {
  const cases = [
    ['DateParts', DatePartsSchema, datePartsArb],
    ['FamilyDate', FamilyDateSchema, familyDateArb],
    ['Person', PersonSchema, personArb],
    ['Name', NameSchema, nameArb],
    ['Union', UnionSchema, unionArb],
    ['LifeEvent', LifeEventSchema, eventArb],
  ] as const;
  for (const [label, schema, arb] of cases) {
    it(label, () => {
      fc.assert(
        fc.property(arb as fc.Arbitrary<unknown>, (v) => {
          const sent = wire(v);
          const r = schema.safeParse(sent);
          expect(r.success, r.success ? '' : JSON.stringify(r.error.issues)).toBe(true);
          if (r.success) expect(r.data).toEqual(sent);
        }),
        { numRuns: 200 },
      );
    });
  }

  it('records wrapped in entity.put bodies parse too', () => {
    fc.assert(
      fc.property(personArb, nameArb, unionArb, eventArb, (p, n, u, e) => {
        const bodies = [
          { type: 'entity.put', entity: 'person', value: p },
          { type: 'entity.put', entity: 'name', value: n },
          { type: 'entity.put', entity: 'union', value: u },
          { type: 'entity.put', entity: 'event', value: e },
        ];
        expect(OpBodySchema.safeParse(wire({ type: 'batch', ops: bodies })).success).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});

describe('strictness', () => {
  it('adding any unknown key to any entity is rejected', () => {
    fc.assert(
      fc.property(fc.constantFrom(...ENTITY_KINDS), fc.string({ minLength: 1, maxLength: 12 }), (kind, key) => {
        const schema = ENTITY_SCHEMAS[kind];
        fc.pre(!Object.prototype.hasOwnProperty.call(schema.shape, key));
        const value = JSON.parse(JSON.stringify(ENTITY_FIXTURES[kind])) as Record<string, unknown>;
        Object.defineProperty(value, key, { value: 1, enumerable: true, writable: true, configurable: true });
        expect(schema.safeParse(value).success).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it('replacing any field with a structurally impossible value is rejected', () => {
    fc.assert(
      fc.property(fc.constantFrom(...ENTITY_KINDS), fc.nat(), (kind, n) => {
        const fixture = ENTITY_FIXTURES[kind] as unknown as Record<string, unknown>;
        const keys = Object.keys(fixture);
        const key = keys[n % keys.length]!;
        // `{ "": [] }` is neither a string, number, boolean, array, audience, scope nor a valid record (empty key).
        expect(ENTITY_SCHEMAS[kind].safeParse({ ...fixture, [key]: { '': [] } }).success, `${kind}.${key}`).toBe(false);
      }),
      { numRuns: 300 },
    );
  });
});

// ───────────── nesting ─────────────

type Tree = { leaf: OpBody } | { batch: Tree[] };
const leafBodies = allBodies().filter((b) => b.type !== 'batch' && b.type !== 'suggestion.create' && b.type !== 'governance.restore');

const treeArb = fc.letrec<{ tree: Tree }>((tie) => ({
  tree: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.record({ leaf: fc.constantFrom(...leafBodies) }),
    fc.record({ batch: fc.array(tie('tree'), { maxLength: 3 }) }),
  ),
})).tree;

function toBody(t: Tree): unknown {
  return 'leaf' in t ? t.leaf : { type: 'batch', ops: t.batch.map(toBody) };
}
/** Number of nested `ops` arrays above the deepest body. */
function depthOf(t: Tree): number {
  if ('leaf' in t) return 0;
  return t.batch.length === 0 ? 0 : 1 + Math.max(...t.batch.map(depthOf));
}
function wrap(t: Tree, n: number): Tree {
  let out = t;
  for (let i = 0; i < n; i++) out = { batch: [out] };
  return out;
}

describe('nested batches', () => {
  it(`parse exactly when nested at most ${MAX_OP_DEPTH} deep`, () => {
    fc.assert(
      fc.property(treeArb, fc.integer({ min: 0, max: MAX_OP_DEPTH + 3 }), (t, extra) => {
        const tree = wrap(t, extra);
        expect(OpBodySchema.safeParse(wire(toBody(tree))).success).toBe(depthOf(tree) <= MAX_OP_DEPTH);
      }),
      { numRuns: 300 },
    );
  });

  it('an op parses inside an ops message exactly when it parses on its own (per direction)', () => {
    let serverOnly = 0;
    fc.assert(
      fc.property(treeArb, fc.integer({ min: 0, max: MAX_OP_DEPTH + 2 }), (t, extra) => {
        const op = { ...(toBody(wrap(t, extra)) as object), opId: OP_ID, actor: OWNER, hlc: HLC };
        const alone = OpSchema.safeParse(wire(op)).success;
        const aloneFromClient = ClientOpSchema.safeParse(wire(op)).success;
        if (alone && !aloneFromClient) serverOnly++;
        expect(parseClientMessage(JSON.stringify({ t: 'ops', ops: [op] })).ok).toBe(aloneFromClient);
        expect(parseServerMessage(JSON.stringify({ t: 'ops', ops: [{ ...op, seq: 1 }] })).ok).toBe(alone);
      }),
      { numRuns: 200 },
    );
    // Some trees hold an entity.forget somewhere: valid from servers, refused from clients.
    expect(serverOnly).toBeGreaterThan(0);
  });
});

// ───────────── helpers ─────────────

const anyUnitString = fc.string({ unit: fc.integer({ min: 0, max: 0xffff }).map((c) => String.fromCharCode(c)), maxLength: 50 });

describe('byte and depth helpers', () => {
  it('utf8ByteLength equals TextEncoder output length for any UTF-16 string', () => {
    const enc = new TextEncoder();
    fc.assert(
      fc.property(fc.oneof(anyUnitString, fc.string({ unit: 'grapheme', maxLength: 30 })), (s) => {
        expect(utf8ByteLength(s)).toBe(enc.encode(s).length);
      }),
      { numRuns: 500 },
    );
  });

  it('exceedsBytes(s, max) ⇔ utf8ByteLength(s) > max', () => {
    fc.assert(
      fc.property(anyUnitString, fc.nat({ max: 200 }), (s, max) => {
        expect(exceedsBytes(s, max)).toBe(utf8ByteLength(s) > max);
      }),
      { numRuns: 500 },
    );
  });

  it('clipText keeps short strings, otherwise returns a prefix plus "…" within the limit and never splits a surrogate pair', () => {
    fc.assert(
      fc.property(fc.oneof(anyUnitString, fc.string({ unit: 'grapheme', maxLength: 30 })), fc.nat({ max: 60 }), (s, max) => {
        const out = clipText(s, max);
        expect(out.length).toBeLessThanOrEqual(max);
        if (s.length <= max || max === 0) {
          expect(out).toBe(s.length <= max ? s : '');
          return;
        }
        expect(out.endsWith('…')).toBe(true);
        const kept = out.slice(0, -1);
        expect(s.startsWith(kept)).toBe(true);
        expect(kept.length).toBeGreaterThanOrEqual(max - 2);
        // The kept part ends on a whole code point whenever the source did there.
        const lastUnit = kept.charCodeAt(kept.length - 1);
        if (kept.length > 0 && lastUnit >= 0xd800 && lastUnit <= 0xdbff) {
          expect(s.charCodeAt(kept.length)).not.toSatisfy((c: number) => c >= 0xdc00 && c <= 0xdfff);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('jsonDepth matches a recursive definition', () => {
    const depth = (v: unknown): number =>
      typeof v !== 'object' || v === null ? 0 : 1 + Math.max(0, ...(Array.isArray(v) ? v : Object.values(v)).map(depth));
    fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 6 }), (v) => {
        expect(jsonDepth(v)).toBe(depth(v));
      }),
      { numRuns: 300 },
    );
  });

  it('message parsers never throw and never accept junk as a valid message', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json(), anyUnitString), (raw) => {
        const c = parseClientMessage(raw);
        const s = parseServerMessage(raw);
        if (c.ok) expect(['hello', 'ops', 'undo', 'ping']).toContain(c.msg.t);
        if (s.ok) expect(s.msg.t).toBe('pong');
      }),
      { numRuns: 500 },
    );
  });

  it('buildPath and matchPath round-trip any parameter value through URL normalisation', () => {
    const segment = fc.oneof(fc.string({ minLength: 1 }), fc.constantFrom('.', '..', '...', '%2e', '.%2E', 'a/../b'));
    fc.assert(
      fc.property(segment, segment, (id, mediaId) => {
        const pattern = '/trees/:id/media/:mediaId/url';
        if ([id, mediaId].some((v) => v === '.' || v === '..')) {
          expect(() => buildPath(pattern, { id, mediaId })).toThrow();
          return;
        }
        // What a browser or Worker actually sends: the path after WHATWG URL parsing.
        const sent = new URL(buildPath(pattern, { id, mediaId }), 'https://app.example').pathname;
        expect(matchPath(pattern, sent)).toEqual({ id, mediaId });
      }),
      { numRuns: 300 },
    );
  });
});

// ───────────── random core sessions ─────────────

const P = ['p0', 'p1', 'p2', 'p3', 'p4'];
const pid = fc.constantFrom(...P);
const small = (prefix: string) => fc.integer({ min: 0, max: 3 }).map((i) => `${prefix}${i}`);
const sexArb = fc.constantFrom('female' as const, 'male' as const, 'unknown' as const);

const coreBodyArb: fc.Arbitrary<OpBody> = fc.oneof(
  fc.record({ id: pid, sex: sexArb, placeholder: fc.boolean() }).map(
    ({ id, sex, placeholder }) =>
      ({ type: 'entity.put', entity: 'person', value: { id, sex, living: 'living', createdBy: OWNER, createdAt: NOW, ...(placeholder ? { placeholder } : {}) } }) as OpBody,
  ),
  fc.record({ id: small('n'), personId: pid, given: fc.string({ maxLength: 8 }) }).map(
    ({ id, personId, given }) =>
      ({ type: 'entity.put', entity: 'name', value: { id, personId, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: given }], primary: false } }) as OpBody,
  ),
  fc.record({ id: small('l'), childId: pid, parentId: pid, kind: fc.constantFrom('birth' as const, 'adoptive' as const), rank: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }) }).map(
    ({ id, childId, parentId, kind, rank }) =>
      ({ type: 'entity.put', entity: 'parentLink', value: { id, childId, parentId, kind, ...(rank !== undefined ? { siblingRank: rank } : {}) } }) as OpBody,
  ),
  fc.record({ id: small('u'), a: pid, b: pid }).map(
    ({ id, a, b }) => ({ type: 'entity.put', entity: 'union', value: { id, partners: [a, b], kind: 'marriage', status: 'current' } }) as OpBody,
  ),
  fc.record({ id: small('e'), personId: pid, date: familyDateArb }).map(
    ({ id, personId, date }) => ({ type: 'entity.put', entity: 'event', value: { id, personId, type: 'birth', date } }) as OpBody,
  ),
  fc.record({ id: pid, living: fc.constantFrom('living' as const, 'deceased' as const) }).map(
    ({ id, living }) => ({ type: 'entity.patch', entity: 'person', id, patch: { living } }) as OpBody,
  ),
  pid.map((id) => ({ type: 'entity.patch', entity: 'person', id, patch: {}, unset: ['placeholder'] }) as OpBody),
  fc.record({ entity: fc.constantFrom<EntityKind>('person', 'name', 'parentLink', 'union', 'event'), n: fc.integer({ min: 0, max: 4 }) }).chain(({ entity, n }) =>
    fc.constantFrom('entity.delete' as const, 'entity.restore' as const).map((type) => {
      const id = entity === 'person' ? `p${n}` : `${{ name: 'n', parentLink: 'l', union: 'u', event: 'e' }[entity as 'name']}${n % 4}`;
      return { type, entity, id } as OpBody;
    }),
  ),
  fc.record({ parentId: pid, childIds: fc.uniqueArray(pid, { maxLength: 3 }) }).map((b) => ({ type: 'siblings.reorder', ...b }) as OpBody),
  fc.record({ keepId: pid, mergeId: pid }).map((b) => ({ type: 'person.merge', ...b }) as OpBody),
);

const sessionArb = fc.array(fc.oneof({ weight: 5, arbitrary: coreBodyArb }, { weight: 1, arbitrary: fc.array(coreBodyArb, { minLength: 1, maxLength: 3 }).map((ops) => ({ type: 'batch', ops }) as OpBody) }), {
  minLength: 1,
  maxLength: 30,
});

/** A tree with p0…p4 already present, so most random ops have something to act on. */
function seeded(): TreeState {
  let s = emptyTree({ name: 'Random' }, OWNER, NOW, 'Owner');
  for (const id of P) {
    s = applyOp(s, { type: 'entity.put', entity: 'person', value: { id, sex: 'unknown', living: 'living', createdBy: OWNER, createdAt: NOW } }, { actor: OWNER, now: NOW }).state;
  }
  return s;
}

function wireValid(schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown): boolean {
  return schema.safeParse(wire(v)).success;
}

describe('random core sessions', () => {
  it('every applied body, inverse, state and projection is valid on the wire', () => {
    const TODAY = { year: 2026, month: 12, day: 19 };
    let applied = 0;
    fc.assert(
      fc.property(sessionArb, (bodies) => {
        let state: TreeState = seeded();
        let now = NOW;
        for (const body of bodies) {
          expect(wireValid(OpBodySchema, body), JSON.stringify(body)).toBe(true);
          now += 1;
          let result;
          try {
            result = applyOp(state, body, { actor: OWNER, now });
          } catch (e) {
            if (e instanceof OpError) continue;
            throw e;
          }
          applied++;
          state = result.state;
          for (const inv of result.inverse) expect(wireValid(OpBodySchema, inv), JSON.stringify(inv)).toBe(true);
          const projected = projectOp(body, state, OWNER, TODAY);
          if (projected) expect(wireValid(OpBodySchema, projected)).toBe(true);
        }
        expect(wireValid(TreeStateSchema, state)).toBe(true);
        expect(wireValid(TreeStateSchema, projectState(state, OWNER, TODAY))).toBe(true);
      }),
      { numRuns: 150 },
    );
    // Guard against a generator that only produces ops core rejects.
    expect(applied).toBeGreaterThan(300);
  });
});
