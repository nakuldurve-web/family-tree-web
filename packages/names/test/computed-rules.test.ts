/**
 * Computed-part rules that cross into the tree model: 'latest-husband' with
 * union statuses, link-kind preferences for parent rules, and people of
 * unknown sex. All names are fictional.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createGraph, type ParentLinkKind, type TreeState, type UnionStatus } from '@ft/core';
import { computedParts, createNameResolver, personSearchKeys, resolveName, type ComputedPartRule, type NameRules } from '../src/index';
import { link, MARATHI_RULES, name, NOW, parts, person, PLAIN_RULES, tree, union } from './helpers';

const year = (y: number) => ({ parts: { calendar: 'gregorian' as const, year: y } });

/** Marathi rules in which a widow keeps her late husband's name. */
const WIDOW_RULES: NameRules = {
  ...MARATHI_RULES,
  computed: [
    { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried', statuses: ['current', 'widowed'] },
    { part: 'husband-name', from: 'latest-husband', sourcePart: 'given', when: 'married', sex: 'female' },
  ],
};

/** Meena Apte (father Gopal Apte) and her husbands; unions are added per test. */
function meena(): TreeState {
  return tree({
    persons: [person('gopal', 'male'), person('meena', 'female'), person('ravi', 'male'), person('sunil', 'male')],
    names: [
      name('n-gopal', 'gopal', parts({ given: 'Gopal', surname: 'Apte' })),
      name('n-meena', 'meena', parts({ given: 'Meena', surname: 'Apte' })),
      name('n-ravi', 'ravi', parts({ given: 'Ravi', surname: 'Kale' })),
      name('n-sunil', 'sunil', parts({ given: 'Sunil', surname: 'More' })),
    ],
    links: [link('l-meena', 'meena', 'gopal')],
  });
}

const withUnions = (s: TreeState, ...us: ReturnType<typeof union>[]): TreeState => {
  for (const u of us) s.unions[u.id] = u;
  return s;
};

describe("'latest-husband': the husband of the most recent union with a listed status", () => {
  it('a widow keeps her late husband’s name (default statuses current and widowed)', () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi', { status: 'widowed' }));
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
    expect(resolveName(s, 'meena', WIDOW_RULES).text).toBe('Meena Ravi Apte');
  });

  it("'current-husband' is unchanged: a widow shows her father’s name", () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi', { status: 'widowed' }));
    expect(resolveName(s, 'meena', MARATHI_RULES).text).toBe('Meena Gopal Apte');
  });

  it('a current husband is still found', () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi'));
    expect(resolveName(s, 'meena', WIDOW_RULES).text).toBe('Meena Ravi Apte');
  });

  it("a divorced woman does not keep the name, unless the rule lists 'divorced'", () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi', { status: 'divorced' }));
    expect(resolveName(s, 'meena', WIDOW_RULES).text).toBe('Meena Gopal Apte');
    const keepAfterDivorce: NameRules = {
      ...WIDOW_RULES,
      computed: [
        { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried', statuses: ['current', 'widowed', 'divorced'] },
        { part: 'husband-name', from: 'latest-husband', sourcePart: 'given', when: 'married', sex: 'female', statuses: ['current', 'widowed', 'divorced'] },
      ],
    };
    expect(resolveName(s, 'meena', keepAfterDivorce).text).toBe('Meena Ravi Apte');
  });

  it('the most recent union is chosen by union order before start date', () => {
    const s = withUnions(
      meena(),
      union('u1', 'meena', 'ravi', { status: 'widowed', start: year(1990), order: { meena: 2, ravi: 1 } }),
      union('u2', 'meena', 'sunil', { status: 'widowed', start: year(1995), order: { meena: 1, sunil: 1 } }),
    );
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
  });

  it('without an order, by start date', () => {
    const s = withUnions(
      meena(),
      union('u1', 'meena', 'ravi', { status: 'widowed', start: year(1980) }),
      union('u2', 'meena', 'sunil', { status: 'current', start: year(1990) }),
    );
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([{ type: 'husband-name', value: 'Sunil' }]);
    s.unions.u1 = { ...s.unions.u1!, start: year(2000) };
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
  });

  it('only unions with a listed status are considered (a later divorce does not hide an earlier widowhood)', () => {
    const s = withUnions(
      meena(),
      union('u1', 'meena', 'ravi', { status: 'widowed', order: { meena: 1, ravi: 1 } }),
      union('u2', 'meena', 'sunil', { status: 'divorced', order: { meena: 2, sunil: 1 } }),
    );
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
  });

  it('engagements never count, whatever their status', () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi', { kind: 'engagement', status: 'current' }));
    expect(resolveName(s, 'meena', WIDOW_RULES).text).toBe('Meena Gopal Apte');
    s.unions.u1 = { ...s.unions.u1!, status: 'widowed' };
    expect(resolveName(s, 'meena', WIDOW_RULES).text).toBe('Meena Gopal Apte');
  });

  it('an unknown (placeholder) husband in the latest union gives nothing, without falling back to an earlier husband', () => {
    const s = withUnions(
      meena(),
      union('u1', 'meena', 'ravi', { status: 'widowed', order: { meena: 1, ravi: 1 } }),
      union('u2', 'meena', 'ph', { status: 'current', order: { meena: 2, ph: 1 } }),
    );
    s.persons.ph = person('ph', 'male', { placeholder: true });
    s.names['n-ph'] = name('n-ph', 'ph', parts({ given: 'Unknown' }));
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([]);
    // Still married, so the father's name is not shown either.
    expect(resolveName(s, 'meena', WIDOW_RULES).text).toBe('Meena Apte');
  });

  it('a latest partner who is not known to be male gives nothing', () => {
    const s = withUnions(
      meena(),
      union('u1', 'meena', 'ravi', { status: 'widowed', order: { meena: 1, ravi: 1 } }),
      union('u2', 'meena', 'kim', { status: 'current', order: { meena: 2, kim: 1 } }),
    );
    s.persons.kim = person('kim', 'unknown');
    s.names['n-kim'] = name('n-kim', 'kim', parts({ given: 'Kim', surname: 'Lal' }));
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([]);
    s.persons.kim = person('kim', 'female');
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([]);
  });

  it('deleted unions and deleted husbands are ignored', () => {
    const s = withUnions(
      meena(),
      union('u1', 'meena', 'ravi', { status: 'widowed', order: { meena: 1, ravi: 1 } }),
      union('u2', 'meena', 'sunil', { status: 'widowed', order: { meena: 2, sunil: 1 }, deletedAt: NOW }),
    );
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
    s.persons.ravi = person('ravi', 'male', { deletedAt: NOW });
    expect(computedParts(s, 'meena', WIDOW_RULES)).toEqual([{ type: 'father-name', value: 'Gopal' }]);
  });

  it('the birth record of a woman with a married record is her maiden name', () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi', { status: 'widowed' }));
    s.names['n-meena'] = { ...s.names['n-meena']!, primary: false };
    s.names['n-meena-married'] = name('n-meena-married', 'meena', parts({ given: 'Meena', surname: 'Kale' }), { kind: 'married' });
    expect(resolveName(s, 'meena', WIDOW_RULES).text).toBe('Meena Ravi Kale');
    expect(resolveName(s, 'meena', WIDOW_RULES, { kind: 'birth' }).text).toBe('Meena Gopal Apte');
    expect(computedParts(s, 'meena', WIDOW_RULES, 'Latn', { kind: 'birth' })).toEqual([{ type: 'father-name', value: 'Gopal' }]);
  });

  it("'when' reads the rule’s statuses; without them a widow counts as unmarried, as before", () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi', { status: 'widowed' }));
    const fatherOnly = (statuses?: UnionStatus[]): NameRules => ({
      ...MARATHI_RULES,
      computed: [{ part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried', ...(statuses ? { statuses } : {}) }],
    });
    expect(computedParts(s, 'meena', fatherOnly())).toEqual([{ type: 'father-name', value: 'Gopal' }]);
    expect(computedParts(s, 'meena', fatherOnly(['current', 'widowed']))).toEqual([]);
    // A missing or empty list means the default.
    expect(computedParts(s, 'meena', fatherOnly([]))).toEqual([{ type: 'father-name', value: 'Gopal' }]);
  });

  it('a husband with a prefix and an Indic source script', () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi', { status: 'widowed' }));
    s.names['n-ravi-deva'] = name('n-ravi-deva', 'ravi', parts({ given: 'रवी', surname: 'काळे' }), { script: 'Deva' });
    const rules: NameRules = {
      ...WIDOW_RULES,
      computed: [{ part: 'husband-name', from: 'latest-husband', sourcePart: 'given', when: 'always', prefix: { female: 'w/o ' } }],
    };
    expect(computedParts(s, 'meena', rules, 'Deva')).toEqual([{ type: 'husband-name', value: 'w/o रवी' }]);
  });

  it('search keys include the late husband’s name', () => {
    const s = withUnions(meena(), union('u1', 'meena', 'ravi', { status: 'widowed' }));
    expect(personSearchKeys(s, 'meena', WIDOW_RULES).some((k) => k.includes('ravi'))).toBe(true);
    expect(personSearchKeys(s, 'meena', MARATHI_RULES).some((k) => k.includes('ravi'))).toBe(false);
  });
});

/** Aditya Gokhale: born to Nitin Bhave and Rekha, adopted by dattak by Mahesh and Vandana Gokhale. */
function dattakFamily(): TreeState {
  return tree({
    persons: [
      person('nitin', 'male'),
      person('rekha', 'female'),
      person('mahesh', 'male'),
      person('vandana', 'female'),
      person('aditya', 'male'),
      person('keshav', 'male'),
      person('hari', 'male'),
    ],
    names: [
      name('n-nitin', 'nitin', parts({ given: 'Nitin', surname: 'Bhave' })),
      name('n-rekha', 'rekha', parts({ given: 'Rekha', surname: 'Bhave' })),
      name('n-mahesh', 'mahesh', parts({ given: 'Mahesh', surname: 'Gokhale' })),
      name('n-vandana', 'vandana', parts({ given: 'Vandana', surname: 'Gokhale' })),
      name('n-aditya', 'aditya', parts({ given: 'Aditya', surname: 'Gokhale' })),
      name('n-keshav', 'keshav', parts({ given: 'Keshav', surname: 'Gokhale' })),
      name('n-hari', 'hari', parts({ given: 'Hari', surname: 'Bhave' })),
    ],
    links: [
      link('l1', 'aditya', 'nitin'),
      link('l2', 'aditya', 'rekha'),
      link('l3', 'aditya', 'mahesh', 'dattak'),
      link('l4', 'aditya', 'vandana', 'dattak'),
      // Mahesh's father and Nitin's father.
      link('l5', 'mahesh', 'keshav'),
      link('l6', 'nitin', 'hari'),
    ],
  });
}

const fatherRule = (linkKinds?: ParentLinkKind[]): NameRules => ({
  ...MARATHI_RULES,
  computed: [{ part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'always', ...(linkKinds ? { linkKinds } : {}) }],
});

describe('linkKinds: parent rules with an ordered link-kind preference', () => {
  it('a dattak son carries his adoptive father’s name with ["dattak", "adoptive", "birth"]', () => {
    const s = dattakFamily();
    expect(computedParts(s, 'aditya', fatherRule(['dattak', 'adoptive', 'birth']))).toEqual([{ type: 'father-name', value: 'Mahesh' }]);
    expect(resolveName(s, 'aditya', fatherRule(['dattak', 'adoptive', 'birth'])).text).toBe('Aditya Mahesh Gokhale');
  });

  it("the default (['birth']) is today's behaviour", () => {
    const s = dattakFamily();
    expect(computedParts(s, 'aditya', fatherRule())).toEqual([{ type: 'father-name', value: 'Nitin' }]);
    expect(computedParts(s, 'aditya', fatherRule(['birth']))).toEqual([{ type: 'father-name', value: 'Nitin' }]);
    expect(computedParts(s, 'aditya', fatherRule([]))).toEqual([{ type: 'father-name', value: 'Nitin' }]);
  });

  it('falls back to the next kind when there is no parent of the first', () => {
    const s = dattakFamily();
    for (const id of ['l3', 'l4']) delete s.parentLinks[id];
    expect(computedParts(s, 'aditya', fatherRule(['dattak', 'adoptive', 'birth']))).toEqual([{ type: 'father-name', value: 'Nitin' }]);
    // Deleted links do not count as parents.
    s.parentLinks.l3 = link('l3', 'aditya', 'mahesh', 'dattak', { deletedAt: NOW });
    expect(computedParts(s, 'aditya', fatherRule(['dattak', 'birth']))).toEqual([{ type: 'father-name', value: 'Nitin' }]);
  });

  it('a kind with only some parents recorded is still the one used (no mix of adoptive and birth parents)', () => {
    const s = dattakFamily();
    delete s.parentLinks.l3;
    expect(computedParts(s, 'aditya', fatherRule(['dattak', 'birth']))).toEqual([]);
  });

  it('an unknown (placeholder) adoptive father gives nothing, without falling back to the birth father', () => {
    const s = dattakFamily();
    s.persons.mahesh = person('mahesh', 'male', { placeholder: true });
    expect(computedParts(s, 'aditya', fatherRule(['dattak', 'birth']))).toEqual([]);
  });

  it('the father among adoptive parents follows the birth-father rules (the parent who is not the mother)', () => {
    const s = dattakFamily();
    s.persons.mahesh = person('mahesh', 'unknown');
    expect(computedParts(s, 'aditya', fatherRule(['dattak', 'birth']))).toEqual([{ type: 'father-name', value: 'Mahesh' }]);
  });

  it('birth-mother reads the preference too', () => {
    const s = dattakFamily();
    const motherRule = (linkKinds?: ParentLinkKind[]): NameRules => ({
      ...PLAIN_RULES,
      computed: [{ part: 'patronymic', from: 'birth-mother', sourcePart: 'given', when: 'always', ...(linkKinds ? { linkKinds } : {}) }],
    });
    expect(computedParts(s, 'aditya', motherRule())).toEqual([{ type: 'patronymic', value: 'Rekha' }]);
    expect(computedParts(s, 'aditya', motherRule(['dattak', 'birth']))).toEqual([{ type: 'patronymic', value: 'Vandana' }]);
    expect(computedParts(s, 'aditya', motherRule(['adoptive', 'birth']))).toEqual([{ type: 'patronymic', value: 'Rekha' }]);
  });

  it('paternal-line applies the preference at each generation', () => {
    const s = dattakFamily();
    const nasab = (linkKinds?: ParentLinkKind[]): NameRules => ({
      ...PLAIN_RULES,
      display: { ...PLAIN_RULES.display, full: ['given', 'nasab'] },
      computed: [{ part: 'nasab', from: 'paternal-line', sourcePart: 'given', when: 'always', depth: 3, prefix: { male: 'bin ' }, ...(linkKinds ? { linkKinds } : {}) }],
    });
    expect(resolveName(s, 'aditya', nasab()).text).toBe('Aditya bin Nitin bin Hari');
    expect(resolveName(s, 'aditya', nasab(['dattak', 'birth'])).text).toBe('Aditya bin Mahesh bin Keshav');
    // Mahesh was himself adopted by Govind: the next generation follows his adoptive father.
    s.persons.govind = person('govind', 'male');
    s.names['n-govind'] = name('n-govind', 'govind', parts({ given: 'Govind', surname: 'Gokhale' }));
    s.parentLinks.l7 = link('l7', 'mahesh', 'govind', 'dattak');
    expect(resolveName(s, 'aditya', nasab(['dattak', 'birth'])).text).toBe('Aditya bin Mahesh bin Govind');
    expect(resolveName(s, 'mahesh', nasab(['birth'])).text).toBe('Mahesh bin Keshav');
  });

  it('kinds that are not parent-link kinds match nothing', () => {
    const s = dattakFamily();
    expect(computedParts(s, 'aditya', fatherRule(['godparent' as ParentLinkKind, 'birth']))).toEqual([{ type: 'father-name', value: 'Nitin' }]);
  });
});

describe('unknown sex and husband rules (conservative)', () => {
  /** Sam, sex unknown, married to Ravi. */
  function sam(status: UnionStatus = 'current'): TreeState {
    return tree({
      persons: [person('sam', 'unknown'), person('ravi', 'male'), person('gopal', 'male')],
      names: [
        name('n-sam', 'sam', parts({ given: 'Sam', surname: 'Apte' })),
        name('n-ravi', 'ravi', parts({ given: 'Ravi', surname: 'Kale' })),
        name('n-gopal', 'gopal', parts({ given: 'Gopal', surname: 'Apte' })),
      ],
      links: [link('l', 'sam', 'gopal')],
      unions: [union('u', 'sam', 'ravi', { status })],
    });
  }
  const husband = (from: 'current-husband' | 'latest-husband', extra: Partial<ComputedPartRule> = {}): NameRules => ({
    ...MARATHI_RULES,
    computed: [{ part: 'husband-name', from, sourcePart: 'given', when: 'married', prefix: { female: 'w/o ', any: '' }, ...extra }],
  });

  it('a rule restricted to women skips a person of unknown sex, even with a male partner (no union kind tells who is the wife)', () => {
    expect(computedParts(sam(), 'sam', MARATHI_RULES)).toEqual([]);
    expect(computedParts(sam('widowed'), 'sam', WIDOW_RULES)).toEqual([]);
    for (const kind of ['marriage', 'partnership', 'unknown'] as const) {
      const s = sam();
      s.unions.u = { ...s.unions.u!, kind };
      expect(computedParts(s, 'sam', husband('current-husband', { sex: 'female' })), kind).toEqual([]);
      expect(computedParts(s, 'sam', husband('latest-husband', { sex: 'female' })), kind).toEqual([]);
    }
  });

  it('a rule with sex unset takes the male partner, with the neutral prefix', () => {
    expect(computedParts(sam(), 'sam', husband('current-husband'))).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
    expect(computedParts(sam(), 'sam', husband('latest-husband'))).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
    expect(computedParts(sam('widowed'), 'sam', husband('latest-husband'))).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
    expect(computedParts(sam('widowed'), 'sam', husband('current-husband'))).toEqual([]);
  });

  it('a partner who is not known to be male is never taken as the husband', () => {
    for (const sex of ['unknown', 'female', 'other'] as const) {
      const s = sam();
      s.persons.ravi = person('ravi', sex);
      expect(computedParts(s, 'sam', husband('current-husband')), sex).toEqual([]);
      expect(computedParts(s, 'sam', husband('latest-husband')), sex).toEqual([]);
    }
  });
});

describe('single-call relations agree with the full tree graph (new rule kinds)', () => {
  const RULES: NameRules = {
    ...MARATHI_RULES,
    display: { ...MARATHI_RULES.display, full: ['given', 'father-name', 'husband-name', 'patronymic', 'nasab', 'surname'] },
    computed: [
      { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried', statuses: ['current', 'widowed'], linkKinds: ['dattak', 'adoptive', 'birth'] },
      { part: 'husband-name', from: 'latest-husband', sourcePart: 'given', when: 'married' },
      { part: 'patronymic', from: 'birth-mother', sourcePart: 'given', when: 'always', linkKinds: ['adoptive', 'birth'] },
      { part: 'nasab', from: 'paternal-line', sourcePart: 'given', when: 'always', depth: 4, linkKinds: ['dattak', 'birth'], prefix: { male: 'bin ', female: 'binti ' } },
    ],
  };
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'] as const;
  const id = fc.constantFrom(...ids);
  const rarely = fc.constantFrom(false, false, false, true);
  const treeArb = fc.record({
    persons: fc.array(
      fc.record({ sex: fc.constantFrom('female', 'male', 'male', 'unknown') as fc.Arbitrary<'female' | 'male' | 'unknown'>, deleted: rarely, placeholder: rarely }),
      { minLength: ids.length, maxLength: ids.length },
    ),
    links: fc.array(
      fc.record({ child: id, parent: id, kind: fc.constantFrom('birth', 'birth', 'adoptive', 'dattak') as fc.Arbitrary<ParentLinkKind>, deleted: rarely }),
      { minLength: 4, maxLength: 14 },
    ),
    unions: fc.array(
      fc.record({
        a: id,
        b: id,
        kind: fc.constantFrom('marriage', 'engagement', 'partnership') as fc.Arbitrary<'marriage' | 'engagement' | 'partnership'>,
        status: fc.constantFrom('current', 'widowed', 'divorced') as fc.Arbitrary<UnionStatus>,
        order: fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }),
        year: fc.option(fc.integer({ min: 1950, max: 2020 }), { nil: undefined }),
        deleted: rarely,
      }),
      { minLength: 2, maxLength: 8 },
    ),
  });

  it('property: resolveName (indexed relations) = resolveName with a full graph = createNameResolver', () => {
    fc.assert(
      fc.property(treeArb, (t) => {
        const s = tree({
          persons: ids.map((pid, i) => {
            const p = t.persons[i]!;
            return person(pid, p.sex, { ...(p.deleted ? { deletedAt: 1 } : {}), ...(p.placeholder ? { placeholder: true } : {}) });
          }),
          names: ids.map((pid) => name(`n-${pid}`, pid, parts({ given: pid.toUpperCase(), surname: 'S' }))),
          links: t.links.map((l, i) => link(`l${i}`, l.child, l.parent, l.kind, l.deleted ? { deletedAt: 1 } : {})),
          unions: t.unions.map((u, i) => ({
            id: `u${i}`,
            partners: [u.a, u.b] as [string, string],
            kind: u.kind,
            status: u.status,
            ...(u.order !== undefined ? { order: { [u.a]: u.order, [u.b]: u.order } } : {}),
            ...(u.year !== undefined ? { start: year(u.year) } : {}),
            ...(u.deleted ? { deletedAt: 1 } : {}),
          })),
        });
        const graph = createGraph(s);
        const batch = createNameResolver(s, RULES);
        for (const pid of ids) {
          for (const kind of [undefined, 'birth'] as const) {
            const opts = kind ? { kind } : {};
            const single = resolveName(s, pid, RULES, opts);
            expect(single).toEqual(resolveName(s, pid, RULES, { ...opts, graph }));
            expect(single).toEqual(batch(pid, opts));
            expect(computedParts(s, pid, RULES)).toEqual(computedParts(s, pid, RULES, undefined, { graph }));
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});
