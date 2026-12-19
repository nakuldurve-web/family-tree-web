import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  addDays, compareDays, dayOfWeek, daysBetween, daysInMonth, formatIsoDay, fromJulianDay, isLeapYear, isValidGregorian,
  parseIsoDay, toJulianDay,
} from '../src/index';
import type { GregorianDay } from '../src/index';

const arbDay = (minYear = -4000, maxYear = 4000): fc.Arbitrary<GregorianDay> =>
  fc
    .record({ year: fc.integer({ min: minYear, max: maxYear }), month: fc.integer({ min: 1, max: 12 }), day: fc.integer({ min: 1, max: 31 }) })
    // `|| 0` folds a shrunk -0 into 0 so deep equality is not tripped by Object.is.
    .map((d) => ({ year: d.year || 0, month: d.month, day: Math.min(d.day, daysInMonth(d.year, d.month)) }));

describe('leap years and validation', () => {
  it('applies the Gregorian leap rule', () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2023)).toBe(false);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(isLeapYear(0)).toBe(true); // 1 BC
    expect(isLeapYear(-4)).toBe(true);
    expect(isLeapYear(-1)).toBe(false);
  });

  it('knows month lengths', () => {
    expect(daysInMonth(2023, 2)).toBe(28);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2024, 4)).toBe(30);
    expect(daysInMonth(2024, 12)).toBe(31);
    expect(daysInMonth(2024, 13)).toBe(0);
  });

  it('validates days', () => {
    expect(isValidGregorian({ year: 2024, month: 2, day: 29 })).toBe(true);
    expect(isValidGregorian({ year: 2023, month: 2, day: 29 })).toBe(false);
    expect(isValidGregorian({ year: 1900, month: 2, day: 29 })).toBe(false);
    expect(isValidGregorian({ year: 2024, month: 4, day: 31 })).toBe(false);
    expect(isValidGregorian({ year: 2024, month: 0, day: 1 })).toBe(false);
    expect(isValidGregorian({ year: 2024, month: 1, day: 0 })).toBe(false);
    expect(isValidGregorian({ year: 2024.5, month: 1, day: 1 })).toBe(false);
    expect(isValidGregorian({ year: Number.NaN, month: 1, day: 1 })).toBe(false);
    expect(isValidGregorian(null as unknown as GregorianDay)).toBe(false);
  });
});

describe('Julian day numbers', () => {
  it('matches known anchors', () => {
    expect(toJulianDay({ year: 2000, month: 1, day: 1 })).toBe(2451545);
    expect(toJulianDay({ year: 1858, month: 11, day: 17 })).toBe(2400001); // MJD 0 (noon)
    expect(toJulianDay({ year: -4713, month: 11, day: 24 })).toBe(0); // proleptic Gregorian epoch of JD
    expect(fromJulianDay(2451545)).toEqual({ year: 2000, month: 1, day: 1 });
    expect(fromJulianDay(0)).toEqual({ year: -4713, month: 11, day: 24 });
  });

  it('round-trips (property)', () => {
    fc.assert(fc.property(arbDay(), (d) => {
      expect(fromJulianDay(toJulianDay(d))).toEqual(d);
    }));
  });

  it('is consecutive across month and year ends (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -1_000_000, max: 4_000_000 }), (j) => {
        const a = fromJulianDay(j);
        const b = fromJulianDay(j + 1);
        expect(isValidGregorian(a)).toBe(true);
        expect(compareDays(a, b)).toBe(-1);
      }),
    );
  });

  it('rejects non-integer JDNs and invalid days', () => {
    expect(() => fromJulianDay(1.5)).toThrow(RangeError);
    expect(() => toJulianDay({ year: 2023, month: 2, day: 29 })).toThrow(RangeError);
  });
});

describe('day arithmetic', () => {
  it('adds days across boundaries', () => {
    expect(addDays({ year: 2023, month: 12, day: 31 }, 1)).toEqual({ year: 2024, month: 1, day: 1 });
    expect(addDays({ year: 2024, month: 2, day: 28 }, 1)).toEqual({ year: 2024, month: 2, day: 29 });
    expect(addDays({ year: 2023, month: 2, day: 28 }, 1)).toEqual({ year: 2023, month: 3, day: 1 });
    expect(addDays({ year: 2024, month: 3, day: 1 }, -1)).toEqual({ year: 2024, month: 2, day: 29 });
    expect(addDays({ year: 1, month: 1, day: 1 }, -1)).toEqual({ year: 0, month: 12, day: 31 });
    expect(addDays({ year: 2024, month: 1, day: 1 }, 366)).toEqual({ year: 2025, month: 1, day: 1 });
  });

  it('rejects bad input', () => {
    expect(() => addDays({ year: 2024, month: 2, day: 30 }, 1)).toThrow(RangeError);
    expect(() => addDays({ year: 2024, month: 2, day: 1 }, 0.5)).toThrow(RangeError);
    expect(() => daysBetween({ year: 2024, month: 2, day: 30 }, { year: 2024, month: 1, day: 1 })).toThrow(RangeError);
  });

  it('daysBetween is signed and inverts addDays (property)', () => {
    expect(daysBetween({ year: 2024, month: 1, day: 1 }, { year: 2025, month: 1, day: 1 })).toBe(366);
    expect(daysBetween({ year: 2025, month: 1, day: 1 }, { year: 2024, month: 1, day: 1 })).toBe(-366);
    fc.assert(
      fc.property(arbDay(), fc.integer({ min: -200_000, max: 200_000 }), (d, n) => {
        const e = addDays(d, n);
        expect(daysBetween(d, e)).toBe(n);
        expect(addDays(e, -n)).toEqual(d);
        expect(compareDays(d, e)).toBe(n === 0 ? 0 : n > 0 ? -1 : 1);
      }),
    );
  });

  it('compareDays orders like the day count (property)', () => {
    fc.assert(
      fc.property(arbDay(), arbDay(), (a, b) => {
        expect(compareDays(a, b)).toBe(Math.sign(toJulianDay(a) - toJulianDay(b)));
        expect(compareDays(a, b)).toBe(-compareDays(b, a));
      }),
    );
  });

  it('computes weekdays', () => {
    expect(dayOfWeek({ year: 2024, month: 1, day: 1 })).toBe(1); // Monday
    expect(dayOfWeek({ year: 2000, month: 1, day: 1 })).toBe(6); // Saturday
    expect(dayOfWeek({ year: 1969, month: 7, day: 20 })).toBe(0); // Sunday
  });
});

describe('ISO text', () => {
  it('formats and parses', () => {
    expect(formatIsoDay({ year: 2024, month: 3, day: 5 })).toBe('2024-03-05');
    expect(formatIsoDay({ year: 33, month: 1, day: 1 })).toBe('0033-01-01');
    expect(formatIsoDay({ year: -44, month: 3, day: 15 })).toBe('-000044-03-15');
    expect(parseIsoDay('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseIsoDay('2023-02-29')).toBeNull();
    expect(parseIsoDay('2024-2-1')).toBeNull();
  });

  it('round-trips (property)', () => {
    fc.assert(fc.property(arbDay(-9999, 9999), (d) => {
      expect(parseIsoDay(formatIsoDay(d))).toEqual(d);
    }));
  });
});
