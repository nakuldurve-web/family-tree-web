import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DEFAULT_HINDU_CONTEXT, ageOn, approxOf, compareFamilyDates } from '../src/index';
import type { DateQualifier, FamilyDate } from '../src/index';

const g = (year?: number, month?: number, day?: number, extra: Partial<FamilyDate> = {}): FamilyDate => {
  const parts: FamilyDate['parts'] = { calendar: 'gregorian' };
  if (year !== undefined) parts.year = year;
  if (month !== undefined) parts.month = month;
  if (day !== undefined) parts.day = day;
  return { parts, ...extra };
};

const pune = { location: { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata' } };

describe('approxOf', () => {
  it('prefers a stored approximation', () => {
    expect(approxOf({ parts: { calendar: 'hijri', year: 1400 }, approx: { year: 1980, month: 5 } })).toEqual({ year: 1980, month: 5 });
  });

  it('ignores a malformed stored approximation', () => {
    expect(approxOf(g(1950, 3, 14, { approx: { year: Number.NaN } }))).toEqual({ year: 1950, month: 3, day: 14 });
  });

  it('reads Gregorian parts to the precision available', () => {
    expect(approxOf(g(1950, 3, 14))).toEqual({ year: 1950, month: 3, day: 14 });
    expect(approxOf(g(1950, 3))).toEqual({ year: 1950, month: 3 });
    expect(approxOf(g(1950))).toEqual({ year: 1950 });
    expect(approxOf(g(1950, 2, 30))).toEqual({ year: 1950, month: 2 });
    expect(approxOf(g(undefined, 3, 14))).toBeNull();
  });

  it('converts complete Hindu dates (default reference: Ujjain)', () => {
    const ganesh: FamilyDate = { parts: { calendar: 'hindu-amanta', year: 2081, masa: 'bhadrapada', paksha: 'shukla', tithi: 4 } };
    expect(approxOf(ganesh, pune)).toEqual({ year: 2024, month: 9, day: 7 });
    expect(approxOf(ganesh)).toEqual({ year: 2024, month: 9, day: 7 });
  });

  it('estimates incomplete Hindu dates', () => {
    expect(approxOf({ parts: { calendar: 'hindu-amanta', year: 2081 } })).toEqual({ year: 2024 });
    expect(approxOf({ parts: { calendar: 'hindu-amanta', year: 2081, masa: 'magha' } })).toEqual({ year: 2025, month: 2 });
    expect(approxOf({ parts: { calendar: 'hindu-amanta', year: 2081, masa: 'bhadrapada' } })).toEqual({ year: 2024, month: 9 });
    expect(approxOf({ parts: { calendar: 'hindu-purnimanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 5 } })).toBeNull();
  });

  it('gives year-level estimates for calendars without an engine', () => {
    expect(approxOf({ parts: { calendar: 'hijri', year: 1445 } })).toEqual({ year: 2023 });
    expect(approxOf({ parts: { calendar: 'hijri', year: 1445, month: 9 } })).toEqual({ year: 2024 });
    expect(approxOf({ parts: { calendar: 'hebrew', year: 5784 } })).toEqual({ year: 2024 });
    expect(approxOf({ parts: { calendar: 'chinese-lunar', year: 2024, month: 8, day: 15 } })).toEqual({ year: 2024 });
    expect(approxOf({ parts: { calendar: 'bikram-sambat', year: 2081 } })).toEqual({ year: 2024 });
    expect(approxOf({ parts: { calendar: 'bikram-sambat', year: 2081, month: 11 } })).toEqual({ year: 2025 });
    expect(approxOf({ parts: { calendar: 'bangla', year: 1431 } })).toEqual({ year: 2024 });
    expect(approxOf({ parts: { calendar: 'bangla' } })).toBeNull();
  });
});

describe('compareFamilyDates', () => {
  it('orders by available precision, unknowns last', () => {
    const items: (FamilyDate | undefined)[] = [
      undefined,
      g(1950, 3, 14),
      g(1950),
      { parts: { calendar: 'gregorian' } },
      g(1949, 12, 31, { qualifier: 'before' }),
      g(1950, 3),
      g(1950, 1, 1),
      { parts: { calendar: 'hindu-amanta', year: 2007, masa: 'kartika' } }, // ~November 1950
    ];
    const sorted = [...items].sort(compareFamilyDates);
    expect(sorted.map((d) => (d ? approxOf(d) : null))).toEqual([
      { year: 1949, month: 12, day: 31 },
      { year: 1950 },
      { year: 1950, month: 1, day: 1 },
      { year: 1950, month: 3 },
      { year: 1950, month: 3, day: 14 },
      { year: 1950, month: 11 },
      null,
      null,
    ]);
  });

  it('ignores qualifiers', () => {
    const quals: DateQualifier[] = ['exact', 'about', 'before', 'after', 'calculated', 'estimated'];
    for (const q of quals) expect(compareFamilyDates(g(1950, 5, 1, { qualifier: q }), g(1950, 5, 1))).toBe(0);
  });

  const arbDate: fc.Arbitrary<FamilyDate | undefined> = fc.oneof(
    fc.constant(undefined),
    fc.record({
      year: fc.option(fc.integer({ min: 1900, max: 1905 }), { nil: undefined }),
      month: fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }),
      day: fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }),
    }).map(({ year, month, day }) => g(year, month, day)),
  );

  it('is a consistent total preorder (property)', () => {
    fc.assert(
      fc.property(arbDate, arbDate, arbDate, (a, b, c) => {
        const ab = compareFamilyDates(a, b);
        expect(ab === 0 ? 0 : ab).toBe(-compareFamilyDates(b, a) || 0);
        expect(compareFamilyDates(a, a)).toBe(0);
        if (ab <= 0 && compareFamilyDates(b, c) <= 0) expect(compareFamilyDates(a, c)).toBeLessThanOrEqual(0);
      }),
      { numRuns: 500 },
    );
  });
});

describe('ageOn', () => {
  const on = (y: number, m: number, d: number) => ({ year: y, month: m, day: d });

  it('counts whole years for full dates', () => {
    expect(ageOn(g(1950, 3, 14), on(2000, 3, 13))).toBe(49);
    expect(ageOn(g(1950, 3, 14), on(2000, 3, 14))).toBe(50);
    expect(ageOn(g(2000, 2, 29), on(2001, 2, 28))).toBe(0);
    expect(ageOn(g(2000, 2, 29), on(2001, 3, 1))).toBe(1);
    expect(ageOn(g(2000, 2, 29), on(2004, 2, 29))).toBe(4);
  });

  it('gives the age certainly reached for partial dates', () => {
    expect(ageOn(g(1950), on(2000, 6, 1))).toBe(49);
    expect(ageOn(g(1950), on(2000, 12, 31))).toBe(50);
    expect(ageOn(g(1950, 6), on(2000, 6, 15))).toBe(49);
    expect(ageOn(g(1950, 6), on(2000, 6, 30))).toBe(50);
    expect(ageOn(g(1950, 6), on(2000, 7, 1))).toBe(50);
    expect(ageOn(g(2026), on(2026, 3, 1))).toBe(0);
  });

  it('uses the end of a range', () => {
    expect(ageOn(g(1950, undefined, undefined, { rangeEnd: { calendar: 'gregorian', year: 1955 } }), on(2000, 12, 31))).toBe(45);
  });

  it('returns null when unknown or before birth', () => {
    expect(ageOn(undefined, on(2000, 1, 1))).toBeNull();
    expect(ageOn({ parts: { calendar: 'gregorian' } }, on(2000, 1, 1))).toBeNull();
    expect(ageOn(g(2000, 5, 10), on(2000, 5, 9))).toBeNull();
    expect(ageOn(g(2001), on(2000, 5, 9))).toBeNull();
    expect(ageOn(g(2000, 5, 10), on(2000, 5, 10))).toBe(0);
  });

  it('works with Hindu birth dates', () => {
    const birth: FamilyDate = { parts: { calendar: 'hindu-amanta', year: 2081, masa: 'bhadrapada', paksha: 'shukla', tithi: 4 } }; // 2024-09-07
    expect(ageOn(birth, on(2025, 9, 6))).toBe(0);
    expect(ageOn(birth, on(2025, 9, 7))).toBe(1);
  });

  it('rejects an invalid reference day', () => {
    expect(() => ageOn(g(1950), { year: 2023, month: 2, day: 29 })).toThrow(RangeError);
  });

  it('never exceeds the plain year difference and is monotone (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1900, max: 2000 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }),
        fc.integer({ min: 0, max: 36500 }),
        (y, m, d, offset) => {
          const birth = g(y, m, d);
          const t = new Date(Date.UTC(y, m - 1, d) + offset * 86_400_000);
          const day = { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
          const age = ageOn(birth, day)!;
          expect(age).toBeGreaterThanOrEqual(0);
          expect(age).toBeLessThanOrEqual(day.year - y);
          expect(age).toBeGreaterThanOrEqual(day.year - y - 1);
          expect(ageOn(g(y), day)!).toBeLessThanOrEqual(age);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('review regressions: out-of-range Hindu years', () => {
  const far = (year: number): FamilyDate => ({ parts: { calendar: 'hindu-amanta', year, masa: 'chaitra', paksha: 'shukla', tithi: 1 } });

  it('approxOf falls back to an estimate instead of throwing', () => {
    // A typo such as "VS 20800" or garbage like 1e9 must not crash sorting.
    expect(approxOf(far(20800))).toEqual({ year: 20743, month: 4 });
    expect(approxOf(far(99999))).toEqual({ year: 99942, month: 4 });
    expect(approxOf(far(1e9))).toEqual({ year: 1e9 - 57, month: 4 });
  });

  it('compareFamilyDates and ageOn never throw on such data', () => {
    const items: (FamilyDate | undefined)[] = [far(1e9), g(1950), far(20800), undefined, far(2007)];
    expect(() => [...items].sort(compareFamilyDates)).not.toThrow();
    expect([...items].sort(compareFamilyDates)[0]).toEqual(g(1950));
    expect(ageOn(far(99999), { year: 2000, month: 1, day: 1 })).toBeNull();
  });
});

describe('review regressions: shared default context', () => {
  it('DEFAULT_HINDU_CONTEXT cannot be mutated by a consumer (it silently changes every sort key)', () => {
    const loc = DEFAULT_HINDU_CONTEXT.location as { lat: number };
    expect(() => {
      loc.lat = 0;
    }).toThrow(TypeError);
    expect(DEFAULT_HINDU_CONTEXT.location.lat).toBeCloseTo(23.1765, 4);
  });
});

describe('review regressions: reversed ranges', () => {
  it('ageOn uses the later bound even when a range was typed backwards', () => {
    const on = { year: 2000, month: 12, day: 31 };
    const forward = g(1950, undefined, undefined, { rangeEnd: { calendar: 'gregorian', year: 1955 } });
    const backward = g(1955, undefined, undefined, { rangeEnd: { calendar: 'gregorian', year: 1950 } });
    expect(ageOn(forward, on)).toBe(45);
    // parseFamilyDate accepts "BET 1955 AND 1950"; the certainly-reached age must not become 50.
    expect(ageOn(backward, on)).toBe(45);
    expect(ageOn(g(1950, 6, 1, { rangeEnd: { calendar: 'gregorian', year: 1950, month: 3 } }), { year: 2000, month: 5, day: 1 })).toBe(49);
  });
});
