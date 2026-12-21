import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  CalendarNotAvailableError, addDays, compareDays, daysBetween, hinduDateOf, hinduDayInfo, lunarMonthAt, nextOccurrences,
  occurrencesBetween, parseIsoDay,
} from '../src/index';
import type { CalendarContext, GregorianDay, Masa, Occurrence, Paksha, RecurrenceRule } from '../src/index';

const PUNE = { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata' };
const pune: CalendarContext = { location: PUNE };
const day = (iso: string): GregorianDay => parseIsoDay(iso)!;
const iso = (d: GregorianDay) => `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
const dates = (occ: Occurrence[]) => occ.map((o) => iso(o.date));

function tithiRule(masa: Masa, paksha: Paksha, tithi: number, extra: Partial<Extract<RecurrenceRule, { kind: 'yearly-tithi' }>> = {}): RecurrenceRule {
  return { kind: 'yearly-tithi', calendar: 'hindu-amanta', masa, paksha, tithi, observance: 'sunrise', adhikPolicy: 'nija', ...extra };
}

describe('yearly-gregorian', () => {
  it('repeats on the same date', () => {
    const occ = nextOccurrences({ kind: 'yearly-gregorian', month: 3, day: 14 }, day('2024-03-15'), 3, pune);
    expect(dates(occ)).toEqual(['2025-03-14', '2026-03-14', '2027-03-14']);
    expect(occ[0]?.source).toEqual({ calendar: 'gregorian', month: 3, day: 14 });
    expect(occ[0]?.note).toBeUndefined();
  });

  it('includes `from` itself', () => {
    expect(dates(nextOccurrences({ kind: 'yearly-gregorian', month: 3, day: 14 }, day('2024-03-14'), 1, pune))).toEqual(['2024-03-14']);
  });

  it('clamps 29 February to the 28th in common years', () => {
    const occ = nextOccurrences({ kind: 'yearly-gregorian', month: 2, day: 29 }, day('2023-01-01'), 3, pune);
    expect(dates(occ)).toEqual(['2023-02-28', '2024-02-29', '2025-02-28']);
    expect(occ.map((o) => o.note)).toEqual(['day-clamped', undefined, 'day-clamped']);
  });

  it('rejects impossible rules and arguments', () => {
    expect(() => nextOccurrences({ kind: 'yearly-gregorian', month: 2, day: 30 }, day('2023-01-01'), 1, pune)).toThrow(RangeError);
    expect(() => nextOccurrences({ kind: 'yearly-gregorian', month: 13, day: 1 }, day('2023-01-01'), 1, pune)).toThrow(RangeError);
    expect(() => nextOccurrences({ kind: 'yearly-gregorian', month: 1, day: 1 }, day('2023-01-01'), -1, pune)).toThrow(RangeError);
    expect(() => nextOccurrences({ kind: 'yearly-gregorian', month: 1, day: 1 }, { year: 2023, month: 2, day: 29 }, 1, pune)).toThrow(RangeError);
    expect(nextOccurrences({ kind: 'yearly-gregorian', month: 1, day: 1 }, day('2023-01-01'), 0, pune)).toEqual([]);
  });
});

describe('nth-anniversary', () => {
  it('lists the requested anniversaries in order', () => {
    const rule: RecurrenceRule = { kind: 'nth-anniversary', base: day('2000-02-29'), years: [50, 1, 25, 4, 4] };
    const occ = nextOccurrences(rule, day('2000-01-01'), 10, pune);
    expect(dates(occ)).toEqual(['2001-02-28', '2004-02-29', '2025-02-28', '2050-02-28']);
    expect(occ.map((o) => o.note)).toEqual(['day-clamped', undefined, 'day-clamped', 'day-clamped']);
    expect(occ[0]?.source).toEqual({ calendar: 'gregorian', year: 2000, month: 2, day: 29 });
    expect(dates(nextOccurrences(rule, day('2010-01-01'), 1, pune))).toEqual(['2025-02-28']);
    expect(dates(occurrencesBetween(rule, day('2003-01-01'), day('2030-01-01'), pune))).toEqual(['2004-02-29', '2025-02-28']);
  });

  it('rejects bad years', () => {
    expect(() => nextOccurrences({ kind: 'nth-anniversary', base: day('2000-01-01'), years: [-1] }, day('2000-01-01'), 1, pune)).toThrow(RangeError);
  });
});

describe('yearly-tithi', () => {
  it('finds Ganesh Chaturthi each year', () => {
    const occ = nextOccurrences(tithiRule('bhadrapada', 'shukla', 4), day('2023-01-01'), 3, pune);
    expect(dates(occ)).toEqual(['2023-09-19', '2024-09-07', '2025-08-27']);
    expect(occ[1]?.source).toEqual({ calendar: 'hindu-amanta', year: 2081, masa: 'bhadrapada', paksha: 'shukla', tithi: 4, adhik: false });
  });

  it('applies the adhik policy in a year with an adhik month of that name', () => {
    const from = day('2023-01-01');
    const to = day('2023-12-31');
    const nija = occurrencesBetween(tithiRule('shravana', 'shukla', 5), from, to, pune);
    const adhik = occurrencesBetween(tithiRule('shravana', 'shukla', 5, { adhikPolicy: 'adhik' }), from, to, pune);
    const both = occurrencesBetween(tithiRule('shravana', 'shukla', 5, { adhikPolicy: 'both' }), from, to, pune);
    expect(dates(nija)).toEqual(['2023-08-21']);
    expect(dates(adhik)).toEqual(['2023-07-23']);
    expect(dates(both)).toEqual(['2023-07-23', '2023-08-21']);
    expect(both.map((o) => o.note)).toEqual(['adhik-month', 'adhik-month']);
    expect(both.map((o) => (o.source as { adhik?: boolean }).adhik)).toEqual([true, false]);
    // Years without an adhik Shravana: one occurrence, no note, whatever the policy.
    const y2024 = occurrencesBetween(tithiRule('shravana', 'shukla', 5, { adhikPolicy: 'both' }), day('2024-01-01'), day('2024-12-31'), pune);
    expect(dates(y2024)).toEqual(['2024-08-09']);
    expect(y2024[0]?.note).toBeUndefined();
  });

  it('applies the adhik policy under purnimanta naming', () => {
    const rule = tithiRule('shravana', 'krishna', 5, { calendar: 'hindu-purnimanta', adhikPolicy: 'both' });
    const occ = occurrencesBetween(rule, day('2023-01-01'), day('2023-12-31'), pune);
    expect(dates(occ)).toEqual(['2023-07-07', '2023-08-06']);
  });

  it('places a kshaya tithi on the day it elapses and notes it', () => {
    // Pitru Paksha 2024: amanta Bhadrapada krishna pratipada began after sunrise on 18 Sep and ended before the next sunrise.
    const occ = nextOccurrences(tithiRule('bhadrapada', 'krishna', 1), day('2024-01-01'), 1, pune);
    expect(dates(occ)).toEqual(['2024-09-18']);
    expect(occ[0]?.note).toBe('kshaya-tithi');
    expect(hinduDayInfo(day('2024-09-18'), pune).kshayaTithiIndex).toBe(16);
  });

  it('notes vriddhi and picks the first day', () => {
    // Search 2024 for a vriddhi day and build a rule from it.
    let d = day('2024-01-01');
    for (let i = 0; i < 366 && hinduDayInfo(d, pune).vriddhi !== 'first'; i++) d = addDays(d, 1);
    const h = hinduDateOf(d, 'hindu-amanta', pune);
    const rule = tithiRule(h.masa, h.paksha, h.tithi, { adhikPolicy: h.adhik ? 'adhik' : 'nija' });
    const occ = nextOccurrences(rule, day('2024-01-01'), 1, pune);
    expect(occ[0]?.date).toEqual(d);
    expect(occ[0]?.note).toBe('vriddhi-tithi');
  });

  it('a skipped purnimanta krishna name right after an adhik month falls on the nija half, not the adhik one', () => {
    // VS 2020 (1963): amanta Kartika is doubled (adhik then nija) and the nija Kartika
    // absorbs Margashirsha (kshaya masa). Under purnimanta naming the krishna half of
    // the adhik month is "adhik Kartika krishna"; the nija purnimanta month that
    // absorbed Margashirsha has the krishna half before the adhik month.
    const ctx: CalendarContext = { location: PUNE, observance: 'sunrise' };
    const rule: RecurrenceRule = { kind: 'yearly-tithi', calendar: 'hindu-purnimanta', masa: 'margashirsha', paksha: 'krishna', tithi: 1, observance: 'sunrise', adhikPolicy: 'nija' };
    const [occ] = nextOccurrences(rule, day('1963-01-01'), 1, ctx);
    expect(occ).toBeDefined();
    const h = hinduDateOf(occ!.date, 'hindu-purnimanta', ctx);
    expect(h.adhik).toBe(false);
    expect(h.paksha).toBe('krishna');
    expect(h.tithi).toBe(1);
    expect(occ!.source).toMatchObject({ adhik: false });
    expect(compareDays(occ!.date, day('1963-10-17'))).toBeLessThan(0);
  });

  it('every occurrence names its tithi or is a noted kshaya (property)', () => {
    const arb = fc.record({
      masa: fc.constantFrom<Masa>('chaitra', 'vaishakha', 'jyeshtha', 'ashadha', 'shravana', 'bhadrapada', 'ashvin', 'kartika', 'margashirsha', 'pausha', 'magha', 'phalguna'),
      paksha: fc.constantFrom<Paksha>('shukla', 'krishna'),
      tithi: fc.integer({ min: 1, max: 15 }),
      calendar: fc.constantFrom('hindu-amanta' as const, 'hindu-purnimanta' as const),
      observance: fc.constantFrom('sunrise' as const, 'aparahna' as const),
      year: fc.integer({ min: 1960, max: 2040 }),
    });
    fc.assert(
      fc.property(arb, ({ year, ...r }) => {
        const rule = tithiRule(r.masa, r.paksha, r.tithi, { calendar: r.calendar, observance: r.observance });
        const ctx: CalendarContext = { location: PUNE, observance: r.observance };
        const [occ] = nextOccurrences(rule, { year, month: 1, day: 1 }, 1, ctx);
        expect(occ).toBeDefined();
        const h = hinduDateOf(occ!.date, r.calendar, ctx);
        if (occ!.note === 'kshaya-tithi') {
          const next = hinduDateOf(addDays(occ!.date, 1), r.calendar, ctx);
          // The named day is skipped: the day before and after bracket it.
          expect([h.tithi, next.tithi]).not.toContain(r.tithi);
        } else {
          expect(h.tithi).toBe(r.tithi);
          expect(h.paksha).toBe(r.paksha);
          // The month must match too (nija policy), except where the name is skipped that
          // year (kshaya masa) and the merged month stands in.
          expect(h.adhik).toBe(false);
          if (h.masa !== r.masa) {
            const info = hinduDayInfo(occ!.date, ctx);
            const following = lunarMonthAt(new Date(info.lunarMonthEnd!.getTime() + 60_000));
            const candidates = [info.kshayaMasa, following.kshayaMasa];
            // Purnimanta: an adhik month between the nija krishna half and its nija shukla half.
            if (following.adhik) candidates.push(lunarMonthAt(new Date(following.end.getTime() + 60_000)).kshayaMasa);
            expect(candidates).toContain(r.masa);
          }
        }
        expect(compareDays(occ!.date, { year, month: 1, day: 1 })).toBeGreaterThanOrEqual(0);
        expect(daysBetween({ year, month: 1, day: 1 }, occ!.date)).toBeLessThan(400);
      }),
      { numRuns: 40, examples: [[{ masa: 'margashirsha', paksha: 'krishna', tithi: 1, calendar: 'hindu-purnimanta', observance: 'sunrise', year: 1963 }]] },
    );
  });

  it('rejects malformed tithi rules', () => {
    expect(() => nextOccurrences(tithiRule('bhadrapada', 'shukla', 16), day('2024-01-01'), 1, pune)).toThrow(RangeError);
    expect(() => nextOccurrences(tithiRule('bogus' as Masa, 'shukla', 4), day('2024-01-01'), 1, pune)).toThrow(RangeError);
    expect(() => nextOccurrences(tithiRule('bhadrapada', 'shukla', 4, { adhikPolicy: 'x' as never }), day('2024-01-01'), 1, pune)).toThrow(RangeError);
  });
});

describe('fixed observances', () => {
  const fixed = (id: Extract<RecurrenceRule, { kind: 'fixed-observance' }>['id']): RecurrenceRule => ({ kind: 'fixed-observance', id });

  it('Sarva Pitri Amavasya', () => {
    expect(dates(nextOccurrences(fixed('sarva-pitri-amavasya'), day('2023-01-01'), 3, pune))).toEqual(['2023-10-14', '2024-10-02', '2025-09-21']);
  });

  it('Pitru Paksha start (Bhadrapada krishna pratipada)', () => {
    const occ = nextOccurrences(fixed('pitru-paksha-start'), day('2023-01-01'), 3, pune);
    expect(dates(occ)).toEqual(['2023-09-30', '2024-09-18', '2025-09-08']);
    expect(occ[0]?.source).toMatchObject({ calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 1 });
  });

  it('Qingming (solar longitude 15 deg, China time)', () => {
    expect(dates(nextOccurrences(fixed('qingming'), day('2020-01-01'), 8, pune))).toEqual([
      '2020-04-04', '2021-04-04', '2022-04-05', '2023-04-05', '2024-04-04', '2025-04-04', '2026-04-05', '2027-04-05',
    ]);
  });

  it('Dia de Muertos', () => {
    expect(dates(nextOccurrences(fixed('dia-de-muertos'), day('2024-11-03'), 2, pune))).toEqual(['2025-11-02', '2026-11-02']);
  });

  it('Chuseok needs the Korean lunar calendar', () => {
    expect(() => nextOccurrences(fixed('chuseok'), day('2024-01-01'), 1, pune)).toThrow(CalendarNotAvailableError);
    expect(() => nextOccurrences(fixed('chuseok'), day('2024-01-01'), 1, pune)).toThrow(/calendar not available/);
  });
});

describe('calendars not in scope', () => {
  it('yearly-lunar throws a clear error', () => {
    const rule: RecurrenceRule = { kind: 'yearly-lunar', calendar: 'chinese-lunar', month: 8, day: 15, leapPolicy: 'regular' };
    expect(() => nextOccurrences(rule, day('2024-01-01'), 1, pune)).toThrow(/calendar not available: chinese-lunar/);
    expect(() => occurrencesBetween(rule, day('2024-01-01'), day('2025-01-01'), pune)).toThrow(CalendarNotAvailableError);
  });
});

describe('occurrencesBetween', () => {
  it('is inclusive and empty for a reversed range', () => {
    const rule: RecurrenceRule = { kind: 'yearly-gregorian', month: 5, day: 1 };
    expect(dates(occurrencesBetween(rule, day('2024-05-01'), day('2026-05-01'), pune))).toEqual(['2024-05-01', '2025-05-01', '2026-05-01']);
    expect(occurrencesBetween(rule, day('2026-05-01'), day('2024-05-01'), pune)).toEqual([]);
  });

  it('agrees with nextOccurrences (property)', () => {
    const rules: RecurrenceRule[] = [
      { kind: 'yearly-gregorian', month: 2, day: 29 },
      tithiRule('ashvin', 'krishna', 8),
      tithiRule('shravana', 'shukla', 15, { adhikPolicy: 'both', calendar: 'hindu-purnimanta' }),
      { kind: 'fixed-observance', id: 'qingming' },
    ];
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 365 * 30 }), (ri, offset) => {
        const rule = rules[ri]!;
        const from = addDays({ year: 1990, month: 1, day: 1 }, offset);
        const to = addDays(from, 365 * 3);
        const between = occurrencesBetween(rule, from, to, pune);
        const next = nextOccurrences(rule, from, between.length + 1, pune);
        expect(next.slice(0, between.length)).toEqual(between);
        expect(compareDays(next[between.length]!.date, to)).toBe(1);
        for (let i = 1; i < between.length; i++) expect(compareDays(between[i - 1]!.date, between[i]!.date)).toBe(-1);
      }),
      { numRuns: 30 },
    );
  });

  it('refuses absurdly long ranges', () => {
    expect(() => occurrencesBetween({ kind: 'yearly-gregorian', month: 1, day: 1 }, day('0001-01-01'), { year: 20000, month: 1, day: 1 }, pune)).toThrow(RangeError);
  });

  it('scans a tithi rule over a decade quickly', () => {
    const t0 = performance.now();
    const occ = occurrencesBetween(tithiRule('kartika', 'krishna', 11, { observance: 'aparahna' }), day('2040-01-01'), day('2049-12-31'), { location: { lat: 12.9716, lng: 77.5946, tz: 'Asia/Kolkata' } });
    expect(occ).toHaveLength(10);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
