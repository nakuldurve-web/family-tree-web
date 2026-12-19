import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MASAS, daysInMonth, formatFamilyDate, parseFamilyDate } from '../src/index';
import type { DateParts, FamilyDate, Masa } from '../src/index';

const parts = (text: string): DateParts | undefined => parseFamilyDate(text)?.parts;

describe('parseFamilyDate: Gregorian', () => {
  it('reads ISO-like forms', () => {
    expect(parts('1950')).toEqual({ calendar: 'gregorian', year: 1950 });
    expect(parts('1950-03')).toEqual({ calendar: 'gregorian', year: 1950, month: 3 });
    expect(parts('1950-03-14')).toEqual({ calendar: 'gregorian', year: 1950, month: 3, day: 14 });
    expect(parts('1950/3/14')).toEqual({ calendar: 'gregorian', year: 1950, month: 3, day: 14 });
    expect(parts('03/1950')).toEqual({ calendar: 'gregorian', year: 1950, month: 3 });
  });

  it('reads English month names and abbreviations', () => {
    const full = { calendar: 'gregorian', year: 1950, month: 3, day: 14 };
    for (const t of ['14 Mar 1950', '14 MAR 1950', '14 March 1950', 'March 14, 1950', 'Mar. 14, 1950', '14th March 1950', 'March 14th 1950', '14-Mar-1950', '1950 Mar 14']) {
      expect(parts(t), t).toEqual(full);
    }
    expect(parts('Sept 1950')).toEqual({ calendar: 'gregorian', year: 1950, month: 9 });
    expect(parts('MAR 1950')).toEqual({ calendar: 'gregorian', year: 1950, month: 3 });
    expect(parts('14 March')).toEqual({ calendar: 'gregorian', month: 3, day: 14 });
    expect(parts('29 Feb')).toEqual({ calendar: 'gregorian', month: 2, day: 29 });
    expect(parts('December')).toEqual({ calendar: 'gregorian', month: 12 });
  });

  it('accepts unambiguous numeric day/month order only', () => {
    expect(parts('25/12/1950')).toEqual({ calendar: 'gregorian', year: 1950, month: 12, day: 25 });
    expect(parts('12/25/1950')).toEqual({ calendar: 'gregorian', year: 1950, month: 12, day: 25 });
    expect(parts('05/05/1950')).toEqual({ calendar: 'gregorian', year: 1950, month: 5, day: 5 });
    expect(parseFamilyDate('03/04/1950')).toBeNull();
    expect(parseFamilyDate('03/04/1950', { numericOrder: 'dmy' })?.parts).toEqual({ calendar: 'gregorian', year: 1950, month: 4, day: 3 });
    expect(parseFamilyDate('03/04/1950', { numericOrder: 'mdy' })?.parts).toEqual({ calendar: 'gregorian', year: 1950, month: 3, day: 4 });
  });

  it('rejects impossible dates and junk', () => {
    for (const t of ['', '   ', '1950-02-30', '1951-02-29', '1950-13', '31 Apr 1950', 'yesterday', 'Mar Apr 1950', '14 Foo 1950', '0']) {
      expect(parseFamilyDate(t), t).toBeNull();
    }
    expect(parseFamilyDate(42 as unknown as string)).toBeNull();
  });

  it('keeps the original text', () => {
    expect(parseFamilyDate('  abt 14 Mar 1950 ')?.original).toBe('  abt 14 Mar 1950 ');
  });
});

describe('parseFamilyDate: qualifiers and ranges', () => {
  it('reads GEDCOM and English qualifiers', () => {
    const cases: [string, string][] = [
      ['ABT 1950', 'about'], ['abt. 1950', 'about'], ['about 1950', 'about'], ['circa 1950', 'about'], ['c. 1950', 'about'],
      ['ca 1950', 'about'], ['~1950', 'about'], ['1950?', 'about'], ['EST 1950', 'estimated'], ['estimated 1950', 'estimated'],
      ['CAL 1950', 'calculated'], ['BEF 1960', 'before'], ['before 1960', 'before'], ['AFT 1940', 'after'], ['after Mar 1940', 'after'],
    ];
    for (const [text, q] of cases) {
      const d = parseFamilyDate(text);
      expect(d?.qualifier, text).toBe(q);
      expect(d?.parts.calendar).toBe('gregorian');
    }
    expect(parseFamilyDate('1950')?.qualifier).toBeUndefined();
  });

  it('reads ranges', () => {
    const r = parseFamilyDate('BET 1950 AND 1955');
    expect(r?.parts).toEqual({ calendar: 'gregorian', year: 1950 });
    expect(r?.rangeEnd).toEqual({ calendar: 'gregorian', year: 1955 });
    expect(parseFamilyDate('between Mar 1950 and 2 May 1951')?.rangeEnd).toEqual({ calendar: 'gregorian', year: 1951, month: 5, day: 2 });
    expect(parseFamilyDate('FROM 1950 TO 1955')?.rangeEnd).toEqual({ calendar: 'gregorian', year: 1955 });
    expect(parseFamilyDate('1950-1955')?.rangeEnd).toEqual({ calendar: 'gregorian', year: 1955 });
    expect(parseFamilyDate('1950 \u2013 1955')?.rangeEnd).toEqual({ calendar: 'gregorian', year: 1955 });
    expect(parseFamilyDate('BET 1950 AND nonsense')).toBeNull();
  });

  it('does not mistake month names for qualifiers', () => {
    expect(parseFamilyDate('Chaitra Shukla 1')?.qualifier).toBeUndefined();
    expect(parseFamilyDate('Chaitra Shukla 1')?.parts).toMatchObject({ masa: 'chaitra' });
  });
});

describe('parseFamilyDate: Hindu', () => {
  it('reads month, paksha, tithi and year', () => {
    expect(parts('Bhadrapada Krishna 5')).toEqual({ calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 5 });
    expect(parts('Adhik Shravana Shukla 10, VS 2080')).toEqual({ calendar: 'hindu-amanta', year: 2080, masa: 'shravana', adhik: true, paksha: 'shukla', tithi: 10 });
    expect(parts('Nija Shravan Vadya 3 2080 V.S.')).toEqual({ calendar: 'hindu-amanta', year: 2080, masa: 'shravana', adhik: false, paksha: 'krishna', tithi: 3 });
    expect(parts('Bhadrapada Amavasya')).toEqual({ calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 15 });
    expect(parts('Kartik Purnima')).toEqual({ calendar: 'hindu-amanta', masa: 'kartika', paksha: 'shukla', tithi: 15 });
    expect(parts('Ashwin Shukla Dashami')).toEqual({ calendar: 'hindu-amanta', masa: 'ashvin', paksha: 'shukla', tithi: 10 });
    expect(parts('Magh Sud 5 (purnimanta)')).toEqual({ calendar: 'hindu-purnimanta', masa: 'magha', paksha: 'shukla', tithi: 5 });
    expect(parseFamilyDate('Bhadrapada Krishna 5', { hinduCalendar: 'hindu-purnimanta' })?.parts.calendar).toBe('hindu-purnimanta');
    expect(parts('Chaitra')).toEqual({ calendar: 'hindu-amanta', masa: 'chaitra' });
    expect(parts('Krishna Ekadashi')).toEqual({ calendar: 'hindu-amanta', paksha: 'krishna', tithi: 11 });
    expect(parts('VS 2080')).toEqual({ calendar: 'hindu-amanta', year: 2080 });
    expect(parts('Samvat 2080')).toEqual({ calendar: 'hindu-amanta', year: 2080 });
  });

  it('refuses ambiguous or contradictory Hindu text', () => {
    expect(parseFamilyDate('Shravana 5')).toBeNull(); // no paksha
    expect(parseFamilyDate('Shravana Shukla 5 2080')).toBeNull(); // bare year: Gregorian or Samvat?
    expect(parseFamilyDate('Shravana Shukla Amavasya')).toBeNull();
    expect(parseFamilyDate('Shravana Bhadrapada Shukla 5')).toBeNull();
    expect(parseFamilyDate('Shravana Shukla 5 VS')).toBeNull();
  });

  it('accepts qualifiers on Hindu dates', () => {
    const d = parseFamilyDate('about Bhadrapada Krishna 5, VS 2050');
    expect(d?.qualifier).toBe('about');
    expect(d?.parts).toMatchObject({ masa: 'bhadrapada', year: 2050 });
  });
});

describe('formatFamilyDate', () => {
  const g = (year?: number, month?: number, day?: number): DateParts => {
    const p: DateParts = { calendar: 'gregorian' };
    if (year !== undefined) p.year = year;
    if (month !== undefined) p.month = month;
    if (day !== undefined) p.day = day;
    return p;
  };

  it('writes Gregorian dates in English', () => {
    expect(formatFamilyDate({ parts: g(1950, 3, 14) })).toBe('14 March 1950');
    expect(formatFamilyDate({ parts: g(1950, 3) })).toBe('March 1950');
    expect(formatFamilyDate({ parts: g(1950) })).toBe('1950');
    expect(formatFamilyDate({ parts: g(undefined, 3, 14) })).toBe('14 March');
    expect(formatFamilyDate({ parts: g(-43, 3, 15) })).toBe('15 March 44 BC');
  });

  it('writes qualifiers and ranges', () => {
    expect(formatFamilyDate({ parts: g(1950), qualifier: 'about' })).toBe('about 1950');
    expect(formatFamilyDate({ parts: g(1960), qualifier: 'before' })).toBe('before 1960');
    expect(formatFamilyDate({ parts: g(1940), qualifier: 'after' })).toBe('after 1940');
    expect(formatFamilyDate({ parts: g(1940), qualifier: 'estimated' })).toBe('estimated 1940');
    expect(formatFamilyDate({ parts: g(1940), qualifier: 'exact' })).toBe('1940');
    expect(formatFamilyDate({ parts: g(1950), rangeEnd: g(1955) })).toBe('between 1950 and 1955');
  });

  it('writes Hindu dates', () => {
    expect(formatFamilyDate({ parts: { calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 5 } })).toBe('Bhadrapada Krishna 5');
    expect(formatFamilyDate({ parts: { calendar: 'hindu-purnimanta', masa: 'shravana', adhik: true, paksha: 'shukla', tithi: 10, year: 2080 } })).toBe('Adhik Shravana Shukla 10, VS 2080');
    expect(formatFamilyDate({ parts: { calendar: 'hindu-amanta', year: 2080 } })).toBe('VS 2080');
    expect(formatFamilyDate({ parts: { calendar: 'hindu-amanta', masa: 'chaitra' }, qualifier: 'about' })).toBe('about Chaitra');
  });

  it('writes other calendars', () => {
    expect(formatFamilyDate({ parts: { calendar: 'hijri', year: 1445, month: 9, day: 10 } })).toBe('10 Ramadan 1445 AH');
    expect(formatFamilyDate({ parts: { calendar: 'bikram-sambat', year: 2081, month: 1, day: 5 } })).toBe('5 Baishakh 2081 BS');
    expect(formatFamilyDate({ parts: { calendar: 'bangla', year: 1431, month: 1 } })).toBe('Boishakh 1431 Bangabda');
    expect(formatFamilyDate({ parts: { calendar: 'chinese-lunar', year: 2023, month: 2, leapMonth: true, day: 15 } })).toBe('Chinese lunar 2023, leap month 2, day 15');
    expect(formatFamilyDate({ parts: { calendar: 'hebrew', year: 5784, month: 7, day: 1 } })).toBe('Hebrew 5784, month 7, day 1');
  });

  it('falls back to the original text or "unknown"', () => {
    expect(formatFamilyDate({ parts: { calendar: 'gregorian' }, original: 'when the old house burned' })).toBe('when the old house burned');
    expect(formatFamilyDate({ parts: { calendar: 'gregorian' } })).toBe('unknown');
  });

  it('uses Intl for Gregorian dates in other locales', () => {
    const text = formatFamilyDate({ parts: g(1950, 3, 14), qualifier: 'about' }, 'de-DE');
    expect(text).toBe('about 14. März 1950');
    expect(formatFamilyDate({ parts: g(1950, 3, 14) }, 'en-IN')).toBe('14 March 1950');
    expect(formatFamilyDate({ parts: g(1950, 3, 14) }, 'not a locale!!')).toBe('14 March 1950');
  });
});

describe('parse/format round trip (property)', () => {
  const arbGregorian: fc.Arbitrary<FamilyDate> = fc
    .record({
      year: fc.integer({ min: 1000, max: 2100 }),
      month: fc.option(fc.integer({ min: 1, max: 12 }), { nil: undefined }),
      day: fc.integer({ min: 1, max: 31 }),
      qualifier: fc.constantFrom(undefined, 'about', 'before', 'after', 'estimated', 'calculated' as const),
    })
    .map(({ year, month, day, qualifier }) => {
      const p: DateParts = { calendar: 'gregorian', year };
      if (month !== undefined) {
        p.month = month;
        p.day = Math.min(day, daysInMonth(year, month));
      }
      const d: FamilyDate = { parts: p };
      if (qualifier) d.qualifier = qualifier;
      return d;
    });

  const arbHindu: fc.Arbitrary<FamilyDate> = fc
    .record({
      masa: fc.constantFrom<Masa>(...MASAS),
      paksha: fc.constantFrom('shukla' as const, 'krishna' as const),
      tithi: fc.integer({ min: 1, max: 15 }),
      adhik: fc.boolean(),
      year: fc.option(fc.integer({ min: 1900, max: 2200 }), { nil: undefined }),
    })
    .map(({ masa, paksha, tithi, adhik, year }) => {
      const p: DateParts = { calendar: 'hindu-amanta', masa, paksha, tithi };
      if (adhik) p.adhik = true;
      if (year !== undefined) p.year = year;
      return { parts: p };
    });

  it('parse(format(d)) restores the parts and qualifier', () => {
    fc.assert(
      fc.property(fc.oneof(arbGregorian, arbHindu), (d) => {
        const text = formatFamilyDate(d);
        const back = parseFamilyDate(text);
        expect(back?.parts, text).toEqual(d.parts);
        expect(back?.qualifier).toBe(d.qualifier);
        expect(back?.original).toBe(text);
      }),
      { numRuns: 400 },
    );
  });
});

describe('review regressions: parse/format', () => {
  it('does not treat Object.prototype keys as month, masa, paksha or tithi words', () => {
    // Plain-object lookup tables used to resolve "constructor" / "__proto__" through the prototype chain.
    for (const t of ['constructor', '__proto__', 'constructor 1950', '14 constructor 1950', 'Shukla constructor 5', 'valueOf', 'toString 1950']) {
      expect(parseFamilyDate(t), t).toBeNull();
    }
  });

  it('accepts a trailing full stop after a numeric date', () => {
    expect(parts('1950.')).toEqual({ calendar: 'gregorian', year: 1950 });
    expect(parts('14.3.1950.')).toEqual({ calendar: 'gregorian', year: 1950, month: 3, day: 14 });
  });

  it('does not render a day that the month does not have', () => {
    const april31 = { parts: { calendar: 'gregorian' as const, year: 1950, month: 4, day: 31 } };
    expect(formatFamilyDate(april31)).toBe('April 1950');
    // Intl used to roll 31 April over to 1 May.
    expect(formatFamilyDate(april31, 'fr')).not.toMatch(/mai/);
    expect(formatFamilyDate({ parts: { calendar: 'gregorian', month: 2, day: 30 } })).toBe('February');
    expect(formatFamilyDate({ parts: { calendar: 'gregorian', month: 2, day: 29 } })).toBe('29 February');
  });

  it('ignores qualifiers that are not DateQualifier values (stored data is untrusted)', () => {
    const d = { parts: { calendar: 'gregorian' as const, year: 1950 }, qualifier: 'constructor' as never };
    expect(formatFamilyDate(d)).toBe('1950');
  });
});
