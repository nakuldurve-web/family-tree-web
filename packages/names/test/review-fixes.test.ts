/**
 * Regression tests for defects found in review. Each block names the defect it pins down.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createGraph } from '@ft/core';
import {
  computedParts,
  createNameResolver,
  INDIC_SCRIPTS,
  normalizeForSearch,
  personSearchKeys,
  resolveName,
  searchKeys,
  searchPersons,
  transliterate,
  type NameRules,
} from '../src/index';
import { link, MARATHI_RULES, name, parts, person, PLAIN_RULES, tree } from './helpers';

describe('Tamil casual romanisation: stops are voiceless when doubled, word-final or before a consonant', () => {
  it.each([
    ['அக்கா', 'Akka'],
    ['பட்டு', 'Pattu'],
    ['சொக்கலிங்கம்', 'Sokkalingam'],
    ['கார்த்திக்', 'Karthik'],
    ['லக்ஷ்மி', 'Lakshmi'],
    ['முத்து', 'Muthu'],
    ['அப்பா', 'Appa'],
    // Still voiced between vowels and after a nasal.
    ['முருகன்', 'Murugan'],
    ['பாண்டியன்', 'Pandiyan'],
    ['அம்பிகா', 'Ambiga'],
  ])('%s → %s', (tamil, latin) => {
    expect(transliterate(tamil, 'Taml', 'Latn')).toBe(latin);
  });

  it('a Latin query finds Tamil-only names under their usual spellings', () => {
    const s = tree({
      persons: [person('k', 'male'), person('l', 'female'), person('v', 'male'), person('a', 'female')],
      names: [
        name('nk', 'k', parts({ given: 'கார்த்திக்' }), { script: 'Taml' }),
        name('nl', 'l', parts({ given: 'லக்ஷ்மி' }), { script: 'Taml' }),
        name('nv', 'v', parts({ given: 'வெங்கடேசன்' }), { script: 'Taml' }),
        name('na', 'a', parts({ given: 'அம்பிகா' }), { script: 'Taml' }),
      ],
    });
    expect(searchPersons(s, 'Karthik')).toEqual(['k']);
    expect(searchPersons(s, 'Lakshmi')).toEqual(['l']);
    // Tamil letters do not mark voicing: the Sanskrit-style spelling must match too.
    expect(searchPersons(s, 'Venkatesan')).toEqual(['v']);
    expect(searchPersons(s, 'Vengadesan')).toEqual(['v']);
    expect(searchPersons(s, 'Ambika')).toEqual(['a']);
    expect(searchPersons(s, 'Ambiga')).toEqual(['a']);
  });

  it('Sanskrit-derived names written with Tamil voiceless letters are found by their Latin spelling, and vice versa', () => {
    const s = tree({
      persons: [person('d', 'female'), person('g', 'male'), person('b', 'male'), person('latin', 'female')],
      names: [
        name('nd', 'd', parts({ given: 'தேவி' }), { script: 'Taml' }),
        name('ng', 'g', parts({ given: 'கணேஷ்' }), { script: 'Taml' }),
        name('nb', 'b', parts({ given: 'பாலு' }), { script: 'Taml' }),
        name('nl', 'latin', parts({ given: 'Durga', surname: 'Bhat' })),
      ],
    });
    expect(transliterate('தேவி', 'Taml', 'Latn')).toBe('Thevi');
    expect(searchPersons(s, 'Devi')).toEqual(['d']);
    expect(searchPersons(s, 'Ganesh')).toEqual(['g']);
    expect(searchPersons(s, 'Balu')).toEqual(['b']);
    // A Tamil query finds a Latin-only name the same way.
    expect(searchPersons(s, 'துர்கா')).toEqual(['latin']);
  });

  it('two Latin spellings are never matched with voicing folded', () => {
    const s = tree({
      persons: [person('bandu', 'male'), person('pandu', 'male')],
      names: [name('n1', 'bandu', parts({ given: 'Bandu' })), name('n2', 'pandu', parts({ given: 'Pandu' }))],
    });
    expect(searchPersons(s, 'Pandu')).toEqual(['pandu']);
    expect(searchPersons(s, 'Bandu')).toEqual(['bandu']);
  });
});

describe('dental and aspirated geminates are written once ("th", not "thth")', () => {
  it.each([
    ['മുത്തു', 'Mlym', 'Muthu'],
    ['ಮುತ್ತು', 'Knda', 'Muthu'],
    ['విఠ్ఠల్', 'Telu', 'Vitthal'],
    ['विठ्ठल', 'Deva', 'Vitthal'],
  ])('%s (%s) → %s', (text, script, latin) => {
    expect(transliterate(text, script, 'Latn')).toBe(latin);
  });
});

describe('Malayalam: the lone au length mark (ൗ) is the modern au vowel sign', () => {
  it('romanises and converts it instead of dropping it', () => {
    expect(transliterate('ഗൗരി', 'Mlym', 'Latn')).toBe('Gauri');
    expect(transliterate('കൗശിക്', 'Mlym', 'Latn')).toBe('Kaushik');
    expect(transliterate('ഗൗരി', 'Mlym', 'Deva')).toBe('गौरि');
    // Traditional spelling still works.
    expect(transliterate('ഗൌരി', 'Mlym', 'Latn')).toBe('Gauri');
  });

  it('a Latin query finds a modern-spelt Malayalam name', () => {
    const s = tree({ persons: [person('g', 'female')], names: [name('n', 'g', parts({ given: 'ഗൗരി' }), { script: 'Mlym' })] });
    expect(searchPersons(s, 'Gauri')).toEqual(['g']);
  });
});

describe('Gurmukhi addak only doubles the consonant that follows it', () => {
  it('does not leak into the next word', () => {
    expect(transliterate('ਕੱ ਕ', 'Guru', 'Latn')).toBe(`${transliterate('ਕੱ', 'Guru', 'Latn')} ${transliterate('ਕ', 'Guru', 'Latn')}`);
    expect(transliterate('ਕੱ ਕ', 'Guru', 'Deva')).toBe('क क');
  });
});

describe('Gurmukhi does not write clusters, so the medial schwa rule must run on open final syllables too', () => {
  it.each([
    ['ਸ਼ਰਮਾ', 'Sharma'],
    ['ਵਰਮਾ', 'Varma'],
    ['ਕੁਲਕਰਣੀ', 'Kulkarni'],
    ['ਗੁਰਪ੍ਰੀਤ', 'Gurprit'],
    ['ਹਰਜੀਤ', 'Harjit'],
  ])('%s → %s', (text, latin) => {
    expect(transliterate(text, 'Guru', 'Latn')).toBe(latin);
  });

  it('Sharma and Kulkarni survive a round trip through Gurmukhi', () => {
    for (const surname of ['Sharma', 'Kulkarni', 'Joshi']) {
      expect(transliterate(transliterate(surname, 'Latn', 'Guru'), 'Guru', 'Latn'), surname).toBe(surname);
    }
  });
});

describe('Latin → Indic: the word-final long-a guess looks at the current word only', () => {
  it('a one-syllable word reads the same wherever it stands', () => {
    expect(transliterate('Joshi Ra', 'Latn', 'Deva')).toBe(`${transliterate('Joshi', 'Latn', 'Deva')} ${transliterate('Ra', 'Latn', 'Deva')}`);
    expect(transliterate('Asha Ma', 'Latn', 'Deva')).toBe('अशा म');
  });

  it('property: transliterating words one at a time equals transliterating the phrase', () => {
    const word = fc
      .array(fc.tuple(fc.constantFrom('k', 'sh', 'r', 'm', 'n', 'v', 'j', 'p', 'l'), fc.constantFrom('a', 'i', 'u', 'e', 'o', 'aa')), { minLength: 1, maxLength: 3 })
      .map((xs) => xs.map(([c, v]) => c + v).join(''));
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 4 }), fc.constantFrom('Deva', 'Guru', 'Beng', 'Taml', 'Mlym'), (words, script) => {
        const whole = transliterate(words.join(' '), 'Latn', script);
        return whole === words.map((w) => transliterate(w, 'Latn', script)).join(' ');
      }),
      { numRuns: 300 },
    );
  });
});

describe('computed parts never come from a placeholder person', () => {
  const rules: NameRules = MARATHI_RULES;

  it('an unknown father with a stand-in name contributes nothing', () => {
    const s = tree({
      persons: [person('ph', 'male', { placeholder: true }), person('asha', 'female')],
      names: [name('nph', 'ph', parts({ given: 'Unknown' })), name('n', 'asha', parts({ given: 'Asha', surname: 'Joshi' }))],
      links: [link('l', 'asha', 'ph')],
    });
    // The placeholder itself resolves to "", so it must not appear inside someone else's name.
    expect(resolveName(s, 'ph', rules).text).toBe('');
    expect(computedParts(s, 'asha', rules)).toEqual([]);
    expect(resolveName(s, 'asha', rules).text).toBe('Asha Joshi');
    expect(createNameResolver(s, rules)('asha').text).toBe('Asha Joshi');
    expect(personSearchKeys(s, 'asha', rules).some((k) => k.includes('unknown'))).toBe(false);
  });

  it('a placeholder ends a nasab chain instead of being skipped over', () => {
    const s = tree({
      persons: [person('ali', 'male'), person('ph', 'male', { placeholder: true }), person('yusuf', 'male')],
      names: [name('na', 'ali', parts({ given: 'Ali' })), name('nph', 'ph', parts({ given: 'Unknown' })), name('ny', 'yusuf', parts({ given: 'Yusuf' }))],
      links: [link('l1', 'ph', 'ali'), link('l2', 'yusuf', 'ph')],
    });
    const nasab: NameRules = {
      ...PLAIN_RULES,
      display: { ...PLAIN_RULES.display, full: ['given', 'nasab'] },
      computed: [{ part: 'nasab', from: 'paternal-line', sourcePart: 'given', when: 'always', depth: 3, prefix: { male: 'bin ' } }],
    };
    expect(computedParts(s, 'yusuf', nasab)).toEqual([]);
  });

  it('a placeholder husband contributes nothing', () => {
    const s = tree({
      persons: [person('asha', 'female'), person('ph', 'male', { placeholder: true })],
      names: [name('n', 'asha', parts({ given: 'Asha', surname: 'Joshi' })), name('nph', 'ph', parts({ given: 'Unknown' }))],
      unions: [{ id: 'u', partners: ['asha', 'ph'], kind: 'marriage', status: 'current' }],
    });
    expect(resolveName(s, 'asha', rules).text).toBe('Asha Joshi');
  });
});

describe('search normalisation of Hebrew and Arabic punctuation', () => {
  it('maqaf, paseq and sof pasuq separate words (they are punctuation, not vowel points)', () => {
    expect(normalizeForSearch('בן־גוריון')).toBe('בן גוריון');
    expect(normalizeForSearch('דוד׀משה')).toBe('דוד משה');
    expect(normalizeForSearch('שָׁלוֹם׃')).toBe('שלום');
  });

  it('Arabic tatweel (kashida) is typographic and ignored', () => {
    expect(normalizeForSearch('مـحـمـد')).toBe('محمد');
    expect(searchKeys('مـحـمـد')).toEqual(searchKeys('محمد'));
  });

  it('Greek final sigma folds to sigma, so a query typed with σ still matches', () => {
    expect(normalizeForSearch('Νίκος')).toBe(normalizeForSearch('ΝΙΚΟΣ'));
    expect(normalizeForSearch('Νίκος')).toBe('νικοσ');
    const s = tree({ persons: [person('p', 'male')], names: [name('n', 'p', parts({ given: 'Νίκος' }), { script: 'Grek' })] });
    expect(searchPersons(s, 'νικοσ')).toEqual(['p']);
  });

  it('a Hebrew query finds the second half of a maqaf compound', () => {
    const s = tree({ persons: [person('p')], names: [name('n', 'p', parts({ given: 'דוד', surname: 'בן־גוריון' }), { script: 'Hebr' })] });
    expect(searchPersons(s, 'גוריון')).toEqual(['p']);
  });
});

describe('names with an elided article (D\'Souza, O\'Brien)', () => {
  it('are found by the joined form, the spaced form and the part after the apostrophe', () => {
    const s = tree({
      persons: [person('d', 'female'), person('o', 'male')],
      names: [name('nd', 'd', parts({ given: 'Maria', surname: "D'Souza" })), name('no', 'o', parts({ given: 'Sean', surname: 'O’Brien' }))],
    });
    for (const q of ["D'Souza", 'Dsouza', 'D Souza', 'Souza', 'maria souza']) expect(searchPersons(s, q), q).toEqual(['d']);
    expect(searchPersons(s, 'Brien')).toEqual(['o']);
    expect(searchPersons(s, 'OBrien')).toEqual(['o']);
    expect(normalizeForSearch("D'Souza")).toBe('dsouza');
  });
});

describe('search keys treat an empty stored part like resolveName does', () => {
  it('an empty stored father-name does not hide the computed one', () => {
    const s = tree({
      persons: [person('vinayak', 'male'), person('asha', 'female')],
      names: [
        name('nv', 'vinayak', parts({ given: 'Vinayak', surname: 'Joshi' })),
        name('na', 'asha', parts([['given', 'Asha'], ['father-name', ' '], ['surname', 'Joshi']])),
      ],
      links: [link('l', 'asha', 'vinayak')],
    });
    expect(resolveName(s, 'asha', MARATHI_RULES).text).toBe('Asha Vinayak Joshi');
    expect(searchPersons(s, 'asha vinayak', { rules: MARATHI_RULES })).toEqual(['asha']);
  });
});

describe('spec surnames across all nine scripts', () => {
  const SURNAMES: ReadonlyArray<readonly [string, string]> = [
    ['जोशी', 'Joshi'],
    ['कुलकर्णी', 'Kulkarni'],
    ['देशपांडे', 'Deshpande'],
    ['पाटील', 'Patil'],
    ['चिटणीस', 'Chitnis'],
    ['गडकरी', 'Gadkari'],
    ['शर्मा', 'Sharma'],
  ];

  it.each(INDIC_SCRIPTS)('Devanagari → %s → Latin is found by a search for the usual spelling', (script) => {
    for (const [deva, latin] of SURNAMES) {
      const local = transliterate(deva, 'Deva', script);
      const s = tree({ persons: [person('p')], names: [name('n', 'p', parts({ surname: local }), { script })] });
      expect(searchPersons(s, latin), `${deva} → ${local} → ${transliterate(local, script, 'Latn')}`).toEqual(['p']);
    }
  });

  it.each(['Deva', 'Beng', 'Gujr', 'Orya'] as const)('schwa-deleting %s gives back the usual spelling', (script) => {
    for (const [deva, latin] of SURNAMES) {
      expect(transliterate(transliterate(deva, 'Deva', script), script, 'Latn'), `${deva} via ${script}`).toBe(latin);
    }
  });

  it('Gurmukhi gives back the usual spelling except for Gadkari', () => {
    for (const [deva, latin] of SURNAMES.filter(([, l]) => l !== 'Gadkari')) {
      expect(transliterate(transliterate(deva, 'Deva', 'Guru'), 'Guru', 'Latn'), deva).toBe(latin);
    }
    // Without written clusters, ਗਡਕਰੀ and ਕੁਲਕਰਣੀ need opposite medial deletions;
    // the rule favours Sharma/Verma/Kulkarni, so Gadkari reads "Gadakri" (still found by search above).
    expect(transliterate('ਗਡਕਰੀ', 'Guru', 'Latn')).toBe('Gadakri');
  });
});

describe('single-call relations agree with the full tree graph', () => {
  const RULES: NameRules = {
    ...MARATHI_RULES,
    display: { ...MARATHI_RULES.display, full: ['given', 'father-name', 'husband-name', 'patronymic', 'nasab', 'surname'] },
    computed: [
      ...(MARATHI_RULES.computed ?? []),
      { part: 'patronymic', from: 'birth-mother', sourcePart: 'given', when: 'always' },
      { part: 'nasab', from: 'paternal-line', sourcePart: 'given', when: 'always', depth: 4, prefix: { male: 'bin ', female: 'binti ' } },
    ],
  };
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'] as const;
  const id = fc.constantFrom(...ids);
  // Mostly-live records, so that ties (two fathers, two current husbands) actually occur.
  const rarely = fc.constantFrom(false, false, false, true);
  const treeArb = fc.record({
    persons: fc.array(
      fc.record({ sex: fc.constantFrom('female', 'male', 'male', 'unknown') as fc.Arbitrary<'female' | 'male' | 'unknown'>, deleted: rarely, placeholder: rarely }),
      { minLength: ids.length, maxLength: ids.length },
    ),
    links: fc.array(fc.record({ child: id, parent: id, kind: fc.constantFrom('birth', 'birth', 'adoptive') as fc.Arbitrary<'birth' | 'adoptive'>, deleted: rarely }), { minLength: 4, maxLength: 14 }),
    unions: fc.array(
      fc.record({
        a: id,
        b: id,
        kind: fc.constantFrom('marriage', 'engagement', 'partnership') as fc.Arbitrary<'marriage' | 'engagement' | 'partnership'>,
        status: fc.constantFrom('current', 'current', 'divorced') as fc.Arbitrary<'current' | 'divorced'>,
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
            ...(u.year !== undefined ? { start: { parts: { calendar: 'gregorian' as const, year: u.year } } } : {}),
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
