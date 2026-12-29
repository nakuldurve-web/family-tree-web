import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createGraph, projectState, type TreeState } from '@ft/core';
import { computedParts, createNameResolver, resolveName, type NameRules } from '../src/index';
import { deepFreeze, link, MARATHI_RULES, name, NOW, parts, person, PLAIN_RULES, tree, union } from './helpers';

/** Vinayak Joshi and his unmarried daughter Asha (Latin and Devanagari records for him). */
function joshiFamily(): TreeState {
  return tree({
    persons: [person('vinayak', 'male'), person('asha', 'female')],
    names: [
      name('n-vinayak', 'vinayak', parts({ given: 'Vinayak', surname: 'Joshi' })),
      name('n-vinayak-deva', 'vinayak', parts({ given: 'विनायक', surname: 'जोशी' }), { script: 'Deva' }),
      name('n-asha-birth', 'asha', parts({ given: 'Asha', surname: 'Joshi' })),
    ],
    links: [link('l-asha', 'asha', 'vinayak')],
  });
}

/** Asha after marrying Ravi Kulkarni: a married record (now primary), birth record kept. */
function marriedAsha(): TreeState {
  const s = joshiFamily();
  s.persons.ravi = person('ravi', 'male');
  s.names['n-ravi'] = name('n-ravi', 'ravi', parts({ given: 'Ravi', surname: 'Kulkarni' }));
  s.names['n-asha-birth'] = { ...s.names['n-asha-birth']!, primary: false };
  s.names['n-asha-married'] = name('n-asha-married', 'asha', parts({ given: 'Asha', surname: 'Kulkarni' }), { kind: 'married' });
  s.unions['u-asha-ravi'] = union('u-asha-ravi', 'asha', 'ravi');
  return s;
}

describe('resolveName: Marathi computed middle names', () => {
  it('unmarried daughter shows her father’s given name', () => {
    const r = resolveName(joshiFamily(), 'asha', MARATHI_RULES);
    expect(r.text).toBe('Asha Vinayak Joshi');
    expect(r.nameId).toBe('n-asha-birth');
    expect(r.script).toBe('Latn');
    expect(r.parts).toEqual([
      { type: 'given', value: 'Asha' },
      { type: 'father-name', value: 'Vinayak' },
      { type: 'surname', value: 'Joshi' },
    ]);
  });

  it('after marriage shows the husband’s given name and her married surname', () => {
    const s = marriedAsha();
    const r = resolveName(s, 'asha', MARATHI_RULES);
    expect(r.text).toBe('Asha Ravi Kulkarni');
    expect(r.nameId).toBe('n-asha-married');
    expect(r.parts.map((p) => p.type)).toEqual(['given', 'husband-name', 'surname']);
  });

  it('keeps the birth name record, which still resolves as the maiden name', () => {
    const s = marriedAsha();
    const before = structuredClone(s.names['n-asha-birth']);
    resolveName(s, 'asha', MARATHI_RULES);
    expect(s.names['n-asha-birth']).toEqual(before);
    expect(s.names['n-asha-birth']!.deletedAt).toBeUndefined();
    const birth = resolveName(s, 'asha', MARATHI_RULES, { kind: 'birth' });
    expect(birth.nameId).toBe('n-asha-birth');
    expect(birth.text).toBe('Asha Vinayak Joshi');
  });

  it('a married woman who kept her name (no married record) shows her husband’s name with her birth surname', () => {
    const s = marriedAsha();
    delete s.names['n-asha-married'];
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Ravi Joshi');
  });

  it('short and sort contexts use their own patterns', () => {
    const s = marriedAsha();
    expect(resolveName(s, 'asha', MARATHI_RULES, { context: 'short' }).text).toBe('Asha Kulkarni');
    expect(resolveName(s, 'asha', MARATHI_RULES, { context: 'sort' }).text).toBe('Kulkarni Asha');
  });

  it('initials context gives the first letter of each displayed part', () => {
    expect(resolveName(marriedAsha(), 'asha', MARATHI_RULES, { context: 'initials' }).text).toBe('AK');
    const deva = tree({ persons: [person('p', 'male')], names: [name('n', 'p', parts({ given: 'कृष्णा', surname: 'जोशी' }), { script: 'Deva' })] });
    expect(resolveName(deva, 'p', { ...MARATHI_RULES, scripts: ['Deva'] }, { context: 'initials' }).text).toBe('कृजो');
  });

  it('a stored part of the same type wins over the computed one (imported data)', () => {
    const s = joshiFamily();
    s.names['n-asha-birth'] = name('n-asha-birth', 'asha', parts([['given', 'Asha'], ['father-name', 'Vinayakrao'], ['surname', 'Joshi']]));
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Vinayakrao Joshi');
  });

  it('an empty stored part does not block the computed one', () => {
    const s = joshiFamily();
    s.names['n-asha-birth'] = name('n-asha-birth', 'asha', parts([['given', 'Asha'], ['father-name', '  '], ['surname', 'Joshi']]));
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Vinayak Joshi');
  });

  it('after divorce the husband’s name is no longer shown', () => {
    const s = marriedAsha();
    s.unions['u-asha-ravi'] = { ...s.unions['u-asha-ravi']!, status: 'divorced' };
    const r = resolveName(s, 'asha', MARATHI_RULES);
    expect(r.parts.some((p) => p.type === 'husband-name')).toBe(false);
    expect(r.text).toBe('Asha Vinayak Kulkarni');
  });

  it('uses the current husband after remarriage', () => {
    const s = marriedAsha();
    s.unions['u-asha-ravi'] = { ...s.unions['u-asha-ravi']!, status: 'divorced' };
    s.persons.sunil = person('sunil', 'male');
    s.names['n-sunil'] = name('n-sunil', 'sunil', parts({ given: 'Sunil', surname: 'Patil' }));
    s.unions['u-asha-sunil'] = union('u-asha-sunil', 'asha', 'sunil');
    s.names['n-asha-married'] = name('n-asha-married', 'asha', parts({ given: 'Asha', surname: 'Patil' }), { kind: 'married' });
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Sunil Patil');
  });

  it('an engagement is not a marriage', () => {
    const s = joshiFamily();
    s.persons.ravi = person('ravi', 'male');
    s.names['n-ravi'] = name('n-ravi', 'ravi', parts({ given: 'Ravi', surname: 'Kulkarni' }));
    s.unions.u = union('u', 'asha', 'ravi', { kind: 'engagement' });
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Vinayak Joshi');
  });

  it('husband-name is restricted to women by the rule’s sex', () => {
    const s = tree({
      persons: [person('a', 'male'), person('b', 'male')],
      names: [name('na', 'a', parts({ given: 'Amit', surname: 'Rao' })), name('nb', 'b', parts({ given: 'Bharat', surname: 'Rao' }))],
      unions: [union('u', 'a', 'b')],
    });
    expect(resolveName(s, 'a', MARATHI_RULES).text).toBe('Amit Rao');
  });

  it('the first applicable rule for a part wins (men always, women until marriage)', () => {
    const rules: NameRules = {
      ...MARATHI_RULES,
      computed: [
        { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'always', sex: 'male' },
        { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried' },
        { part: 'husband-name', from: 'current-husband', sourcePart: 'given', when: 'married', sex: 'female' },
      ],
    };
    const s = tree({
      persons: [person('raghunath', 'male'), person('vinod', 'male'), person('wife', 'female')],
      names: [
        name('n1', 'raghunath', parts({ given: 'Raghunath', surname: 'Gokhale' })),
        name('n2', 'vinod', parts({ given: 'Vinod', surname: 'Gokhale' })),
        name('n3', 'wife', parts({ given: 'Meera', surname: 'Gokhale' })),
      ],
      links: [link('l', 'vinod', 'raghunath')],
      unions: [union('u', 'vinod', 'wife')],
    });
    expect(resolveName(s, 'vinod', rules).text).toBe('Vinod Raghunath Gokhale');
    expect(resolveName(s, 'wife', rules).text).toBe('Meera Vinod Gokhale');
    // With the plain example rules a married man loses the father-name.
    expect(resolveName(s, 'vinod', MARATHI_RULES).text).toBe('Vinod Gokhale');
  });

  it('father = the birth parent who is not the mother when his sex is unknown', () => {
    const s = joshiFamily();
    s.persons.vinayak = person('vinayak', 'unknown');
    s.persons.mother = person('mother', 'female');
    s.names['n-mother'] = name('n-mother', 'mother', parts({ given: 'Sudha', surname: 'Joshi' }));
    s.parentLinks['l-m'] = link('l-m', 'asha', 'mother');
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Vinayak Joshi');
    // A single birth parent of unknown sex is not assumed to be the father.
    delete s.parentLinks['l-m'];
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Joshi');
  });

  it('ignores adoptive and deleted links and deleted fathers for birth-father', () => {
    const s = joshiFamily();
    s.parentLinks['l-asha'] = { ...s.parentLinks['l-asha']!, kind: 'adoptive' };
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Joshi');
    s.parentLinks['l-asha'] = link('l-asha', 'asha', 'vinayak', 'birth', { deletedAt: NOW });
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Joshi');
    s.parentLinks['l-asha'] = link('l-asha', 'asha', 'vinayak');
    s.persons.vinayak = person('vinayak', 'male', { deletedAt: NOW });
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Joshi');
  });

  it('an unknown placeholder father contributes nothing', () => {
    const s = tree({
      persons: [person('ph', 'male', { placeholder: true }), person('asha', 'female')],
      names: [name('n', 'asha', parts({ given: 'Asha', surname: 'Joshi' }))],
      links: [link('l', 'asha', 'ph')],
    });
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Joshi');
  });
});

describe('resolveName: record choice', () => {
  function multiKind(): TreeState {
    return tree({
      persons: [person('p', 'female')],
      names: [
        name('birth-latn', 'p', parts({ given: 'Sunita', surname: 'Gadkari' })),
        name('married-latn', 'p', parts({ given: 'Sunita', surname: 'Chitnis' }), { kind: 'married', primary: false }),
        name('alias', 'p', parts({ given: 'Sunu' }), { kind: 'nickname', primary: false }),
        name('birth-deva', 'p', parts({ given: 'सुनीता', surname: 'गडकरी' }), { script: 'Deva' }),
      ],
    });
  }

  it('requested kind first', () => {
    expect(resolveName(multiKind(), 'p', PLAIN_RULES, { kind: 'nickname' }).text).toBe('Sunu');
  });

  it('falls back to preferKind order, then birth, then any kind', () => {
    const s = multiKind();
    expect(resolveName(s, 'p', { ...PLAIN_RULES, preferKind: ['married', 'birth'] }).text).toBe('Sunita Chitnis');
    expect(resolveName(s, 'p', { ...PLAIN_RULES, preferKind: ['religious', 'birth'] }).text).toBe('Sunita Gadkari');
    expect(resolveName(s, 'p', PLAIN_RULES).text).toBe('Sunita Gadkari');
    expect(resolveName(s, 'p', PLAIN_RULES, { kind: 'religious' }).text).toBe('Sunita Gadkari');
    const onlyAlias = tree({ persons: [person('q')], names: [name('a', 'q', parts({ given: 'Bablu' }), { kind: 'alias' })] });
    expect(resolveName(onlyAlias, 'q', PLAIN_RULES).text).toBe('Bablu');
  });

  it('preferKindBySex replaces preferKind for that sex only', () => {
    const rules = { ...PLAIN_RULES, preferKind: ['married' as const, 'birth' as const], preferKindBySex: { male: ['birth' as const] } };
    const s = multiKind();
    expect(resolveName(s, 'p', rules).text).toBe('Sunita Chitnis');
    s.persons.p!.sex = 'male';
    expect(resolveName(s, 'p', rules).text).toBe('Sunita Gadkari');
    expect(resolveName(s, 'p', rules, { kind: 'married' }).text).toBe('Sunita Chitnis');
  });

  it('requested script, then rules.scripts order, then primary', () => {
    const s = multiKind();
    expect(resolveName(s, 'p', PLAIN_RULES, { script: 'Deva' }).text).toBe('सुनीता गडकरी');
    expect(resolveName(s, 'p', { ...PLAIN_RULES, scripts: ['Deva', 'Latn'] }).text).toBe('सुनीता गडकरी');
    expect(resolveName(s, 'p', { ...PLAIN_RULES, scripts: ['Latn', 'Deva'] }).text).toBe('Sunita Gadkari');
  });

  it('with no preferred script present: the primary record, then the first by id', () => {
    const s = tree({
      persons: [person('p')],
      names: [
        name('a', 'p', parts({ given: 'Old' }), { primary: false }),
        name('b', 'p', parts({ given: 'Main' }), { primary: true }),
        name('c', 'p', parts({ given: 'Other' }), { primary: false }),
      ],
    });
    expect(resolveName(s, 'p', { ...PLAIN_RULES, scripts: ['Arab'] }).nameId).toBe('b');
    s.names.b = { ...s.names.b!, primary: false };
    expect(resolveName(s, 'p', { ...PLAIN_RULES, scripts: ['Arab'] }).nameId).toBe('a');
  });

  it('script codes are case-insensitive', () => {
    expect(resolveName(multiKind(), 'p', PLAIN_RULES, { script: 'deva' }).script).toBe('Deva');
  });

  it('transliterates a Devanagari-only name into Latin when Latin is requested', () => {
    const s = tree({
      persons: [person('p', 'male')],
      names: [name('n', 'p', parts({ given: 'विनायक', surname: 'चिटणीस' }), { script: 'Deva' })],
    });
    const r = resolveName(s, 'p', PLAIN_RULES, { script: 'Latn' });
    expect(r).toEqual({
      nameId: 'n',
      script: 'Latn',
      parts: [
        { type: 'given', value: 'Vinayak' },
        { type: 'surname', value: 'Chitnis' },
      ],
      text: 'Vinayak Chitnis',
    });
  });

  it('without a requested script, a record outside rules.scripts is transliterated into the first reachable one', () => {
    const s = tree({ persons: [person('p')], names: [name('n', 'p', parts({ given: 'પટેલ' }), { script: 'Gujr' })] });
    const r = resolveName(s, 'p', { ...PLAIN_RULES, scripts: ['Deva', 'Latn'] });
    expect(r.script).toBe('Deva');
    expect(r.text).toBe('पटेल');
  });

  it('prefers an Indic source over Latin when transliterating into an Indic script', () => {
    const s = tree({
      persons: [person('p')],
      names: [
        name('latn', 'p', parts({ given: 'Patel' })),
        name('gujr', 'p', parts({ given: 'પટેલ' }), { script: 'Gujr' }),
      ],
    });
    const r = resolveName(s, 'p', { ...PLAIN_RULES, scripts: ['Latn', 'Gujr'] }, { script: 'Deva' });
    expect(r.nameId).toBe('gujr');
    expect(r.text).toBe('पटेल');
  });

  it('Latin-only name requested in Devanagari: best-effort transliteration', () => {
    const r = resolveName(joshiFamily(), 'asha', MARATHI_RULES, { script: 'Deva' });
    expect(r.script).toBe('Deva');
    // Father's name comes from his own Devanagari record.
    expect(r.text).toBe('आशा विनायक जोशी');
  });

  it('keeps a script it cannot convert', () => {
    const s = tree({ persons: [person('p')], names: [name('n', 'p', parts({ given: 'محمد' }), { script: 'Arab' })] });
    const r = resolveName(s, 'p', PLAIN_RULES, { script: 'Latn' });
    expect(r.script).toBe('Arab');
    expect(r.text).toBe('محمد');
  });

  it('computed parts follow the output script, transliterating the source when needed', () => {
    const s = joshiFamily();
    s.names['n-asha-deva'] = name('n-asha-deva', 'asha', parts({ given: 'आशा', surname: 'जोशी' }), { script: 'Deva' });
    delete s.names['n-vinayak-deva'];
    // Latin → Devanagari is a guess: "Vinayak" has no long-vowel marks to recover.
    expect(resolveName(s, 'asha', MARATHI_RULES, { script: 'Deva' }).text).toBe('आशा विनायक जोशी');
    s.names['n-vinayak-deva'] = name('n-vinayak-deva', 'vinayak', parts({ given: 'विनायक', surname: 'जोशी' }), { script: 'Deva' });
    delete s.names['n-vinayak'];
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Vinayak Joshi');
  });

  it('skips deleted records and records without content', () => {
    const s = multiKind();
    s.names['birth-latn'] = { ...s.names['birth-latn']!, deletedAt: NOW };
    s.names.empty = name('empty', 'p', parts({ given: ' ' }), { kind: 'birth' });
    expect(resolveName(s, 'p', PLAIN_RULES).nameId).toBe('birth-deva');
  });
});

describe('resolveName: nothing to show', () => {
  it('placeholder persons resolve to empty text', () => {
    const s = tree({ persons: [person('ph', 'male', { placeholder: true })], names: [name('n', 'ph', parts({ given: 'Unknown' }))] });
    expect(resolveName(s, 'ph', PLAIN_RULES)).toEqual({ nameId: null, script: 'Latn', parts: [], text: '' });
  });

  it('unknown person ids and persons without names resolve to empty text', () => {
    const s = tree({ persons: [person('p')] });
    expect(resolveName(s, 'p', PLAIN_RULES)).toEqual({ nameId: null, script: 'Latn', parts: [], text: '' });
    expect(resolveName(s, 'nobody', PLAIN_RULES, { script: 'Deva' })).toEqual({ nameId: null, script: 'Deva', parts: [], text: '' });
    expect(resolveName(s, '__proto__', PLAIN_RULES).nameId).toBeNull();
  });

  it('names removed by the privacy projection resolve to empty text, without leaking computed parts', () => {
    const s = joshiFamily();
    s.members['u-viewer'] = { userId: 'u-viewer', role: 'viewer', joinedAt: NOW };
    s.persons.asha = person('asha', 'female', { privacy: { names: 'admins' } });
    const projected = projectState(s, 'u-viewer', { year: 2026, month: 12, day: 19 });
    expect(Object.values(projected.names).some((n) => n.personId === 'asha')).toBe(false);
    expect(resolveName(projected, 'asha', MARATHI_RULES)).toEqual({ nameId: null, script: 'Latn', parts: [], text: '' });
    expect(resolveName(projected, 'vinayak', MARATHI_RULES).text).toBe('Vinayak Joshi');
  });

  it('fallbackText replaces empty text', () => {
    const s = tree({ persons: [person('p')] });
    expect(resolveName(s, 'p', PLAIN_RULES, { fallbackText: 'Unknown' }).text).toBe('Unknown');
  });

  it('shows all parts when the display pattern matches none of them', () => {
    const s = tree({ persons: [person('p')], names: [name('n', 'p', parts([['other', 'John'], ['other', 'Smith']]))] });
    expect(resolveName(s, 'p', PLAIN_RULES).text).toBe('John Smith');
  });

  it('uses the separator and collapses whitespace in values', () => {
    const s = tree({ persons: [person('p')], names: [name('n', 'p', parts({ surname: ' 王 ', given: '小明' }), { script: 'Hani' })] });
    const rules: NameRules = { ...PLAIN_RULES, display: { ...PLAIN_RULES.display, full: ['surname', 'given'] }, separator: '', scripts: ['Hani'] };
    expect(resolveName(s, 'p', rules).text).toBe('王小明');
  });
});

describe('computedParts', () => {
  function nasabFamily(): TreeState {
    return tree({
      persons: [person('ali', 'male'), person('ahmad', 'male'), person('fatima', 'female'), person('yusuf', 'male')],
      names: [
        name('n-ali', 'ali', parts({ given: 'Ali' })),
        name('n-ahmad', 'ahmad', parts({ given: 'Ahmad' })),
        name('n-fatima', 'fatima', parts({ given: 'Fatima' })),
        name('n-yusuf', 'yusuf', parts({ given: 'Yusuf' })),
      ],
      links: [link('l1', 'ahmad', 'ali'), link('l2', 'fatima', 'ahmad'), link('l3', 'yusuf', 'ahmad')],
    });
  }
  const nasab = (depth: number): NameRules => ({
    ...PLAIN_RULES,
    display: { ...PLAIN_RULES.display, full: ['given', 'nasab'] },
    computed: [{ part: 'nasab', from: 'paternal-line', sourcePart: 'given', when: 'always', depth, prefix: { male: 'bin ', female: 'binti ' } }],
  });

  it('chains the paternal line with prefixes keyed by the child’s sex', () => {
    const s = nasabFamily();
    expect(computedParts(s, 'fatima', nasab(2))).toEqual([
      { type: 'nasab', value: 'binti Ahmad' },
      { type: 'nasab', value: 'bin Ali' },
    ]);
    expect(resolveName(s, 'fatima', nasab(2)).text).toBe('Fatima binti Ahmad bin Ali');
    expect(resolveName(s, 'yusuf', nasab(1)).text).toBe('Yusuf bin Ahmad');
    // The chain stops where the line ends.
    expect(resolveName(s, 'yusuf', nasab(5)).text).toBe('Yusuf bin Ahmad bin Ali');
    expect(computedParts(s, 'ali', nasab(3))).toEqual([]);
  });

  it('uses the "any" prefix when the sex has none', () => {
    const s = nasabFamily();
    const rules: NameRules = {
      ...nasab(1),
      computed: [{ part: 'patronymic', from: 'birth-father', sourcePart: 'given', when: 'always', prefix: { any: 'son/daughter of ' } }],
    };
    expect(computedParts(s, 'yusuf', rules)).toEqual([{ type: 'patronymic', value: 'son/daughter of Ahmad' }]);
  });

  it('birth-mother', () => {
    const s = nasabFamily();
    s.persons.zainab = person('zainab', 'female');
    s.names['n-z'] = name('n-z', 'zainab', parts({ given: 'Zainab' }));
    s.parentLinks.lm = link('lm', 'yusuf', 'zainab');
    const rules: NameRules = { ...PLAIN_RULES, computed: [{ part: 'patronymic', from: 'birth-mother', sourcePart: 'given', when: 'always' }] };
    expect(computedParts(s, 'yusuf', rules)).toEqual([{ type: 'patronymic', value: 'Zainab' }]);
    expect(computedParts(s, 'fatima', rules)).toEqual([]);
  });

  it('uses the requested script and the source’s primary record', () => {
    const s = joshiFamily();
    s.names['n-vinayak-alias'] = name('n-vinayak-alias', 'vinayak', parts({ given: 'Bapu' }), { kind: 'alias', primary: false });
    expect(computedParts(s, 'asha', MARATHI_RULES, 'Latn')).toEqual([{ type: 'father-name', value: 'Vinayak' }]);
    expect(computedParts(s, 'asha', MARATHI_RULES, 'Deva')).toEqual([{ type: 'father-name', value: 'विनायक' }]);
    expect(computedParts(s, 'asha', MARATHI_RULES, 'Gujr')).toEqual([{ type: 'father-name', value: 'વિનાયક' }]);
    // Default script: the first of rules.scripts.
    expect(computedParts(s, 'asha', MARATHI_RULES)).toEqual([{ type: 'father-name', value: 'Vinayak' }]);
  });

  it('skips a source script it cannot convert', () => {
    const s = tree({
      persons: [person('f', 'male'), person('c', 'female')],
      names: [name('nf', 'f', parts({ given: 'محمد' }), { script: 'Arab' }), name('nc', 'c', parts({ given: 'Asha' }))],
      links: [link('l', 'c', 'f')],
    });
    expect(computedParts(s, 'c', MARATHI_RULES, 'Latn')).toEqual([]);
  });

  it('returns nothing without rules, for unknown persons and placeholders', () => {
    const s = joshiFamily();
    expect(computedParts(s, 'asha', PLAIN_RULES)).toEqual([]);
    expect(computedParts(s, 'nobody', MARATHI_RULES)).toEqual([]);
    s.persons.asha = person('asha', 'female', { placeholder: true });
    expect(computedParts(s, 'asha', MARATHI_RULES)).toEqual([]);
  });

  it('accepts a prebuilt graph', () => {
    const s = marriedAsha();
    const g = createGraph(s);
    expect(computedParts(s, 'asha', MARATHI_RULES, 'Latn', { graph: g })).toEqual([{ type: 'husband-name', value: 'Ravi' }]);
    expect(resolveName(s, 'asha', MARATHI_RULES, { graph: g }).text).toBe('Asha Ravi Kulkarni');
  });

  it('does not loop on corrupt cyclic parent links', () => {
    const s = nasabFamily();
    s.parentLinks.cycle = link('cycle', 'ali', 'fatima');
    s.persons.fatima = person('fatima', 'male');
    expect(() => computedParts(s, 'yusuf', nasab(10))).not.toThrow();
    expect(computedParts(s, 'yusuf', nasab(10)).length).toBeLessThanOrEqual(10);
  });
});

describe('purity', () => {
  it('does not mutate the state or the rules', () => {
    const s = deepFreeze(marriedAsha());
    const rules = deepFreeze(structuredClone(MARATHI_RULES));
    expect(() => resolveName(s, 'asha', rules, { script: 'Deva' })).not.toThrow();
    expect(() => computedParts(s, 'asha', rules, 'Deva')).not.toThrow();
  });

  it('is deterministic regardless of record insertion order', () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(['a', 'b', 'c', 'd'], { minLength: 4, maxLength: 4 }), (order) => {
        const recs = {
          a: name('a', 'p', parts({ given: 'One' }), { primary: false }),
          b: name('b', 'p', parts({ given: 'Two' }), { primary: true }),
          c: name('c', 'p', parts({ given: 'Three' }), { kind: 'married', primary: false }),
          d: name('d', 'p', parts({ given: 'Four' }), { script: 'Deva', primary: true }),
        } as const;
        const s = tree({ persons: [person('p')], names: order.map((k) => recs[k as keyof typeof recs]) });
        return (
          resolveName(s, 'p', PLAIN_RULES).nameId === 'b' &&
          resolveName(s, 'p', { ...PLAIN_RULES, preferKind: ['married'] }).nameId === 'c' &&
          resolveName(s, 'p', PLAIN_RULES, { script: 'Deva' }).nameId === 'd'
        );
      }),
    );
  });
});

describe('createNameResolver', () => {
  it('gives the same results as resolveName for every person, context and script', () => {
    const s = marriedAsha();
    s.persons.ph = person('ph', 'male', { placeholder: true });
    s.persons.nameless = person('nameless');
    const resolve = createNameResolver(s, MARATHI_RULES);
    for (const id of [...Object.keys(s.persons), 'nobody']) {
      for (const context of ['full', 'short', 'formal', 'sort', 'initials'] as const) {
        for (const script of [undefined, 'Latn', 'Deva', 'Knda']) {
          for (const kind of [undefined, 'birth', 'married'] as const) {
            const opts = { context, ...(script ? { script } : {}), ...(kind ? { kind } : {}) };
            expect(resolve(id, opts), `${id} ${JSON.stringify(opts)}`).toEqual(resolveName(s, id, MARATHI_RULES, opts));
          }
        }
      }
    }
  });
});
