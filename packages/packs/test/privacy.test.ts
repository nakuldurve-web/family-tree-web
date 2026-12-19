import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DEFAULT_PRIVACY, FIELD_GROUPS, type Audience, type FieldGroup, type PrivacyDefaults } from '@ft/core';
import { mergePrivacyDefaults, narrowerAudience, type CulturePack } from '../src/index';
import { testPack } from './fixtures';

const CATS = ['livingAdult', 'minor', 'deceased'] as const;
const packWith = (id: string, privacyDefaults: CulturePack['privacyDefaults']): CulturePack => {
  const p: CulturePack = { ...testPack(), id };
  if (privacyDefaults === undefined) delete p.privacyDefaults;
  else p.privacyDefaults = privacyDefaults;
  return p;
};

/** Larger = narrower; `{ only }` sits between admins and self. */
function rank(a: Audience): number {
  if (typeof a === 'object') return 3;
  return { members: 0, editors: 1, admins: 2, self: 4 }[a];
}
const normalise = (a: Audience): Audience => (typeof a === 'object' ? { only: [...a.only].sort() } : a);

describe('narrowerAudience', () => {
  it('orders members < editors < admins < only < self', () => {
    const order: Audience[] = ['members', 'editors', 'admins', { only: ['p1'] }, 'self'];
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < order.length; j++) {
        const expected = order[Math.max(i, j)];
        expect(narrowerAudience(order[i]!, order[j]!)).toEqual(expected);
      }
    }
  });

  it('two { only } lists narrow to their intersection', () => {
    expect(narrowerAudience({ only: ['a', 'b', 'c'] }, { only: ['c', 'b', 'd'] })).toEqual({ only: ['b', 'c'] });
    expect(narrowerAudience({ only: ['a'] }, { only: ['b'] })).toBe('self');
  });

  it('returns copies, never the inputs', () => {
    const a = { only: ['x'] };
    const r = narrowerAudience(a, 'members');
    expect(r).toEqual(a);
    expect(r).not.toBe(a);
  });
});

describe('mergePrivacyDefaults', () => {
  it('without packs (or overrides) it is a copy of the base', () => {
    const out = mergePrivacyDefaults(DEFAULT_PRIVACY, []);
    expect(out).toEqual(DEFAULT_PRIVACY);
    expect(out).not.toBe(DEFAULT_PRIVACY);
    expect(mergePrivacyDefaults(DEFAULT_PRIVACY, [packWith('a', undefined)])).toEqual(DEFAULT_PRIVACY);
  });

  it('the result is mutable even though core’s defaults are frozen', () => {
    const out = mergePrivacyDefaults(DEFAULT_PRIVACY, []);
    out.livingAdult.names = 'admins';
    expect(DEFAULT_PRIVACY.livingAdult.names).toBe('members');
  });

  it('a narrower pack audience wins', () => {
    const out = mergePrivacyDefaults(DEFAULT_PRIVACY, [testPack()]);
    expect(out.livingAdult.contact).toBe('self'); // admins → self
    expect(out.deceased.special).toBe('self'); // admins → self
    expect(out.livingAdult.names).toBe('members'); // untouched
  });

  it('a wider pack audience never loosens the base', () => {
    const out = mergePrivacyDefaults(DEFAULT_PRIVACY, [packWith('loose', { livingAdult: { special: 'members', contact: 'editors' }, minor: { media: 'members' } })]);
    expect(out.livingAdult.special).toBe('self');
    expect(out.livingAdult.contact).toBe('admins');
    expect(out.minor.media).toBe('admins');
  });

  it('several packs: the narrowest of all wins per (category, group)', () => {
    const a = packWith('a', { livingAdult: { names: 'editors', places: 'admins' } });
    const b = packWith('b', { livingAdult: { names: 'admins', places: 'editors' }, minor: { names: { only: ['p1'] } } });
    const out = mergePrivacyDefaults(DEFAULT_PRIVACY, [a, b]);
    expect(out.livingAdult.names).toBe('admins');
    expect(out.livingAdult.places).toBe('admins');
    expect(out.minor.names).toEqual({ only: ['p1'] });
  });

  it('{ only } beats admins and loses to self', () => {
    const out = mergePrivacyDefaults(DEFAULT_PRIVACY, [packWith('a', { deceased: { contact: { only: ['p1'] }, special: { only: ['p2'] } }, livingAdult: { special: { only: ['p3'] } } })]);
    expect(out.deceased.contact).toEqual({ only: ['p1'] }); // base admins
    expect(out.deceased.special).toEqual({ only: ['p2'] }); // base admins
    expect(out.livingAdult.special).toBe('self'); // base self
  });

  it('does not mutate the base or the packs', () => {
    const base = structuredClone(DEFAULT_PRIVACY);
    const pack = packWith('a', { minor: { names: { only: ['p1'] } } });
    const before = JSON.stringify([base, pack]);
    const out = mergePrivacyDefaults(base, [pack]);
    expect(JSON.stringify([base, pack])).toBe(before);
    (out.minor.names as { only: string[] }).only.push('p9');
    expect(pack.privacyDefaults?.minor?.names).toEqual({ only: ['p1'] });
  });

  it('ignores unknown groups and malformed audiences in packs that skipped validation', () => {
    const raw = JSON.parse('{"livingAdult": {"secrets": "self", "names": "everyone", "dates": null, "__proto__": "self"}, "bogus": {"names": "self"}}') as CulturePack['privacyDefaults'];
    const out = mergePrivacyDefaults(DEFAULT_PRIVACY, [packWith('raw', raw)]);
    expect(out).toEqual(DEFAULT_PRIVACY);
    expect(Object.keys(out.livingAdult).sort()).toEqual([...FIELD_GROUPS].sort());
    expect(Object.getPrototypeOf(out.livingAdult)).toBe(Object.prototype);
  });

  const audienceArb: fc.Arbitrary<Audience> = fc.oneof(
    fc.constantFrom<Audience>('members', 'editors', 'admins', 'self'),
    fc.record({ only: fc.uniqueArray(fc.constantFrom('p1', 'p2', 'p3', 'p4'), { minLength: 1 }) }),
  );
  const tableArb = fc.dictionary(fc.constantFrom(...FIELD_GROUPS), audienceArb) as fc.Arbitrary<Partial<Record<FieldGroup, Audience>>>;
  const overridesArb = fc.record({ livingAdult: tableArb, minor: tableArb, deceased: tableArb }, { requiredKeys: [] });
  const packsArb = fc.array(overridesArb, { maxLength: 4 }).map((list) => list.map((o, i) => packWith(`p${i}`, o)));

  it('is at least as narrow as the base and every override, cell by cell (property)', () => {
    fc.assert(
      fc.property(packsArb, (packs) => {
        const out = mergePrivacyDefaults(DEFAULT_PRIVACY, packs);
        for (const cat of CATS) {
          for (const g of FIELD_GROUPS) {
            const got = out[cat][g];
            expect(rank(got)).toBeGreaterThanOrEqual(rank(DEFAULT_PRIVACY[cat][g]));
            for (const p of packs) {
              const o = p.privacyDefaults?.[cat]?.[g];
              if (o !== undefined) expect(rank(got)).toBeGreaterThanOrEqual(rank(o));
            }
          }
        }
      }),
    );
  });

  it('does not depend on pack order and is idempotent (property)', () => {
    fc.assert(
      fc.property(packsArb, (packs) => {
        const norm = (p: PrivacyDefaults) =>
          Object.fromEntries(CATS.map((c) => [c, Object.fromEntries(FIELD_GROUPS.map((g) => [g, normalise(p[c][g])]))]));
        const forward = mergePrivacyDefaults(DEFAULT_PRIVACY, packs);
        const backward = mergePrivacyDefaults(DEFAULT_PRIVACY, [...packs].reverse());
        expect(norm(forward)).toEqual(norm(backward));
        expect(norm(mergePrivacyDefaults(forward, packs))).toEqual(norm(forward));
      }),
    );
  });
});
