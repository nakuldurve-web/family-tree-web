import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { DEFAULT_PRIVACY, emptyTree, type EntityKind } from '@ft/core';
import {
  AudienceSchema,
  ClaimSchema,
  ENTITY_KINDS,
  ENTITY_SCHEMAS,
  IdSchema,
  LOCKED_PATCH_KEYS,
  MAX_ID,
  MAX_NAME,
  MAX_STRING,
  MemberSchema,
  OPTIONAL_SETTINGS_KEYS,
  PrivacyDefaultsSchema,
  SuggestionSchema,
  TreeSettingsSchema,
  TreeStateSchema,
  UNSETTABLE_KEYS,
} from '../src/index';
import {
  claim,
  clone,
  ENTITY_FIXTURES,
  familyTermOverride,
  personTermOverride,
  member,
  minimalPerson,
  sampleState,
  settings,
  suggestion,
  unionEvent,
  wire,
  NOW,
  OWNER,
} from './fixtures';

function issuesOf(schema: z.ZodTypeAny, v: unknown): z.ZodIssue[] {
  const r = schema.safeParse(v);
  return r.success ? [] : r.error.issues;
}

/** Returns a copy of `rec` with `key` set to `value`. */
function withField(rec: object, key: string, value: unknown): Record<string, unknown> {
  return { ...rec, [key]: value };
}

describe('IdSchema', () => {
  it('accepts ids of [A-Za-z0-9_-] up to 64 characters (core id rule)', () => {
    for (const id of ['p1', 'u-owner', '6f1c2a5e-8b7d-4c1e-9f3a-2b4c6d8e0a1b', 'legacy_42', 'A-b_C', 'x'.repeat(MAX_ID)]) {
      expect(IdSchema.safeParse(id).success, id).toBe(true);
    }
  });

  it('rejects empty, long, unsafe and prototype-polluting ids', () => {
    // Protocol 1 also accepted '.', ':' and '~'; core refuses them, so protocol 2 does too.
    for (const id of ['', 'x'.repeat(MAX_ID + 1), 'a/b', 'a b', 'a?b', 'a#b', 'a%2F', '__proto__', '.', '..', 'é', 'legacy:42', 'a.b', 'x~y', 7, null]) {
      expect(IdSchema.safeParse(id).success, String(id)).toBe(false);
    }
  });
});

describe('entity schemas', () => {
  for (const kind of ENTITY_KINDS) {
    const schema = ENTITY_SCHEMAS[kind];
    const fixture = ENTITY_FIXTURES[kind];

    describe(kind, () => {
      it('accepts the fixture unchanged, also after a JSON round trip', () => {
        expect(schema.parse(fixture)).toEqual(fixture);
        expect(schema.parse(wire(fixture))).toEqual(fixture);
      });

      it('accepts a soft-deleted record', () => {
        expect(schema.safeParse({ ...fixture, deletedAt: NOW }).success).toBe(true);
      });

      it('rejects unknown keys', () => {
        const issues = issuesOf(schema, withField(fixture, 'surprise', 1));
        expect(issues.map((i) => i.code)).toContain('unrecognized_keys');
      });

      it('rejects a missing value for every required key', () => {
        const required = Object.entries(schema.shape)
          .filter(([, s]) => !(s as z.ZodTypeAny).isOptional())
          .map(([k]) => k);
        expect(required).toContain('id');
        for (const k of required) {
          const copy: Record<string, unknown> = { ...fixture };
          delete copy[k];
          const issues = issuesOf(schema, copy);
          expect(issues.length, `${kind}.${k}`).toBeGreaterThan(0);
          expect(issues[0]?.path).toEqual([k]);
        }
      });

      it('rejects an invalid id', () => {
        expect(schema.safeParse({ ...fixture, id: 'has space' }).success).toBe(false);
        expect(schema.safeParse({ ...fixture, id: 'x'.repeat(MAX_ID + 1) }).success).toBe(false);
      });

      it('rejects non-integer, negative or non-finite timestamps', () => {
        for (const v of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2024-01-01']) {
          expect(schema.safeParse({ ...fixture, deletedAt: v }).success, String(v)).toBe(false);
        }
      });

      it('lists locked keys that exist on the record and unsettable keys that are optional', () => {
        const keys = Object.keys(schema.shape);
        for (const k of LOCKED_PATCH_KEYS[kind]) expect(keys).toContain(k);
        for (const k of UNSETTABLE_KEYS[kind]) {
          expect((schema.shape as Record<string, z.ZodTypeAny>)[k]?.isOptional()).toBe(true);
          expect(LOCKED_PATCH_KEYS[kind]).not.toContain(k);
        }
      });
    });
  }

  const cases: Array<[EntityKind, string, unknown]> = [
    ['person', 'sex', 'f'],
    ['person', 'living', true],
    ['person', 'managedBy', ['p2', 'p2']],
    ['person', 'privacy', { phone: 'self' }],
    ['person', 'privacy', { contact: 'nobody' }],
    ['person', 'createdBy', 'x'.repeat(MAX_ID + 1)],
    ['name', 'script', 'deva'],
    ['name', 'script', 'Latin'],
    ['name', 'parts', [{ type: 'firstname', value: 'A' }]],
    ['name', 'parts', [{ type: 'given', value: 'A', lang: 'en' }]],
    ['name', 'parts', [{ type: 'given', value: 'x'.repeat(MAX_STRING + 1) }]],
    ['name', 'primary', 'yes'],
    ['parentLink', 'kind', 'biological'],
    ['parentLink', 'siblingRank', 0],
    ['parentLink', 'siblingRank', 1.5],
    ['union', 'partners', ['p1']],
    ['union', 'partners', ['p1', 'p2', 'p3']],
    ['union', 'status', 'married'],
    ['union', 'order', { p2: 0 }],
    ['union', 'order', { 'bad id': 1 }],
    ['union', 'start', { parts: { calendar: 'gregorian', month: 13 } }],
    ['tie', 'kind', 'friend'],
    ['tie', 'occasion', 'x'.repeat(MAX_STRING + 1)],
    ['event', 'type', 'baptism'],
    ['event', 'observeBy', 'lunar'],
    ['event', 'observedParts', { calendar: 'gregorian', tithi: 3 }],
    ['attribute', 'key', ''],
    ['attribute', 'value', { nested: true }],
    ['attribute', 'value', [1]],
    ['attribute', 'value', Number.NaN],
    ['attribute', 'value', undefined],
    ['attribute', 'sensitivity', 'secret'],
    ['attribute', 'consent', { grantedBy: 'u-1' }],
    ['attribute', 'consent', { grantedBy: 'u-1', at: NOW, ip: '1.2.3.4' }],
    ['place', 'names', { devanagari: 'पुणे' }],
    ['place', 'location', { lat: 100, lng: 0, tz: 'UTC' }],
    ['media', 'kind', 'image'],
    ['media', 'mime', 'jpeg'],
    ['media', 'mime', 'image/jpeg; charset=binary'],
    ['media', 'bytes', -1],
    ['media', 'bytes', 1.5],
    ['media', 'personIds', ['p1', 'p1']],
    ['media', 'storageKey', ''],
    ['media', 'audience', { only: 'p1' }],
    ['media', 'audience', { only: ['p1'], also: [] }],
    ['media', 'audience', 'everyone'],
    ['note', 'body', 'x'.repeat(MAX_STRING + 1)],
    ['note', 'body', 42],
    ['termOverride', 'scope', 'user'],
    ['termOverride', 'scope', { userId: 'u-1', variant: 'x' }],
    ['termOverride', 'path', 'x'.repeat(300)],
  ];
  it.each(cases)('rejects %s.%s = %j', (kind, key, value) => {
    expect(ENTITY_SCHEMAS[kind].safeParse(withField(ENTITY_FIXTURES[kind], key, value)).success).toBe(false);
  });

  it('derives the unsettable keys from the optional fields', () => {
    expect([...UNSETTABLE_KEYS.person].sort()).toEqual(['managedBy', 'placeholder', 'privacy']);
    expect([...UNSETTABLE_KEYS.event].sort()).toEqual(['customType', 'date', 'description', 'observeBy', 'observedParts', 'personId', 'placeId', 'unionId']);
    expect(UNSETTABLE_KEYS.termOverride).toEqual([]);
    expect([...UNSETTABLE_KEYS.attribute].sort()).toEqual(['consent', 'group']);
  });

  it('accepts minimal records and alternative shapes', () => {
    expect(ENTITY_SCHEMAS.person.safeParse(minimalPerson).success).toBe(true);
    expect(ENTITY_SCHEMAS.event.safeParse(unionEvent).success).toBe(true);
    expect(ENTITY_SCHEMAS.termOverride.safeParse(familyTermOverride).success).toBe(true);
    expect(ENTITY_SCHEMAS.termOverride.safeParse(personTermOverride).success).toBe(true);
    expect(LOCKED_PATCH_KEYS.termOverride).toContain('personId');
    for (const value of ['x', 0, -3.5, true, null]) {
      expect(ENTITY_SCHEMAS.attribute.safeParse({ ...ENTITY_FIXTURES.attribute, value }).success).toBe(true);
    }
    expect(ENTITY_SCHEMAS.name.safeParse({ ...ENTITY_FIXTURES.name, parts: [] }).success).toBe(true);
    expect(ENTITY_SCHEMAS.person.safeParse({ ...minimalPerson, createdBy: '' }).success).toBe(true);
    expect(ENTITY_SCHEMAS.media.safeParse({ ...ENTITY_FIXTURES.media, mime: 'image/gif' }).success).toBe(true);
  });

  it('rejects non-objects', () => {
    for (const v of [null, undefined, 'p1', 1, [], [ENTITY_FIXTURES.person]]) {
      expect(ENTITY_SCHEMAS.person.safeParse(v).success).toBe(false);
    }
  });
});

describe('Audience and privacy defaults', () => {
  it('accepts every audience form', () => {
    for (const a of ['members', 'editors', 'admins', 'self', { only: [] }, { only: ['p1', 'p2'] }]) {
      expect(AudienceSchema.safeParse(a).success).toBe(true);
    }
  });

  it('accepts core DEFAULT_PRIVACY and rejects incomplete or extended tables', () => {
    expect(PrivacyDefaultsSchema.parse(clone(DEFAULT_PRIVACY))).toEqual(DEFAULT_PRIVACY);
    const missing = clone(DEFAULT_PRIVACY) as unknown as Record<string, Record<string, unknown>>;
    delete missing.minor?.media;
    expect(PrivacyDefaultsSchema.safeParse(missing).success).toBe(false);
    const extraGroup = clone(DEFAULT_PRIVACY) as unknown as Record<string, Record<string, unknown>>;
    if (extraGroup.minor) extraGroup.minor.phone = 'self';
    expect(PrivacyDefaultsSchema.safeParse(extraGroup).success).toBe(false);
    expect(PrivacyDefaultsSchema.safeParse({ ...clone(DEFAULT_PRIVACY), elderly: clone(DEFAULT_PRIVACY.minor) }).success).toBe(false);
  });
});

describe('governance records', () => {
  it('accept the fixtures', () => {
    expect(MemberSchema.parse(member)).toEqual(member);
    expect(ClaimSchema.parse(claim)).toEqual(claim);
    expect(SuggestionSchema.parse(wire(suggestion))).toEqual(suggestion);
    expect(MemberSchema.safeParse({ userId: OWNER, role: 'owner', joinedAt: NOW }).success).toBe(true);
  });

  it('reject bad values', () => {
    expect(MemberSchema.safeParse({ ...member, role: 'superuser' }).success).toBe(false);
    expect(MemberSchema.safeParse({ ...member, displayName: 'x'.repeat(MAX_NAME + 1) }).success).toBe(false);
    expect(MemberSchema.safeParse({ ...member, id: 'u-1' }).success).toBe(false);
    expect(ClaimSchema.safeParse({ ...claim, status: 'accepted' }).success).toBe(false);
    expect(ClaimSchema.safeParse({ ...claim, inviteCode: 'abc' }).success).toBe(false);
    expect(ClaimSchema.safeParse({ ...claim, inviteCode: 'has space1' }).success).toBe(false);
    expect(SuggestionSchema.safeParse({ ...suggestion, status: 'merged' }).success).toBe(false);
  });

  it('report the path of an invalid op inside a suggestion', () => {
    const bad = { ...suggestion, ops: [suggestion.ops[0], { type: 'entity.put', entity: 'person', value: { ...minimalPerson, sex: 'x' } }] };
    const issues = issuesOf(SuggestionSchema, bad);
    expect(issues[0]?.path).toEqual(['ops', 1, 'value', 'sex']);
  });
});

describe('TreeSettingsSchema', () => {
  it('accepts full and minimal settings', () => {
    expect(TreeSettingsSchema.parse(wire(settings))).toEqual(settings);
    const minimal = emptyTree({ name: 'T' }, OWNER, NOW).settings;
    expect(TreeSettingsSchema.parse(minimal)).toEqual(minimal);
  });

  it('rejects bad values', () => {
    expect(TreeSettingsSchema.safeParse({ ...settings, minorAge: 151 }).success).toBe(false);
    expect(TreeSettingsSchema.safeParse({ ...settings, minorAge: -1 }).success).toBe(false);
    expect(TreeSettingsSchema.safeParse({ ...settings, founderIds: ['p1', 'p1'] }).success).toBe(false);
    expect(TreeSettingsSchema.safeParse({ ...settings, packs: 'india' }).success).toBe(false);
    expect(TreeSettingsSchema.safeParse({ ...settings, name: 'x'.repeat(MAX_NAME + 1) }).success).toBe(false);
    expect(TreeSettingsSchema.safeParse({ ...settings, plan: 'family' }).success).toBe(false);
  });

  it('only referenceLocation and founderIds are optional', () => {
    expect([...OPTIONAL_SETTINGS_KEYS].sort()).toEqual(['founderIds', 'referenceLocation']);
  });
});

describe('TreeStateSchema', () => {
  it('accepts an empty tree and a sample with every collection filled', () => {
    const empty = emptyTree({ name: 'Empty' }, OWNER, NOW, 'Owner');
    expect(TreeStateSchema.parse(wire(empty))).toEqual(empty);
    const s = sampleState();
    expect(TreeStateSchema.parse(wire(s))).toEqual(s);
  });

  it('rejects a record stored under another key', () => {
    const s = sampleState();
    s.persons = { other: { ...minimalPerson, id: 'p2' } };
    const issues = issuesOf(TreeStateSchema, s);
    expect(issues[0]?.path).toEqual(['persons', 'other', 'id']);
    const m = sampleState();
    m.members = { 'u-9': member };
    expect(issuesOf(TreeStateSchema, m)[0]?.path).toEqual(['members', 'u-9', 'userId']);
  });

  it('rejects unknown and missing collections', () => {
    expect(TreeStateSchema.safeParse({ ...sampleState(), people: {} }).success).toBe(false);
    const s: Record<string, unknown> = { ...sampleState() };
    delete s.ties;
    expect(TreeStateSchema.safeParse(s).success).toBe(false);
  });

  it('reports the path of an invalid nested record and rejects invalid record keys', () => {
    const s = sampleState();
    s.unions = { u1: { ...s.unions.u1!, partners: ['p2', 'p3'], kind: 'wedding' as never } };
    expect(issuesOf(TreeStateSchema, s)[0]?.path).toEqual(['unions', 'u1', 'kind']);
    const k = wire(sampleState()) as Record<string, Record<string, unknown>>;
    if (k.notes) k.notes['bad key'] = { ...ENTITY_FIXTURES.note, id: 'bad key' };
    expect(TreeStateSchema.safeParse(k).success).toBe(false);
  });

  it('rejects a __proto__ record key without polluting prototypes', () => {
    const raw = JSON.stringify(sampleState()).replace('"persons":{', '"persons":{"__proto__":{"polluted":true},');
    const r = TreeStateSchema.safeParse(JSON.parse(raw));
    expect(r.success).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
