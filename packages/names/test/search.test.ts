import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { TreeState } from '@ft/core';
import {
  createSearchIndex,
  keyTiers,
  looseToken,
  normalizeForSearch,
  personSearchKeys,
  searchKeys,
  searchPersons,
  skeletonToken,
} from '../src/index';
import { deepFreeze, link, MARATHI_RULES, name, NOW, parts, person, tree } from './helpers';

describe('normalizeForSearch', () => {
  it('lower-cases, strips diacritics and punctuation', () => {
    expect(normalizeForSearch('  Müller-Lüdenscheidt, José  ')).toBe('muller ludenscheidt jose');
    expect(normalizeForSearch("D'Souza")).toBe('dsouza');
    expect(normalizeForSearch('Straße Øster Łukasz')).toBe('strasse oster lukasz');
    expect(normalizeForSearch('İsmail')).toBe('ismail');
  });

  it('keeps Indic vowel signs (they are letters, not diacritics)', () => {
    expect(normalizeForSearch('जोशी')).toBe('जोशी');
    expect(normalizeForSearch('ശ്രീനിവാസൻ')).toBe('ശ്രീനിവാസൻ');
  });

  it('strips Arabic vowel points', () => {
    expect(normalizeForSearch('مُحَمَّد')).toBe('محمد');
  });
});

describe('searchKeys', () => {
  it('Latin text: normalised, loose and skeleton keys', () => {
    expect(searchKeys('Chitnis')).toEqual(['chitnis', 'Citnis', 'ctns']);
    expect(searchKeys('Asha Joshi')).toEqual(['asha joshi', 'aSa joSi', 'as js']);
  });

  it('Indic text: adds the casual romanisation and its loose forms', () => {
    const keys = searchKeys('जोशी');
    expect(keys).toContain('जोशी');
    expect(keys).toContain('joshi');
    expect(keys).toContain('joSi');
  });

  it('returns unique, non-empty keys', () => {
    expect(searchKeys('')).toEqual([]);
    expect(searchKeys(' ,. ')).toEqual([]);
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (s) => {
        const k = searchKeys(s);
        return new Set(k).size === k.length && k.every((x) => x !== '' && x === x.trim());
      }),
    );
  });

  it('loose keys merge common spelling variants', () => {
    const same = (a: string, b: string): void => expect(looseToken(a), `${a} ~ ${b}`).toBe(looseToken(b));
    same('laxmi', 'lakshmi');
    same('pooja', 'puja');
    same('geeta', 'gita');
    same('dnyaneshwar', 'gyaneshvar');
    same('jnaneshwar', 'gyaneshwar');
    same('vishwanath', 'vishvanath');
    same('deshpaande', 'deshpande');
    same('sambhaji', 'sanbhaji');
    same('phadke', 'fadke');
    same('qureshi', 'kureshi');
    same('chitnis', 'chittnis');
    expect(looseToken('chhaya')).not.toBe(looseToken('chaya'));
  });

  it('skeleton keys merge vowel and aspiration variants', () => {
    const same = (a: string, b: string): void => expect(skeletonToken(a), `${a} ~ ${b}`).toBe(skeletonToken(b));
    same('geetha', 'gita');
    same('anupama', 'anupma');
    same('shrikant', 'srikanth');
    same('gadkari', 'gadakri');
    same('shweta', 'shwetha');
  });

  it('keyTiers separates the tiers', () => {
    const t = keyTiers('कुलकर्णी');
    expect(t.exact).toEqual(['कुलकर्णी', 'kulkarni']);
    expect(t.loose).toEqual(['kulkarni']);
    expect(t.skeleton).toEqual(['klkrn']);
  });
});

function family(): TreeState {
  return tree({
    persons: [
      person('vinayak', 'male'),
      person('asha', 'female'),
      person('chitnis', 'male'),
      person('geetha', 'female'),
      person('ravi', 'male'),
      person('ravindra', 'male'),
      person('gone', 'male', { deletedAt: NOW }),
      person('ph', 'male', { placeholder: true }),
    ],
    names: [
      name('n1', 'vinayak', parts({ given: 'Vinayak', surname: 'Joshi' })),
      name('n1d', 'vinayak', parts({ given: 'विनायक', surname: 'जोशी' }), { script: 'Deva' }),
      name('n2', 'asha', parts({ given: 'Asha', surname: 'Joshi' })),
      // Devanagari-only person.
      name('n3', 'chitnis', parts({ given: 'माधव', surname: 'चिटणीस' }), { script: 'Deva' }),
      name('n4', 'geetha', parts({ given: 'Geetha', surname: 'Raman' })),
      name('n5', 'ravi', parts({ given: 'Ravi', surname: 'Kulkarni' })),
      name('n6', 'ravindra', parts({ given: 'Ravindra', surname: 'Kulkarni' })),
      name('n7', 'gone', parts({ given: 'Ravi', surname: 'Joshi' })),
      name('n8', 'ph', parts({ given: 'Ravi' })),
      name('n9', 'asha', parts({ given: 'Ashu' }), { kind: 'nickname', primary: false, deletedAt: NOW }),
    ],
    links: [link('l1', 'asha', 'vinayak')],
  });
}

describe('searchPersons', () => {
  it('a Latin query finds a Devanagari-only name', () => {
    expect(searchPersons(family(), 'Chitnis')).toEqual(['chitnis']);
    expect(searchPersons(family(), 'madhav chit')).toEqual(['chitnis']);
  });

  it('a Devanagari query finds Latin-only names', () => {
    expect(searchPersons(family(), 'जोशी')).toEqual(['asha', 'vinayak']);
    expect(searchPersons(family(), 'आशा')).toEqual(['asha']);
    expect(searchPersons(family(), 'कुलकर्णी')).toEqual(['ravi', 'ravindra']);
  });

  it('every query token must prefix-match; token order does not matter', () => {
    expect(searchPersons(family(), 'joshi asha')).toEqual(['asha']);
    expect(searchPersons(family(), 'ash jo')).toEqual(['asha']);
    expect(searchPersons(family(), 'asha kulkarni')).toEqual([]);
  });

  it('ranks exact token matches before prefix matches, then by id', () => {
    expect(searchPersons(family(), 'ravi')).toEqual(['ravi', 'ravindra']);
    expect(searchPersons(family(), 'kulkarni')).toEqual(['ravi', 'ravindra']);
    expect(searchPersons(family(), 'joshi')).toEqual(['asha', 'vinayak']);
  });

  it('matches loose and skeleton variants, after stricter matches', () => {
    expect(searchPersons(family(), 'Gita')).toEqual(['geetha']);
    expect(searchPersons(family(), 'Geeta Raman')).toEqual(['geetha']);
    expect(searchPersons(family(), 'Vinaayak')).toEqual(['vinayak']);
    expect(searchPersons(family(), 'Chitanis')).toEqual(['chitnis']);
  });

  it('short skeletons are not used (too fuzzy)', () => {
    expect(searchPersons(family(), 'rv')).toEqual([]);
    expect(searchPersons(family(), 'Ashok')).toEqual([]);
    expect(searchPersons(family(), 'Ravn')).toEqual(['ravindra']);
  });

  it('ignores deleted persons, placeholders and deleted names', () => {
    const ids = searchPersons(family(), 'ravi');
    expect(ids).not.toContain('gone');
    expect(ids).not.toContain('ph');
    expect(searchPersons(family(), 'ashu')).toEqual([]);
  });

  it('empty or punctuation-only queries find nothing', () => {
    expect(searchPersons(family(), '')).toEqual([]);
    expect(searchPersons(family(), ' - , ')).toEqual([]);
  });

  it('limit', () => {
    expect(searchPersons(family(), 'kulkarni', { limit: 1 })).toEqual(['ravi']);
    expect(searchPersons(family(), 'kulkarni', { limit: 0 })).toEqual([]);
  });

  it('computed parts are searchable when rules are given', () => {
    expect(searchPersons(family(), 'asha vinayak')).toEqual([]);
    expect(searchPersons(family(), 'asha vinayak', { rules: MARATHI_RULES })).toEqual(['asha']);
    expect(searchPersons(family(), 'आशा विनायक जोशी', { rules: MARATHI_RULES })).toEqual(['asha']);
  });

  it('does not mutate the state', () => {
    const s = deepFreeze(family());
    expect(() => searchPersons(s, 'joshi', { rules: MARATHI_RULES })).not.toThrow();
  });

  it('a person is always found by any of their own name tokens (property)', () => {
    const word = fc.stringMatching(/^[A-Za-z]{2,10}$/u);
    fc.assert(
      fc.property(fc.array(fc.tuple(word, word), { minLength: 1, maxLength: 6 }), fc.nat(), (people, pick) => {
        const s = tree({
          persons: people.map((_, i) => person(`p${i}`)),
          names: people.map(([g, sn], i) => name(`n${i}`, `p${i}`, parts({ given: g, surname: sn }))),
        });
        const i = pick % people.length;
        const [g, sn] = people[i]!;
        const res = searchPersons(s, `${sn} ${g.slice(0, 2)}`);
        return res.includes(`p${i}`);
      }),
    );
  });

  it('results are sorted deterministically regardless of insertion order (property)', () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(['a', 'b', 'c', 'd', 'e'], { minLength: 5, maxLength: 5 }), (order) => {
        const s = tree({
          persons: order.map((id) => person(id)),
          names: order.map((id) => name(`n-${id}`, id, parts({ given: 'Ravi', surname: id === 'c' ? 'Rao' : 'Rajan' }))),
        });
        return JSON.stringify(searchPersons(s, 'ravi ra')) === JSON.stringify(['a', 'b', 'c', 'd', 'e']);
      }),
    );
  });
});

describe('personSearchKeys and createSearchIndex', () => {
  it('collects keys of every non-deleted name, all scripts', () => {
    const keys = personSearchKeys(family(), 'vinayak');
    expect(keys).toEqual(expect.arrayContaining(['vinayak joshi', 'विनायक जोशी', 'vinayak joSi', 'vnyk js']));
    expect(new Set(keys).size).toBe(keys.length);
    expect(personSearchKeys(family(), 'asha').some((k) => k.includes('ashu'))).toBe(false);
  });

  it('includes computed parts when rules are given', () => {
    expect(personSearchKeys(family(), 'asha')).not.toContain('asha joshi vinayak');
    expect(personSearchKeys(family(), 'asha', MARATHI_RULES)).toContain('asha joshi vinayak');
  });

  it('deleted, placeholder, unknown and nameless persons have no keys', () => {
    const s = family();
    s.persons.nameless = person('nameless');
    for (const id of ['gone', 'ph', 'nobody', 'nameless', '__proto__']) expect(personSearchKeys(s, id), id).toEqual([]);
  });

  it('an index answers many queries and exposes keys', () => {
    const idx = createSearchIndex(family());
    expect(idx.search('joshi')).toEqual(['asha', 'vinayak']);
    expect(idx.search('चिटणीस')).toEqual(['chitnis']);
    expect(idx.keysOf('chitnis')).toEqual(personSearchKeys(family(), 'chitnis'));
    expect(idx.keysOf('gone')).toEqual([]);
  });
});
