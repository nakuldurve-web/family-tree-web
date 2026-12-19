import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DEFAULT_PRIVACY, FIELD_GROUPS, canSee, type Audience, type FieldGroup, type PrivacyDefaults, type TreeState } from '@ft/core';
import { mergePrivacyDefaults, narrowerAudience, type CulturePack } from '../src/index';
import { TreeBuilder, gdate, testPack } from './fixtures';

const CATS = ['livingAdult', 'minor', 'deceased'] as const;
const TODAY = { year: 2023, month: 11, day: 14 };
const packWith = (id: string, privacyDefaults: CulturePack['privacyDefaults']): CulturePack => {
  const p: CulturePack = { ...testPack(), id };
  if (privacyDefaults === undefined) delete p.privacyDefaults;
  else p.privacyDefaults = privacyDefaults;
  return p;
};

/**
 * `a` admits nobody `b` does not, in every tree (core's semantics): 'self' is the narrowest;
 * members ⊇ editors ⊇ admins; `{ only }` lists admit the listed people's claimants on top of
 * 'self', so a list is within a longer list and within 'members', but not within 'editors' or
 * 'admins' (a listed claimant need not be an editor), and those are not within a list either.
 */
function within(a: Audience, b: Audience): boolean {
  if (a === 'self' || b === 'members') return true;
  if (typeof a === 'object') return typeof b === 'object' && a.only.every((id) => b.only.includes(id));
  if (typeof b === 'object' || b === 'self') return false;
  const order = { members: 0, editors: 1, admins: 2 };
  return order[a] >= order[b];
}
/** Whether a pack override and a base can be combined without widening: comparable, or two lists. */
const combinable = (a: Audience, b: Audience): boolean => within(a, b) || within(b, a) || (typeof a === 'object' && typeof b === 'object');
const normalise = (a: Audience): Audience => (typeof a === 'object' ? { only: [...a.only].sort() } : a);

describe('narrowerAudience', () => {
  it('orders members < editors < admins < self', () => {
    const order: Audience[] = ['members', 'editors', 'admins', 'self'];
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < order.length; j++) {
        const expected = order[Math.max(i, j)];
        expect(narrowerAudience(order[i]!, order[j]!)).toEqual(expected);
      }
    }
  });

  it('{ only } is narrower than members and wider than self', () => {
    const only = { only: ['p1'] };
    expect(narrowerAudience('members', only)).toEqual(only);
    expect(narrowerAudience(only, 'members')).toEqual(only);
    expect(narrowerAudience('self', only)).toBe('self');
    expect(narrowerAudience(only, 'self')).toBe('self');
  });

  it('{ only } and editors or admins are not comparable (a listed claimant need not be an admin): the first is kept', () => {
    const only = { only: ['p1'] };
    for (const role of ['editors', 'admins'] as const) {
      expect(narrowerAudience(role, only)).toBe(role);
      expect(narrowerAudience(only, role)).toEqual(only);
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

  it('{ only } narrows members, never replaces admins or editors (not comparable: the base stays), and loses to self', () => {
    const out = mergePrivacyDefaults(DEFAULT_PRIVACY, [
      packWith('a', { deceased: { contact: { only: ['p1'] }, special: { only: ['p2'] } }, livingAdult: { special: { only: ['p3'] }, names: { only: ['p4'] } } }),
    ]);
    expect(out.deceased.contact).toBe('admins'); // base admins
    expect(out.deceased.special).toBe('admins'); // base admins
    expect(out.livingAdult.special).toBe('self'); // base self
    expect(out.livingAdult.names).toEqual({ only: ['p4'] }); // base members
    const editorsBase = structuredClone(DEFAULT_PRIVACY);
    editorsBase.livingAdult.places = 'editors';
    expect(mergePrivacyDefaults(editorsBase, [packWith('a', { livingAdult: { places: { only: ['p1'] } } })]).livingAdult.places).toBe('editors');
  });

  it('a base { only } list keeps out admins and editors, and narrows with another list', () => {
    const base = structuredClone(DEFAULT_PRIVACY);
    base.livingAdult.notes = { only: ['p1', 'p2'] };
    const merge = (o: Audience) => mergePrivacyDefaults(base, [packWith('a', { livingAdult: { notes: o } })]).livingAdult.notes;
    expect(merge('admins')).toEqual({ only: ['p1', 'p2'] });
    expect(merge('editors')).toEqual({ only: ['p1', 'p2'] });
    expect(merge('members')).toEqual({ only: ['p1', 'p2'] });
    expect(merge({ only: ['p2', 'p3'] })).toEqual({ only: ['p2'] });
    expect(merge('self')).toBe('self');
  });

  it('two packs that each narrow the base, but not comparably with each other, give self (in either order)', () => {
    const a = packWith('a', { livingAdult: { names: 'admins' } });
    const b = packWith('b', { livingAdult: { names: { only: ['p1'] } } });
    expect(mergePrivacyDefaults(DEFAULT_PRIVACY, [a, b]).livingAdult.names).toBe('self');
    expect(mergePrivacyDefaults(DEFAULT_PRIVACY, [b, a]).livingAdult.names).toBe('self');
  });

  it('a pack { only } list can not open an admins default to a claimant who is not an admin (core canSee)', () => {
    // u-other (a contributor) claims p3; pD is deceased, whose contact details default to admins.
    const state = new TreeBuilder().person('p3').person('pD', { living: 'deceased' }).member('u-other', 'contributor').claim('p3', 'u-other').build();
    const merged = mergePrivacyDefaults(DEFAULT_PRIVACY, [packWith('a', { deceased: { contact: { only: ['p3'] } } })]);
    const withPrivacy = (privacy: PrivacyDefaults): TreeState => ({ ...state, settings: { ...state.settings, privacy } });
    expect(canSee(withPrivacy(DEFAULT_PRIVACY), 'u-other', 'pD', 'contact', TODAY)).toBe(false);
    expect(canSee(withPrivacy(merged), 'u-other', 'pD', 'contact', TODAY)).toBe(false);
  });

  it('a base cell core reads as self (missing or malformed) stays self: a pack can not widen it (core canSee)', () => {
    // Core's privacy projection treats a missing or malformed default as 'self' (e.g. settings
    // written before a field group existed), so a pack 'members' override must not open it.
    const state = new TreeBuilder().person('pD', { living: 'deceased' }).member('u-other', 'contributor').build();
    const base = structuredClone(DEFAULT_PRIVACY);
    delete (base.deceased as Partial<Record<FieldGroup, Audience>>).contact;
    (base.deceased as Record<string, unknown>).notes = { only: 'pD' };
    const merged = mergePrivacyDefaults(base, [packWith('a', { deceased: { contact: 'members', notes: 'members' } })]);
    const withPrivacy = (privacy: PrivacyDefaults): TreeState => ({ ...state, settings: { ...state.settings, privacy } });
    for (const group of ['contact', 'notes'] as const) {
      expect(canSee(withPrivacy(base), 'u-other', 'pD', group, TODAY)).toBe(false);
      expect(canSee(withPrivacy(merged), 'u-other', 'pD', group, TODAY)).toBe(false);
      expect(merged.deceased[group]).toBe('self');
    }
  });

  it('does not throw on a base without a category table (core reads every cell of it as self)', () => {
    const base = structuredClone(DEFAULT_PRIVACY) as Partial<PrivacyDefaults>;
    delete base.minor;
    const merged = mergePrivacyDefaults(base as PrivacyDefaults, [packWith('a', { minor: { names: 'members' } })]);
    expect(merged.minor?.names ?? 'self').toBe('self');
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

  const baseArb: fc.Arbitrary<PrivacyDefaults> = fc.record({
    livingAdult: fc.record(Object.fromEntries(FIELD_GROUPS.map((g) => [g, audienceArb])) as Record<FieldGroup, fc.Arbitrary<Audience>>),
    minor: fc.record(Object.fromEntries(FIELD_GROUPS.map((g) => [g, audienceArb])) as Record<FieldGroup, fc.Arbitrary<Audience>>),
    deceased: fc.record(Object.fromEntries(FIELD_GROUPS.map((g) => [g, audienceArb])) as Record<FieldGroup, fc.Arbitrary<Audience>>),
  });

  it('never wider than the base, and within every override it can be combined with, cell by cell (property)', () => {
    fc.assert(
      fc.property(fc.oneof(fc.constant(DEFAULT_PRIVACY), baseArb), packsArb, (base, packs) => {
        const out = mergePrivacyDefaults(base, packs);
        for (const cat of CATS) {
          for (const g of FIELD_GROUPS) {
            const got = out[cat][g];
            const b = base[cat][g];
            expect(within(got, b)).toBe(true);
            const overrides = packs.map((p) => p.privacyDefaults?.[cat]?.[g]).filter((o): o is Audience => o !== undefined);
            for (const o of overrides) if (combinable(o, b)) expect(within(got, o)).toBe(true);
            // Overrides that cannot be combined with the base are ignored.
            if (overrides.every((o) => !combinable(o, b))) expect(normalise(got)).toEqual(normalise(b));
          }
        }
      }),
    );
  });

  it('never lets core show a group to a viewer the base audience would not (property, core canSee)', () => {
    // pA adult (claimed by u-a), pM minor managed by pG (claimed by u-g), pD deceased; u-c claims pC.
    const tree = new TreeBuilder()
      .person('pA').person('pG').person('pC').person('pD', { living: 'deceased' })
      .person('pM', { managedBy: ['pG'] }).born('pM', gdate(2015, 3, 1))
      .member('u-admin', 'admin').member('u-editor', 'editor').member('u-a', 'viewer').member('u-g', 'viewer').member('u-c', 'contributor')
      .claim('pA', 'u-a').claim('pG', 'u-g').claim('pC', 'u-c')
      .build();
    const persons = ['pA', 'pM', 'pD'];
    const viewers = ['u-owner', 'u-admin', 'u-editor', 'u-a', 'u-g', 'u-c', 'u-nobody'];
    const aud: fc.Arbitrary<Audience> = fc.oneof(
      fc.constantFrom<Audience>('members', 'editors', 'admins', 'self'),
      fc.record({ only: fc.uniqueArray(fc.constantFrom('pA', 'pM', 'pD', 'pC', 'pG'), { minLength: 1 }) }),
    );
    const table = fc.record(Object.fromEntries(FIELD_GROUPS.map((g) => [g, aud])) as Record<FieldGroup, fc.Arbitrary<Audience>>);
    const partial = fc.dictionary(fc.constantFrom(...FIELD_GROUPS), aud) as fc.Arbitrary<Partial<Record<FieldGroup, Audience>>>;
    const over = fc.record({ livingAdult: partial, minor: partial, deceased: partial }, { requiredKeys: [] });
    const withPrivacy = (privacy: PrivacyDefaults): TreeState => ({ ...tree, settings: { ...tree.settings, privacy } });
    fc.assert(
      fc.property(fc.record({ livingAdult: table, minor: table, deceased: table }), fc.array(over, { maxLength: 3 }), (base, overrides) => {
        const merged = mergePrivacyDefaults(base, overrides.map((o, i) => packWith(`p${i}`, o)));
        const before = withPrivacy(base);
        const after = withPrivacy(merged);
        for (const pid of persons) {
          for (const g of FIELD_GROUPS) {
            for (const viewer of viewers) {
              if (canSee(after, viewer, pid, g, TODAY)) expect(canSee(before, viewer, pid, g, TODAY)).toBe(true);
            }
          }
        }
      }),
      { numRuns: 60 },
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
