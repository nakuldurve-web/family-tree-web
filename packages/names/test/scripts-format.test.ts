import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { NamePartType } from '@ft/core';
import { canonicalScript, detectScript, formatParts, isIndicScript, splitFullName } from '../src/index';

describe('detectScript', () => {
  it.each([
    ['Joshi', 'Latn'],
    ['Müller', 'Latn'],
    ['जोशी', 'Deva'],
    ['জোশী', 'Beng'],
    ['ਸਿੰਘ', 'Guru'],
    ['ગાંધી', 'Gujr'],
    ['ଓଡ଼ିଆ', 'Orya'],
    ['முருகன்', 'Taml'],
    ['వెంకటేష్', 'Telu'],
    ['ಕನ್ನಡ', 'Knda'],
    ['മലയാളം', 'Mlym'],
    ['محمد', 'Arab'],
    ['דוד', 'Hebr'],
    ['Иван', 'Cyrl'],
    ['Νίκος', 'Grek'],
    ['王小明', 'Hani'],
    ['山田たろう', 'Jpan'],
    ['김민준', 'Hang'],
    ['金민준', 'Kore'],
    ['ไทย', 'Thai'],
  ])('%s → %s', (text, script) => {
    expect(detectScript(text)).toBe(script);
  });

  it('defaults to Latn without letters', () => {
    expect(detectScript('')).toBe('Latn');
    expect(detectScript('123 - ()')).toBe('Latn');
  });

  it('picks the majority script in mixed text', () => {
    expect(detectScript('Dr. विनायक जोशी')).toBe('Deva');
    expect(detectScript('Vinayak जोशी Joshi')).toBe('Latn');
  });

  it('canonicalScript and isIndicScript', () => {
    expect(canonicalScript('deva')).toBe('Deva');
    expect(canonicalScript(' LATN ')).toBe('Latn');
    expect(isIndicScript('Taml')).toBe(true);
    expect(isIndicScript('Latn')).toBe(false);
  });
});

describe('formatParts', () => {
  const p = [
    { type: 'surname' as const, value: 'Joshi' },
    { type: 'given' as const, value: 'Asha' },
    { type: 'nickname' as const, value: 'Ashu' },
    { type: 'given' as const, value: 'Madhuri' },
  ];

  it('orders by type, keeps the order within a type, skips unlisted types', () => {
    expect(formatParts(p, ['given', 'surname'])).toBe('Asha Madhuri Joshi');
    expect(formatParts(p, ['surname', 'given'], ', ')).toBe('Joshi, Asha, Madhuri');
  });

  it('skips missing and empty parts and trims values', () => {
    expect(formatParts([{ type: 'given', value: '  Asha  ' }, { type: 'surname', value: ' ' }], ['given', 'father-name', 'surname'])).toBe('Asha');
  });

  it('an empty order keeps the given order; repeated types are not duplicated', () => {
    expect(formatParts(p, [])).toBe('Joshi Asha Ashu Madhuri');
    expect(formatParts(p, ['given', 'given'])).toBe('Asha Madhuri');
  });

  it('does not mutate its input', () => {
    const copy = structuredClone(p);
    formatParts(p, ['surname', 'given']);
    expect(p).toEqual(copy);
  });
});

describe('splitFullName', () => {
  const MR: NamePartType[] = ['given', 'father-name', 'surname'];

  it('collapses extra whitespace', () => {
    expect(splitFullName('Parnil   Sachin Deshpande', MR)).toEqual([
      { type: 'given', value: 'Parnil' },
      { type: 'father-name', value: 'Sachin' },
      { type: 'surname', value: 'Deshpande' },
    ]);
    expect(splitFullName('  Parnil \t Sachin\n Deshpande  ', MR)).toHaveLength(3);
  });

  it('empty and single-token input', () => {
    expect(splitFullName('   ', MR)).toEqual([]);
    expect(splitFullName('Parnil', MR)).toEqual([{ type: 'given', value: 'Parnil' }]);
    expect(splitFullName('Deshpande', ['surname', 'given'])).toEqual([{ type: 'given', value: 'Deshpande' }]);
  });

  it('fewer tokens: first, then surname last, middle slots in order', () => {
    expect(splitFullName('Parnil Deshpande', MR)).toEqual([
      { type: 'given', value: 'Parnil' },
      { type: 'surname', value: 'Deshpande' },
    ]);
    expect(splitFullName('Asha Vinayak Joshi', ['given', 'father-name', 'husband-name', 'surname'])).toEqual([
      { type: 'given', value: 'Asha' },
      { type: 'father-name', value: 'Vinayak' },
      { type: 'surname', value: 'Joshi' },
    ]);
  });

  it('fewer tokens with a pattern not ending in surname maps in order', () => {
    expect(splitFullName('Wang Xiaoming', ['surname', 'given', 'generation'])).toEqual([
      { type: 'surname', value: 'Wang' },
      { type: 'given', value: 'Xiaoming' },
    ]);
  });

  it('more tokens: extras join the middle slot', () => {
    expect(splitFullName('Parnil Sachin Ramesh Deshpande', MR)).toEqual([
      { type: 'given', value: 'Parnil' },
      { type: 'father-name', value: 'Sachin Ramesh' },
      { type: 'surname', value: 'Deshpande' },
    ]);
  });

  it('more tokens and no middle slot: a "middle" part', () => {
    expect(splitFullName('John Ronald Reuel Tolkien', ['given', 'surname'])).toEqual([
      { type: 'given', value: 'John' },
      { type: 'middle', value: 'Ronald Reuel' },
      { type: 'surname', value: 'Tolkien' },
    ]);
  });

  it('more tokens: a "middle" slot absorbs the extras, other slots take one token each', () => {
    expect(splitFullName('A B C D E F', ['given', 'father-name', 'middle', 'husband-name', 'surname'])).toEqual([
      { type: 'given', value: 'A' },
      { type: 'father-name', value: 'B' },
      { type: 'middle', value: 'C D' },
      { type: 'husband-name', value: 'E' },
      { type: 'surname', value: 'F' },
    ]);
  });

  it('more tokens with a pattern not ending in surname: the last slot takes the overflow', () => {
    expect(splitFullName('Wang Xiao Ming', ['surname', 'given'])).toEqual([
      { type: 'surname', value: 'Wang' },
      { type: 'given', value: 'Xiao Ming' },
    ]);
  });

  it('one-slot and empty patterns', () => {
    expect(splitFullName('Siti Nurhaliza', ['given'])).toEqual([{ type: 'given', value: 'Siti Nurhaliza' }]);
    expect(splitFullName('Mary Ann Smith Jones', [])).toEqual([
      { type: 'given', value: 'Mary' },
      { type: 'middle', value: 'Ann Smith' },
      { type: 'surname', value: 'Jones' },
    ]);
  });

  it('keeps every token, in order, for any pattern', () => {
    const types: NamePartType[] = ['given', 'surname', 'father-name', 'husband-name', 'middle', 'patronymic', 'generation'];
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[A-Za-z\u0900-\u097f]{1,8}$/u), { maxLength: 8 }),
        fc.array(fc.constantFrom(...types), { maxLength: 5 }),
        fc.array(fc.constantFrom(' ', '  ', '\t', ' \n '), { minLength: 9, maxLength: 9 }),
        (tokens, pattern, gaps) => {
          const full = tokens.map((t, i) => t + gaps[i]).join('');
          const out = splitFullName(full, pattern);
          const rejoined = out.flatMap((p) => p.value.split(' '));
          return JSON.stringify(rejoined) === JSON.stringify(tokens) && out.every((p) => p.value.trim() === p.value && p.value !== '');
        },
      ),
    );
  });
});
