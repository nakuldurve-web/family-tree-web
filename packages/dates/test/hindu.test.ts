import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  addDays, daysBetween, daysInMonth, findTithiDay, fromGregorian, hinduDateOf, hinduDayInfo, lunarMonth,
  lunationsOfVikramYear, observanceMoment, parseIsoDay, tithiEndAfter, tithiIndexAt, toGregorian,
} from '../src/index';
import type { CalendarContext, GregorianDay, HinduParts, Masa, Paksha } from '../src/index';

const PUNE = { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata', label: 'Pune' };
const DELHI = { lat: 28.6139, lng: 77.209, tz: 'Asia/Kolkata', label: 'Delhi' };
const pune: CalendarContext = { location: PUNE };
const delhi: CalendarContext = { location: DELHI };

const day = (iso: string): GregorianDay => {
  const d = parseIsoDay(iso);
  if (!d) throw new Error(`bad test date ${iso}`);
  return d;
};

function amanta(year: number, masa: Masa, paksha: Paksha, tithi: number, adhik?: boolean): HinduParts {
  const p: HinduParts = { calendar: 'hindu-amanta', year, masa, paksha, tithi };
  if (adhik !== undefined) p.adhik = adhik;
  return p;
}

describe('festival vectors (sunrise tithi, exact)', () => {
  const vectors: [string, string, Masa, Paksha, number, number][] = [
    ['Gudi Padwa', '2023-03-22', 'chaitra', 'shukla', 1, 2080],
    ['Gudi Padwa', '2024-04-09', 'chaitra', 'shukla', 1, 2081],
    ['Gudi Padwa', '2025-03-30', 'chaitra', 'shukla', 1, 2082],
    ['Ganesh Chaturthi', '2023-09-19', 'bhadrapada', 'shukla', 4, 2080],
    ['Ganesh Chaturthi', '2024-09-07', 'bhadrapada', 'shukla', 4, 2081],
    ['Ganesh Chaturthi', '2025-08-27', 'bhadrapada', 'shukla', 4, 2082],
    ['Sarva Pitri Amavasya', '2023-10-14', 'bhadrapada', 'krishna', 15, 2080],
    ['Sarva Pitri Amavasya', '2024-10-02', 'bhadrapada', 'krishna', 15, 2081],
    ['Sarva Pitri Amavasya', '2025-09-21', 'bhadrapada', 'krishna', 15, 2082],
  ];

  for (const [name, iso, masa, paksha, tithi, vs] of vectors) {
    for (const [city, ctx] of [['Pune', pune], ['Delhi', delhi]] as const) {
      it(`${name} ${iso} in ${city}`, () => {
        expect(hinduDateOf(day(iso), 'hindu-amanta', ctx)).toEqual({ calendar: 'hindu-amanta', year: vs, masa, paksha, tithi, adhik: false });
        expect(toGregorian(amanta(vs, masa, paksha, tithi), ctx)).toEqual(day(iso));
      });
    }
  }

  // Festivals often follow other observance rules (e.g. purnima at moonrise or pradosh),
  // so these only need the engine's sunrise day to be within one day of the festival.
  it('Holi purnima 2024 and Raksha Bandhan 2024 are within one day', () => {
    for (const ctx of [pune, delhi]) {
      const holi = toGregorian(amanta(2080, 'phalguna', 'shukla', 15), ctx);
      expect(Math.abs(daysBetween(day('2024-03-25'), holi!))).toBeLessThanOrEqual(1);
      const rakhi = toGregorian(amanta(2081, 'shravana', 'shukla', 15), ctx);
      expect(Math.abs(daysBetween(day('2024-08-19'), rakhi!))).toBeLessThanOrEqual(1);
    }
  });
});

describe('adhik months', () => {
  const cases: { name: string; masa: Masa; vs: number; inside: string[]; outside: string[] }[] = [
    { name: 'Adhik Shravana 2023', masa: 'shravana', vs: 2080, inside: ['2023-07-20', '2023-08-01', '2023-08-14'], outside: ['2023-07-10', '2023-08-20'] },
    { name: 'Adhik Ashvin 2020', masa: 'ashvin', vs: 2077, inside: ['2020-09-20', '2020-10-01', '2020-10-14'], outside: ['2020-09-10', '2020-10-20'] },
    { name: 'Adhik Jyeshtha 2026', masa: 'jyeshtha', vs: 2083, inside: ['2026-05-19', '2026-06-01', '2026-06-13'], outside: ['2026-05-10', '2026-06-20'] },
  ];
  for (const c of cases) {
    it(c.name, () => {
      for (const iso of c.inside) {
        const info = hinduDayInfo(day(iso), pune);
        expect(info.adhik, iso).toBe(true);
        expect(info.masaAmanta, iso).toBe(c.masa);
        expect(info.vikramSamvat).toBe(c.vs);
        expect(hinduDateOf(day(iso), 'hindu-purnimanta', pune).adhik).toBe(true);
      }
      for (const iso of c.outside) expect(hinduDayInfo(day(iso), pune).adhik, iso).toBe(false);
      // The nija month of the same name follows the adhik one.
      const after = hinduDayInfo(day(c.outside[1] as string), pune);
      expect(after.masaAmanta).toBe(c.masa);
    });
  }

  it('lists 13 months in a year with an adhik month', () => {
    const months = lunationsOfVikramYear(2080).map((n) => lunarMonth(n));
    expect(months).toHaveLength(13);
    expect(months.filter((m) => m.adhik).map((m) => m.masa)).toEqual(['shravana']);
    expect(months.map((m) => m.masa)).toEqual([
      'chaitra', 'vaishakha', 'jyeshtha', 'ashadha', 'shravana', 'shravana', 'bhadrapada', 'ashvin', 'kartika', 'margashirsha', 'pausha', 'magha', 'phalguna',
    ]);
    expect(lunationsOfVikramYear(2081)).toHaveLength(12);
  });

  it('resolves adhik and nija parts separately', () => {
    const adhikDay = toGregorian(amanta(2080, 'shravana', 'shukla', 5, true), pune);
    const nijaDay = toGregorian(amanta(2080, 'shravana', 'shukla', 5), pune);
    expect(adhikDay).toEqual(day('2023-07-23'));
    expect(nijaDay).toEqual(day('2023-08-21')); // Nag Panchami 2023
    expect(toGregorian(amanta(2080, 'shravana', 'shukla', 5, false), pune)).toEqual(nijaDay);
    // No adhik Bhadrapada in VS 2080.
    expect(toGregorian(amanta(2080, 'bhadrapada', 'shukla', 5, true), pune)).toBeNull();
  });

  it('flags kshaya masa (two sankrantis) in early 1983', () => {
    // VS 2039 (1982-83): adhik Ashvin, a kshaya month, adhik Phalguna.
    const months = lunationsOfVikramYear(2039).map((n) => lunarMonth(n));
    const kshaya = months.filter((m) => m.kshayaMasa);
    expect(kshaya).toHaveLength(1);
    expect(kshaya[0]?.masa).toBe('pausha');
    expect(kshaya[0]?.kshayaMasa).toBe('magha');
    // A year with a kshaya month also has adhik months to compensate.
    expect(months.some((m) => m.adhik)).toBe(true);
    // The skipped name resolves to the merged month.
    expect(months.filter((m) => m.adhik).map((m) => m.masa)).toEqual(['ashvin', 'phalguna']);
    const merged = toGregorian(amanta(2039, 'magha', 'shukla', 5), pune);
    const viaPausha = toGregorian(amanta(2039, 'pausha', 'shukla', 5), pune);
    expect(merged).not.toBeNull();
    expect(merged).toEqual(viaPausha);
    expect(hinduDayInfo(merged!, pune).kshayaMasa).toBe('magha');
    // 1963-64 had the same pattern: adhik Kartika, kshaya month, then adhik Chaitra opening VS 2021.
    const y1963 = lunationsOfVikramYear(2020).map((n) => lunarMonth(n));
    expect(y1963.filter((m) => m.kshayaMasa).map((m) => m.kshayaMasa)).toEqual(['margashirsha']);
    expect(lunarMonth(lunationsOfVikramYear(2021)[0] as number)).toMatchObject({ masa: 'chaitra', adhik: true });
  });
});

describe('purnimanta naming', () => {
  it('renames the krishna paksha after the next month', () => {
    // Amanta Bhadrapada krishna = purnimanta Ashvin krishna.
    expect(hinduDateOf(day('2024-10-02'), 'hindu-purnimanta', pune)).toEqual({
      calendar: 'hindu-purnimanta', year: 2081, masa: 'ashvin', paksha: 'krishna', tithi: 15, adhik: false,
    });
    // Shukla paksha keeps the amanta name.
    expect(hinduDateOf(day('2024-09-07'), 'hindu-purnimanta', pune).masa).toBe('bhadrapada');
    const info = hinduDayInfo(day('2024-10-02'), pune);
    expect(info.masaAmanta).toBe('bhadrapada');
    expect(info.masaPurnimanta).toBe('ashvin');
  });

  it('puts purnimanta Chaitra krishna at the end of the old Vikram year', () => {
    // 2024-03-28 is amanta Phalguna krishna (VS 2080), purnimanta Chaitra krishna.
    const p = hinduDateOf(day('2024-03-28'), 'hindu-purnimanta', pune);
    expect(p.masa).toBe('chaitra');
    expect(p.paksha).toBe('krishna');
    expect(p.year).toBe(2080);
    expect(toGregorian(p, pune)).toEqual(day('2024-03-28'));
  });

  it('labels the krishna paksha before an adhik month by the adhik name but not as adhik', () => {
    // Amanta Ashadha krishna 2023 is followed by Adhik Shravana.
    const p = hinduDateOf(day('2023-07-07'), 'hindu-purnimanta', pune);
    expect(p).toMatchObject({ masa: 'shravana', paksha: 'krishna', adhik: false });
    const q = hinduDateOf(day('2023-08-06'), 'hindu-purnimanta', pune);
    expect(q).toMatchObject({ masa: 'shravana', paksha: 'krishna', adhik: true });
    expect(toGregorian(p, pune)).toEqual(day('2023-07-07'));
    expect(toGregorian(q, pune)).toEqual(day('2023-08-06'));
  });
});

describe('Vikram Samvat', () => {
  it('years are contiguous, open with Chaitra and agree with hinduDayInfo, 1700-2700 CE (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1757, max: 2757 }), (vs) => {
        const months = lunationsOfVikramYear(vs);
        expect([12, 13]).toContain(months.length);
        expect(lunarMonth(months[0]!).masa).toBe('chaitra');
        expect(lunarMonth(months[months.length - 1]!).masa).toBe('phalguna');
        expect(lunationsOfVikramYear(vs + 1)[0]).toBe(months[months.length - 1]! + 1);
        // A day in the middle of the year reports this year.
        const mid = lunarMonth(months[6]!);
        const d = new Date((mid.start.getTime() + mid.end.getTime()) / 2);
        const civil = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
        expect(hinduDayInfo(civil, pune).vikramSamvat).toBe(vs);
      }),
      { numRuns: 25 },
    );
  });

  it('changes at Chaitra shukla pratipada', () => {
    expect(hinduDayInfo(day('2024-04-08'), pune).vikramSamvat).toBe(2080); // amavasya
    expect(hinduDayInfo(day('2024-04-09'), pune).vikramSamvat).toBe(2081); // Gudi Padwa
    expect(hinduDayInfo(day('2024-01-15'), pune).vikramSamvat).toBe(2080); // Gregorian year + 56 before Chaitra
    expect(hinduDayInfo(day('2024-12-31'), pune).vikramSamvat).toBe(2081); // + 57 after
  });
});

describe('kshaya and vriddhi tithis', () => {
  /** First day in [from, from + n) satisfying `pred`. */
  function find(from: string, n: number, pred: (d: GregorianDay) => boolean): GregorianDay {
    let d = day(from);
    for (let i = 0; i < n; i++, d = addDays(d, 1)) if (pred(d)) return d;
    throw new Error('not found');
  }

  it('reports a kshaya tithi only when it starts and ends between two sunrises', () => {
    const d = find('2024-01-01', 120, (x) => hinduDayInfo(x, pune).kshayaTithiIndex !== undefined);
    const info = hinduDayInfo(d, pune);
    const next = hinduDayInfo(addDays(d, 1), pune);
    const k = info.kshayaTithiIndex!;
    expect(k).toBe((info.tithiIndex % 30) + 1);
    expect(next.tithiIndex).toBe((k % 30) + 1);
    // The skipped tithi starts when the current one ends, after this sunrise, and ends before the next sunrise.
    const kStart = info.tithiEndsAt;
    const kEnd = tithiEndAfter(k, new Date(kStart.getTime() + 1000));
    expect(kStart.getTime()).toBeGreaterThan(info.sunrise.getTime());
    expect(kEnd.getTime()).toBeLessThan(next.sunrise.getTime());
    // Resolving the kshaya tithi lands on the day during which it elapses.
    const parts = hinduDateOf(d, 'hindu-amanta', pune);
    const lunation = lunationOf(d);
    const found = findTithiDay(k === 1 ? lunation + 1 : lunation, k, PUNE, 'sunrise');
    expect(found).toEqual({ day: d, note: 'kshaya-tithi' });
    expect(parts.tithi).toBe(((info.tithiIndex - 1) % 15) + 1);
  });

  it('marks both days of a vriddhi tithi and resolves to the first', () => {
    const d = find('2024-01-01', 120, (x) => hinduDayInfo(x, pune).vriddhi === 'first');
    const first = hinduDayInfo(d, pune);
    const second = hinduDayInfo(addDays(d, 1), pune);
    expect(second.vriddhi).toBe('second');
    expect(second.tithiIndex).toBe(first.tithiIndex);
    // The tithi began before the first sunrise and ends after the second.
    expect(first.tithiEndsAt.getTime()).toBeGreaterThan(second.sunrise.getTime());
    expect(toGregorian(hinduDateOf(addDays(d, 1), 'hindu-amanta', pune), pune)).toEqual(d);
    expect(findTithiDay(lunationOf(d), first.tithiIndex, PUNE, 'sunrise')).toEqual({ day: d, note: 'vriddhi-tithi' });
  });

  function lunationOf(d: GregorianDay): number {
    const info = hinduDayInfo(d, pune);
    const months = lunationsOfVikramYear(info.vikramSamvat);
    const n = months.find((m) => lunarMonth(m).start.getTime() === info.lunarMonthStart?.getTime());
    if (n === undefined) throw new Error('lunation not found');
    return n;
  }
});

describe('observance rules', () => {
  it('aparahna is sunrise + 3.5/5 of daytime', () => {
    const d = day('2024-06-21');
    const info = hinduDayInfo(d, pune);
    const apr = observanceMoment(d, { location: PUNE, observance: 'aparahna' });
    const daytime = info.sunset!.getTime() - info.sunrise.getTime();
    expect(apr.getTime() - info.sunrise.getTime()).toBeCloseTo(0.7 * daytime, -1);
    expect(observanceMoment(d, pune).getTime()).toBe(info.sunrise.getTime());
  });

  it('uses the observance moment to name the day', () => {
    // Find a day whose tithi changes between sunrise and aparahna.
    let d = day('2024-02-01');
    for (let i = 0; i < 60; i++, d = addDays(d, 1)) {
      const sr = hinduDayInfo(d, pune);
      const ap = hinduDayInfo(d, { location: PUNE, observance: 'aparahna' });
      expect(ap.tithiIndex).toBe(tithiIndexAt(ap.observedAt!));
      expect(sr.tithiIndex).toBe(tithiIndexAt(sr.sunrise));
      if (ap.tithiIndex !== sr.tithiIndex) {
        expect(sr.tithiEndsAt.getTime()).toBeLessThan(ap.observedAt!.getTime());
        return;
      }
    }
    throw new Error('expected a day whose tithi changes before aparahna');
  });

  it('rejects unknown observances and bad locations', () => {
    expect(() => hinduDayInfo(day('2024-01-01'), { location: PUNE, observance: 'noon' as never })).toThrow(RangeError);
    expect(() => hinduDayInfo(day('2024-01-01'), { location: { ...PUNE, lat: 95 } })).toThrow(RangeError);
    expect(() => hinduDayInfo(day('2024-01-01'), { location: { ...PUNE, tz: 'Bad/Zone' } })).toThrow(RangeError);
    expect(() => hinduDayInfo({ year: 2023, month: 2, day: 29 }, pune)).toThrow(RangeError);
  });
});

describe('hinduDayInfo shape', () => {
  it('fills the contract fields consistently', () => {
    const info = hinduDayInfo(day('2024-09-07'), pune);
    expect(info.day).toEqual(day('2024-09-07'));
    expect(info.tithiIndex).toBe(4);
    expect(info.paksha).toBe('shukla');
    expect(info.tithi).toBe(4);
    expect(info.tithiEndsAt.getTime()).toBeGreaterThan(info.sunrise.getTime());
    expect(info.lunarMonthStart!.getTime()).toBeLessThan(info.sunrise.getTime());
    expect(info.lunarMonthEnd!.getTime()).toBeGreaterThan(info.sunrise.getTime());
  });

  it('paksha and tithi follow the index (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 365 * 100 }), (offset) => {
        const d = addDays({ year: 1950, month: 1, day: 1 }, offset);
        const info = hinduDayInfo(d, pune);
        expect(info.paksha).toBe(info.tithiIndex <= 15 ? 'shukla' : 'krishna');
        expect(info.tithi).toBe(((info.tithiIndex - 1) % 15) + 1);
        expect(info.tithiIndex).toBe(tithiIndexAt(info.sunrise));
      }),
      { numRuns: 100 },
    );
  });
});

describe('round trip', () => {
  const arbDay = fc
    .record({ year: fc.integer({ min: 1950, max: 2050 }), month: fc.integer({ min: 1, max: 12 }), day: fc.integer({ min: 1, max: 31 }) })
    .map((d) => ({ ...d, day: Math.min(d.day, daysInMonth(d.year, d.month)) }));

  for (const calendar of ['hindu-amanta', 'hindu-purnimanta'] as const) {
    for (const observance of ['sunrise', 'aparahna'] as const) {
      it(`toGregorian(hinduDateOf(day)) === day for ${calendar}/${observance}, except the second day of a vriddhi (property)`, () => {
        const ctx: CalendarContext = { location: PUNE, observance };
        fc.assert(
          fc.property(arbDay, (d) => {
            const parts = hinduDateOf(d, calendar, ctx);
            const back = toGregorian(parts, ctx);
            expect(back).not.toBeNull();
            const diff = daysBetween(d, back!);
            if (hinduDayInfo(d, ctx).vriddhi === 'second') expect(diff).toBe(-1);
            else expect(diff).toBe(0);
          }),
          { numRuns: 150 },
        );
      });
    }
  }

  it('fromGregorian/toGregorian dispatch to the Hindu engine', () => {
    const parts = fromGregorian(day('2024-09-07'), 'hindu-amanta', pune);
    expect(parts).toEqual({ calendar: 'hindu-amanta', year: 2081, masa: 'bhadrapada', paksha: 'shukla', tithi: 4, adhik: false });
    expect(toGregorian(parts, pune)).toEqual(day('2024-09-07'));
  });

  it('returns null for insufficient or invalid parts', () => {
    expect(toGregorian({ calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'shukla', tithi: 4 }, pune)).toBeNull();
    expect(toGregorian({ calendar: 'hindu-amanta', year: 2081, paksha: 'shukla', tithi: 4 }, pune)).toBeNull();
    expect(toGregorian({ calendar: 'hindu-amanta', year: 2081, masa: 'bhadrapada', tithi: 4 }, pune)).toBeNull();
    expect(toGregorian({ calendar: 'hindu-amanta', year: 2081, masa: 'bhadrapada', paksha: 'shukla' }, pune)).toBeNull();
    expect(toGregorian(amanta(2081, 'bhadrapada', 'shukla', 16), pune)).toBeNull();
    expect(toGregorian(amanta(2081, 'bhadrapada', 'shukla', 0), pune)).toBeNull();
    expect(toGregorian({ calendar: 'hindu-amanta', year: 2081, masa: 'bogus' as Masa, paksha: 'shukla', tithi: 4 }, pune)).toBeNull();
  });
});

describe('performance', () => {
  it('scans a full year well under a second', () => {
    const ctx: CalendarContext = { location: { lat: 19.076, lng: 72.8777, tz: 'Asia/Kolkata' } }; // Mumbai: cold cache
    const t0 = performance.now();
    let d = day('2031-01-01');
    for (let i = 0; i < 365; i++, d = addDays(d, 1)) hinduDayInfo(d, ctx);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('review regressions: supported range', () => {
  it('toGregorian returns null (not an astronomy search error) for Vikram years far outside the supported range', () => {
    expect(toGregorian(amanta(99999, 'chaitra', 'shukla', 1), pune)).toBeNull();
    expect(toGregorian(amanta(-50000, 'chaitra', 'shukla', 1), pune)).toBeNull();
    expect(toGregorian(amanta(1e9, 'chaitra', 'shukla', 1), pune)).toBeNull();
  });

  it('hinduDayInfo and lunationsOfVikramYear reject far years with a clear RangeError', () => {
    expect(() => hinduDayInfo({ year: 20000, month: 1, day: 1 }, pune)).toThrow(/outside the supported range/);
    expect(() => hinduDayInfo({ year: 20000, month: 1, day: 1 }, pune)).toThrow(RangeError);
    expect(() => lunationsOfVikramYear(99999)).toThrow(RangeError);
  });

  it('is internally consistent across the whole supported range (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -2000 + 57, max: 5000 + 56 }), fc.constantFrom<Masa>('chaitra', 'ashvin', 'phalguna'), (vs, masa) => {
        const months = lunationsOfVikramYear(vs);
        expect([12, 13]).toContain(months.length);
        const d = toGregorian(amanta(vs, masa, 'shukla', 8), pune);
        expect(d).not.toBeNull();
        expect(hinduDateOf(d!, 'hindu-amanta', pune)).toMatchObject({ year: vs, masa, paksha: 'shukla' });
      }),
      { numRuns: 40 },
    );
  });
});

describe('review regressions: range boundaries', () => {
  it('hinduDateOf at both ends of the supported Gregorian range names a year toGregorian accepts', () => {
    for (const d of [{ year: -2000, month: 1, day: 2 }, { year: 5000, month: 12, day: 30 }]) {
      const p = hinduDateOf(d, 'hindu-amanta', pune);
      const back = toGregorian(p, pune);
      expect(back, JSON.stringify(p)).not.toBeNull();
      expect(Math.abs(daysBetween(d, back!))).toBeLessThanOrEqual(1);
    }
  });
});
