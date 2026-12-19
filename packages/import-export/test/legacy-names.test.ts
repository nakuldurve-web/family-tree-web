import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { classifyTooltip, isGenerationPlaceholder, isTooltipPlaceholder, parseLegacyName } from '../src';
import { legacyParts, nameKey, sameWord } from '../src/legacy/names';
import { TOOLTIP_PLACEHOLDER } from './helpers';

describe('parseLegacyName', () => {
  it('splits given / middle / surname', () => {
    expect(parseLegacyName('Anant Govind Joshi')).toMatchObject({ given: 'Anant', middle: 'Govind', surname: 'Joshi', tokens: ['Anant', 'Govind', 'Joshi'], oddities: [] });
    const two = parseLegacyName('Anant Joshi');
    expect([two.given, two.middle, two.surname]).toEqual(['Anant', undefined, 'Joshi']);
    const one = parseLegacyName('Anant');
    expect([one.given, one.middle, one.surname]).toEqual(['Anant', undefined, undefined]);
    expect(parseLegacyName('  Anant   Govind  Joshi ').text).toBe('Anant Govind Joshi');
  });

  it('sets bracketed text aside', () => {
    const n = parseLegacyName('Anant Govind Joshi (Dada)');
    expect(n.bracketed).toEqual(['Dada']);
    expect(n.tokens).toEqual(['Anant', 'Govind', 'Joshi']);
    expect(parseLegacyName('Asha Vinayak Joshi(Asha Hari Kale)').bracketed).toEqual(['Asha Hari Kale']);
    expect(parseLegacyName('Asha [Ashu] Joshi <A J>').bracketed).toEqual(['Ashu', 'A J']);
    expect(parseLegacyName('Asha (Ashu Joshi').oddities).toContain('unbalanced brackets');
  });

  it('takes leading honorifics and deceased markers off', () => {
    const dr = parseLegacyName('Dr. Asha Vinayak Joshi');
    expect(dr).toMatchObject({ honorifics: ['Dr.'], given: 'Asha', middle: 'Vinayak', surname: 'Joshi' });
    expect(parseLegacyName('Dr.Asha Vinayak Joshi')).toMatchObject({ honorifics: ['Dr.'], given: 'Asha' });
    const late = parseLegacyName('Late Shri Narayan Hari Joshi');
    expect(late).toMatchObject({ deceased: true, honorifics: ['Shri'], given: 'Narayan', sexHint: { sex: 'male', word: 'Shri' } });
    expect(parseLegacyName('Smt Kamala Narayan Joshi')).toMatchObject({ honorifics: ['Smt'], sexHint: { sex: 'female' } });
    expect(parseLegacyName('कै. नारायण हरी जोशी')).toMatchObject({ deceased: true, given: 'नारायण' });
  });

  it('does not mistake a given name for an undotted honorific', () => {
    // "Shree" needs a dot to count; "Dr" needs two name words after it.
    expect(parseLegacyName('Shree Vinayak Joshi')).toMatchObject({ honorifics: [], given: 'Shree', middle: 'Vinayak' });
    expect(parseLegacyName('Dr Joshi')).toMatchObject({ honorifics: [], given: 'Dr', surname: 'Joshi' });
    expect(parseLegacyName('Dr. Joshi')).toMatchObject({ honorifics: ['Dr.'], given: 'Joshi' });
    expect(parseLegacyName('Dr.')).toMatchObject({ honorifics: [], given: 'Dr.' });
  });

  it('flags names with more than three words', () => {
    const n = parseLegacyName('A. B. C. D E F');
    expect(n.oddities).toContain('6 name words');
    expect(n.given).toBe('A.');
    expect(n.surname).toBe('F');
  });

  it('builds stored parts and comparison keys', () => {
    const n = parseLegacyName('Dr. Asha Vinayak Joshi');
    expect(legacyParts(n)).toEqual([
      { type: 'honorific', value: 'Dr.' },
      { type: 'given', value: 'Asha' },
      { type: 'surname', value: 'Joshi' },
    ]);
    expect(legacyParts(n, { type: 'father-name', value: 'Vinayak' })[2]).toEqual({ type: 'father-name', value: 'Vinayak' });
    expect(nameKey(parseLegacyName('Lochan V. Joshi'))).toBe(nameKey(parseLegacyName('lochan v joshi')));
    expect(sameWord('Vinayak', 'vinayak.')).toBe(true);
    expect(sameWord('Vinayak', undefined)).toBe(false);
    expect(sameWord('.', '.')).toBe(false);
  });

  it('never throws and keeps every name word', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (s) => {
        const n = parseLegacyName(s);
        const words = [n.given, n.middle, n.surname].filter((x): x is string => x !== undefined).join(' ').split(' ').filter(Boolean);
        expect(words).toEqual(n.tokens);
      }),
    );
  });
});

describe('isGenerationPlaceholder', () => {
  it('matches Generation_N keys only', () => {
    for (const k of ['Generation_1', 'generation_12', 'Generation 3', 'GENERATION4', ' Generation_2 ']) expect(isGenerationPlaceholder(k)).toBe(true);
    for (const k of ['Generation', 'Generation_x', 'Gen_1', 'Lochan2', '']) expect(isGenerationPlaceholder(k)).toBe(false);
  });
});

describe('classifyTooltip', () => {
  it('drops the placeholder sentence, generation numbers and labels', () => {
    expect(isTooltipPlaceholder(TOOLTIP_PLACEHOLDER)).toBe(true);
    expect(isTooltipPlaceholder('Pune')).toBe(false);
    expect(classifyTooltip(TOOLTIP_PLACEHOLDER)).toMatchObject({ dropped: 'placeholder', hadPlaceholder: true });
    expect(classifyTooltip('  ')).toMatchObject({ dropped: 'empty' });
    expect(classifyTooltip('5')).toMatchObject({ dropped: 'generation-number' });
    expect(classifyTooltip('Generation_5', 'Generation_5')).toMatchObject({ dropped: 'generation-label' });
  });

  it('pulls out emails and phone numbers and keeps the rest', () => {
    const t = classifyTooltip('asha@example.com,ravi.j@example.co.in Pune, India +91 98220 12345');
    expect(t.emails).toEqual(['asha@example.com', 'ravi.j@example.co.in']);
    expect(t.phones).toEqual(['+91 98220 12345']);
    expect(t.rest).toBe('Pune, India');
    expect(t.dropped).toBeUndefined();
  });

  it('does not take dates or year ranges for phone numbers', () => {
    expect(classifyTooltip('Born 12-03-1950').phones).toEqual([]);
    expect(classifyTooltip('Lived 1950-1990 in Nashik').phones).toEqual([]);
    expect(classifyTooltip('Lived 1950-1990 in Nashik').rest).toBe('Lived 1950-1990 in Nashik');
    expect(classifyTooltip('Call (020) 2567-8901').phones).toEqual(['(020) 2567-8901']);
  });

  it('keeps text around the placeholder', () => {
    expect(classifyTooltip(`Mumbai ${TOOLTIP_PLACEHOLDER}`)).toMatchObject({ hadPlaceholder: true, rest: 'Mumbai' });
  });
});
