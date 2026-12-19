import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { canSee, type TreeState } from '@ft/core';
import {
  addDays, daysBetween, hinduDateOf, hinduDayInfo, isLeapYear, type GeoLocation, type GregorianDay, type HinduParts,
} from '@ft/dates';
import { upcomingReminders, type CulturePack, type ReminderItem, type UpcomingOptions } from '../src/index';
import { OWNER, PUNE, PUNE_CTX, TreeBuilder, day, gdate, iso, testPack } from './fixtures';

const PACK = testPack();

function run(state: TreeState, from: GregorianDay, days: number, extra: Partial<UpcomingOptions> = {}): ReminderItem[] {
  return upcomingReminders(state, { from, days, ctx: PUNE_CTX, packs: [PACK], ...extra });
}

/** Compact view: "<date> <reminder> <person|union|->". */
const brief = (items: ReminderItem[]): string[] =>
  items.map((i) => `${iso(i.occurrence.date)} ${i.reminderId} ${i.personId ?? i.unionId ?? '-'}`);

const BIRTHDAYS: Partial<UpcomingOptions> = { enabled: ['birthday'] };
const only = (items: ReminderItem[], reminderId: string) => items.filter((i) => i.reminderId === reminderId);

describe('gregorian birthdays', () => {
  const state = new TreeBuilder().person('ravi').born('ravi', gdate(1990, 3, 15)).build();

  it('finds a birthday inside the window with its distance in days', () => {
    const items = run(state, day(2026, 3, 10), 14);
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item).toMatchObject({
      reminderId: 'birthday',
      packId: 'testpack',
      personId: 'ravi',
      eventId: 'birth-ravi',
      eventType: 'birth',
      inDays: 5,
    });
    expect(item!.occurrence).toEqual({ date: day(2026, 3, 15), source: { calendar: 'gregorian', month: 3, day: 15 } });
  });

  it('the window includes both ends', () => {
    expect(run(state, day(2026, 3, 15), 0).map((i) => i.inDays)).toEqual([0]);
    expect(run(state, day(2026, 3, 1), 14).map((i) => i.inDays)).toEqual([14]);
    expect(run(state, day(2026, 3, 1), 13)).toEqual([]);
    expect(run(state, day(2026, 3, 16), 30)).toEqual([]);
  });

  it('wraps into the next year', () => {
    const s = new TreeBuilder().person('nina').born('nina', gdate(1970, 1, 3)).build();
    expect(run(s, day(2026, 12, 25), 14).map((i) => [iso(i.occurrence.date), i.inDays])).toEqual([['2027-01-03', 9]]);
  });

  it('a long window yields one occurrence per year', () => {
    expect(brief(run(state, day(2026, 1, 1), 805, BIRTHDAYS))).toEqual([
      '2026-03-15 birthday ravi',
      '2027-03-15 birthday ravi',
      '2028-03-15 birthday ravi',
    ]);
  });

  it('29 February falls on 28 February in common years', () => {
    const s = new TreeBuilder().person('leap').born('leap', gdate(2000, 2, 29)).build();
    const common = run(s, day(2027, 2, 20), 14);
    expect(common).toHaveLength(1);
    expect(common[0]!.occurrence).toEqual({ date: day(2027, 2, 28), source: { calendar: 'gregorian', month: 2, day: 29 }, note: 'day-clamped' });
    expect(common[0]!.inDays).toBe(8);
    const leap = run(s, day(2028, 2, 20), 14);
    expect(leap[0]!.occurrence).toEqual({ date: day(2028, 2, 29), source: { calendar: 'gregorian', month: 2, day: 29 } });
    expect(run(s, day(2027, 3, 1), 300, BIRTHDAYS)).toEqual([]);
  });

  it('uses the month and day even when the year or certainty is missing', () => {
    const s = new TreeBuilder()
      .person('a').born('a', gdate(undefined, 3, 20))
      .person('b').born('b', gdate(1950, 3, 21, { qualifier: 'about' }))
      .person('c').born('c', gdate(1950, 3, 22, { qualifier: 'estimated' }))
      .build();
    expect(brief(run(s, day(2026, 3, 18), 7))).toEqual(['2026-03-20 birthday a', '2026-03-21 birthday b', '2026-03-22 birthday c']);
  });

  it('skips dates without a day, bounds and ranges', () => {
    const s = new TreeBuilder()
      .person('a').born('a', gdate(1950, 3))
      .person('b').born('b', gdate(1950))
      .person('c').born('c', gdate(1950, 3, 21, { qualifier: 'before' }))
      .person('d').born('d', gdate(1950, 3, 21, { qualifier: 'after' }))
      .person('e').born('e', gdate(1950, 3, 21, { rangeEnd: { calendar: 'gregorian', year: 1950, month: 3, day: 25 } }))
      .person('f').event('birth-f', { personId: 'f', type: 'birth' })
      .build();
    expect(run(s, day(2026, 1, 1), 365, BIRTHDAYS)).toEqual([]);
  });

  it('a date entered as a tithi repeats on the Gregorian day it fell on', () => {
    // Bhadrapada shukla 4, VS 2081 = 7 September 2024 (Ganesh Chaturthi) at Pune.
    const parts: HinduParts = { calendar: 'hindu-amanta', year: 2081, masa: 'bhadrapada', paksha: 'shukla', tithi: 4 };
    const s = new TreeBuilder().person('g').born('g', { parts }).build();
    expect(brief(run(s, day(2026, 9, 1), 10))).toEqual(['2026-09-07 birthday g']);
  });

  it('gregorian observedParts correct the day', () => {
    const s = new TreeBuilder()
      .person('h').born('h', gdate(1980, 5, 1), { observedParts: { calendar: 'gregorian', month: 5, day: 3 } })
      .build();
    expect(brief(run(s, day(2026, 4, 28), 10))).toEqual(['2026-05-03 birthday h']);
  });
});

describe('who gets a reminder', () => {
  it('skips birthdays of deceased people unless the event sets observeBy', () => {
    const s = new TreeBuilder()
      .person('aaji', { living: 'deceased' }).born('aaji', gdate(1930, 6, 10))
      .person('ajoba', { living: 'deceased' }).born('ajoba', gdate(1925, 6, 11), { observeBy: 'gregorian' })
      .build();
    expect(brief(run(s, day(2026, 6, 1), 30))).toEqual(['2026-06-11 birthday ajoba']);
  });

  it('a death event marks a person of unknown status as deceased', () => {
    const s = new TreeBuilder()
      .person('x', { living: 'unknown' }).born('x', gdate(1930, 6, 10)).died('x', gdate(1990, 6, 12))
      .person('y', { living: 'unknown' }).born('y', gdate(1931, 6, 13))
      .build();
    expect(brief(run(s, day(2026, 6, 1), 30, { enabled: ['birthday', 'death-anniversary'] }))).toEqual([
      '2026-06-12 death-anniversary x',
      '2026-06-13 birthday y',
    ]);
  });

  it('death reminders skip people marked living', () => {
    const s = new TreeBuilder().person('z', { living: 'living' }).died('z', gdate(2000, 6, 12)).build();
    expect(run(s, day(2026, 6, 1), 30, { enabled: ['death-anniversary', 'shraddha'] })).toEqual([]);
  });

  it('ignores deleted events, deleted people and unions with a deleted partner', () => {
    const s = new TreeBuilder()
      .person('a').born('a', gdate(1990, 6, 10))
      .person('b').born('b', gdate(1990, 6, 11))
      .person('c').born('c', gdate(1990, 6, 12))
      .union('u-bc', 'b', 'c').event('wed-bc', { unionId: 'u-bc', type: 'marriage', date: gdate(2015, 6, 13) })
      .person('d').person('e')
      .union('u-de', 'd', 'e').event('wed-de', { unionId: 'u-de', type: 'marriage', date: gdate(2015, 6, 14) })
      .delete('event', 'birth-a')
      .delete('union', 'u-de')
      .build();
    const deletedPerson = new TreeBuilder()
      .person('p').born('p', gdate(1990, 6, 10))
      .person('q')
      .union('u-pq', 'p', 'q').event('wed-pq', { unionId: 'u-pq', type: 'marriage', date: gdate(2015, 6, 13) })
      .build();
    // Core refuses to delete a person with live links, so simulate a soft-deleted partner directly.
    deletedPerson.persons.p = { ...deletedPerson.persons.p!, deletedAt: 1 };
    const opts = { enabled: ['birthday', 'wedding'] };
    expect(brief(run(s, day(2026, 6, 1), 30, opts))).toEqual([
      '2026-06-11 birthday b',
      '2026-06-12 birthday c',
      '2026-06-13 wedding u-bc',
    ]);
    expect(run(deletedPerson, day(2026, 6, 1), 30, opts)).toEqual([]);
  });

  it('couple events carry the union id instead of a person', () => {
    const s = new TreeBuilder()
      .person('ravi').person('asha', { sex: 'female' })
      .union('u1', 'ravi', 'asha')
      .event('wed', { unionId: 'u1', type: 'marriage', date: gdate(2015, 12, 1) })
      .build();
    const [item, ...rest] = run(s, day(2026, 11, 25), 14, { enabled: ['wedding'] });
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ reminderId: 'wedding', unionId: 'u1', eventId: 'wed', eventType: 'marriage', inDays: 6 });
    expect(item!.personId).toBeUndefined();
  });
});

describe('tithi-based reminders (Pune)', () => {
  // 2 October 2024 was Sarva Pitri Amavasya: amanta Bhadrapada krishna 15 (purnimanta Ashvin).
  // Published dates for the same tithi: 21 September 2025 and 10 October 2026.
  const died = new TreeBuilder().person('aaji', { living: 'deceased', sex: 'female' }).died('aaji', gdate(2024, 10, 2)).build();

  it('shraddha repeats the death tithi (aparahna rule)', () => {
    const items = run(died, day(2025, 9, 1), 30);
    expect(brief(items)).toEqual(['2025-09-08 pitru-paksha -', '2025-09-21 shraddha aaji']);
    const shraddha = only(items, 'shraddha')[0]!;
    expect(shraddha.inDays).toBe(20);
    expect(shraddha.occurrence.source).toEqual({ calendar: 'hindu-amanta', year: 2082, masa: 'bhadrapada', paksha: 'krishna', tithi: 15, adhik: false });
    expect(brief(only(run(died, day(2026, 10, 1), 14), 'shraddha'))).toEqual(['2026-10-10 shraddha aaji']);
  });

  it('opts.hinduCalendar chooses the month naming used for derivation', () => {
    const items = only(run(died, day(2025, 9, 1), 30, { hinduCalendar: 'hindu-purnimanta' }), 'shraddha');
    expect(items.map((i) => iso(i.occurrence.date))).toEqual(['2025-09-21']);
    expect(items[0]!.occurrence.source).toMatchObject({ calendar: 'hindu-purnimanta', masa: 'ashvin', paksha: 'krishna', tithi: 15 });
  });

  it('defaults to the first Hindu calendar the pack lists', () => {
    const purnimantaFirst: CulturePack = { ...PACK, calendars: ['gregorian', 'hindu-purnimanta', 'hindu-amanta'] };
    const items = only(run(died, day(2025, 9, 1), 30, { packs: [purnimantaFirst] }), 'shraddha');
    expect(items[0]!.occurrence.source).toMatchObject({ calendar: 'hindu-purnimanta', masa: 'ashvin' });
  });

  it('skips derivation when no Hindu calendar is known', () => {
    const noHindu: CulturePack = { ...PACK, calendars: ['gregorian'] };
    expect(only(run(died, day(2025, 9, 1), 30, { packs: [noHindu] }), 'shraddha')).toEqual([]);
    expect(only(run(died, day(2025, 9, 1), 30, { packs: [noHindu], hinduCalendar: 'hindu-amanta' }), 'shraddha')).toHaveLength(1);
  });

  it('a birthday observed by tithi (sunrise rule)', () => {
    // Born on Ganesh Chaturthi 2024 (Bhadrapada shukla 4); Ganesh Chaturthi 2025 was 27 August.
    const s = new TreeBuilder().person('kid').born('kid', gdate(2024, 9, 7), { observeBy: 'hindu' }).build();
    const items = run(s, day(2025, 8, 1), 40, BIRTHDAYS);
    expect(brief(items)).toEqual(['2025-08-27 birthday kid']);
    expect(items[0]!.occurrence.source).toMatchObject({ masa: 'bhadrapada', paksha: 'shukla', tithi: 4 });
  });

  it('the event observeBy overrides the reminder (gregorian death anniversary of a shraddha)', () => {
    const s = new TreeBuilder()
      .person('x', { living: 'deceased' }).died('x', gdate(2024, 10, 2), { observeBy: 'gregorian' })
      .build();
    expect(brief(only(run(s, day(2025, 9, 1), 40), 'shraddha'))).toEqual(['2025-10-02 shraddha x']);
  });

  it('observedParts (the family’s own tithi) win over the date', () => {
    const s = new TreeBuilder()
      .person('x', { living: 'deceased' })
      .died('x', gdate(2010, 1, 1), { observedParts: { calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 15 } })
      .build();
    expect(brief(only(run(s, day(2025, 9, 1), 30), 'shraddha'))).toEqual(['2025-09-21 shraddha x']);
  });

  it('a death date entered as a tithi is used as is, even without a year', () => {
    const s = new TreeBuilder()
      .person('x', { living: 'deceased' })
      .died('x', { parts: { calendar: 'hindu-purnimanta', masa: 'ashvin', paksha: 'krishna', tithi: 15 } })
      .build();
    const items = only(run(s, day(2025, 9, 1), 30), 'shraddha');
    expect(items.map((i) => iso(i.occurrence.date))).toEqual(['2025-09-21']);
    expect(items[0]!.occurrence.source).toMatchObject({ calendar: 'hindu-purnimanta', masa: 'ashvin' });
  });

  it('incomplete observedParts fall back to the date', () => {
    const s = new TreeBuilder()
      .person('x', { living: 'deceased' })
      .died('x', gdate(2024, 10, 2), { observedParts: { calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna' } })
      .build();
    expect(brief(only(run(s, day(2025, 9, 1), 30), 'shraddha'))).toEqual(['2025-09-21 shraddha x']);
  });

  it('derivation needs a date exact to the day', () => {
    const s = new TreeBuilder()
      .person('a', { living: 'deceased' }).died('a', gdate(2024, 10, 2, { qualifier: 'about' }))
      .person('b', { living: 'deceased' }).died('b', gdate(undefined, 10, 2))
      .person('c', { living: 'deceased' }).died('c', gdate(2024, 10))
      .build();
    expect(only(run(s, day(2025, 1, 1), 365), 'shraddha')).toEqual([]);
    // The Gregorian death anniversary still works for the approximate and year-less dates.
    expect(brief(only(run(s, day(2025, 1, 1), 365, { enabled: ['death-anniversary'] }), 'death-anniversary'))).toEqual([
      '2025-10-02 death-anniversary a',
      '2025-10-02 death-anniversary b',
    ]);
  });

  it('calendars without an engine are skipped quietly', () => {
    const s = new TreeBuilder()
      .person('x').born('x', gdate(1990, 6, 10), { observeBy: 'east-asian-lunar' })
      .person('y').born('y', gdate(1990, 6, 10), { observeBy: 'hijri' })
      .build();
    expect(run(s, day(2026, 1, 1), 365, BIRTHDAYS)).toEqual([]);
  });

  it('a death in an adhik month is observed in the nija month in ordinary years', () => {
    // 2023 had an adhik Shravana (18 July – 16 August); 2024 did not.
    const deathDay = day(2023, 8, 1);
    const derived = hinduDateOf(deathDay, 'hindu-amanta', { location: PUNE, observance: 'aparahna' });
    expect(derived).toMatchObject({ masa: 'shravana', adhik: true });
    const s = new TreeBuilder().person('x', { living: 'deceased' }).died('x', gdate(2023, 8, 1)).build();
    const items = only(run(s, day(2024, 1, 1), 365), 'shraddha');
    expect(items).toHaveLength(1);
    const occ = items[0]!.occurrence;
    expect(occ.source).toMatchObject({ masa: 'shravana', paksha: derived.paksha, tithi: derived.tithi, adhik: false });
    const info = hinduDayInfo(occ.date, { location: PUNE, observance: 'aparahna' });
    expect(info.masaAmanta).toBe('shravana');
    expect(info.adhik).toBe(false);
  });

  it('each reminder derives the tithi with its own observance moment, even for the same death day', () => {
    // A day whose tithi changes between sunrise and aparahna.
    let deathDay = day(2024, 1, 1);
    const at = (d: GregorianDay, observance: 'sunrise' | 'aparahna') => hinduDateOf(d, 'hindu-amanta', { location: PUNE, observance });
    while (at(deathDay, 'sunrise').tithi === at(deathDay, 'aparahna').tithi) deathDay = addDays(deathDay, 1);
    const sunrise = at(deathDay, 'sunrise');
    const aparahna = at(deathDay, 'aparahna');
    const pack: CulturePack = {
      ...PACK,
      reminders: [
        ...PACK.reminders,
        { id: 'tithi-sunrise', label: { en: 'Death tithi (sunrise)' }, source: { kind: 'event', eventType: 'death', observeBy: 'hindu' }, defaultOn: false, leadDays: [] },
      ],
    };
    const s = new TreeBuilder().person('x', { living: 'deceased' }).died('x', gdate(deathDay.year, deathDay.month, deathDay.day)).build();
    const items = run(s, addDays(deathDay, 1), 400, { packs: [pack], enabled: ['shraddha', 'tithi-sunrise'] });
    const src = (id: string) => only(items, id).map((i) => i.occurrence.source as HinduParts);
    expect(src('shraddha').length).toBeGreaterThan(0);
    expect(src('tithi-sunrise').length).toBeGreaterThan(0);
    for (const p of src('shraddha')) expect([p.paksha, p.tithi]).toEqual([aparahna.paksha, aparahna.tithi]);
    for (const p of src('tithi-sunrise')) expect([p.paksha, p.tithi]).toEqual([sunrise.paksha, sunrise.tithi]);
  });

  it('every shraddha falls on its tithi at aparahna, or is a noted kshaya day (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 365 * 40 }), (offset) => {
        const deathDay = addDays(day(1985, 1, 1), offset);
        const s = new TreeBuilder().person('x', { living: 'deceased' }).died('x', gdate(deathDay.year, deathDay.month, deathDay.day)).build();
        const derived = hinduDateOf(deathDay, 'hindu-amanta', { location: PUNE, observance: 'aparahna' });
        const from = addDays(deathDay, 1);
        const items = only(run(s, from, 400), 'shraddha');
        expect(items.length).toBeGreaterThanOrEqual(1);
        for (const item of items) {
          expect(item.inDays).toBe(daysBetween(from, item.occurrence.date));
          if (item.occurrence.note === 'kshaya-tithi') continue;
          const info = hinduDayInfo(item.occurrence.date, { location: PUNE, observance: 'aparahna' });
          expect([info.paksha, info.tithi]).toEqual([derived.paksha, derived.tithi]);
        }
      }),
      { numRuns: 12 },
    );
  });
});

describe('tithi completeness against a day-by-day panchang scan', () => {
  it('a tithi birthday is reported on exactly the days whose sunrise tithi and month match (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 365 * 60 }), fc.integer({ min: 0, max: 700 }), (birthOffset, fromOffset) => {
        const born = addDays(day(1960, 1, 1), birthOffset);
        const s = new TreeBuilder().person('x').born('x', gdate(born.year, born.month, born.day), { observeBy: 'hindu' }).build();
        const want = hinduDateOf(born, 'hindu-amanta', { location: PUNE, observance: 'sunrise' });
        const from = addDays(day(2025, 1, 1), fromOffset);
        const days = 90;
        const items = run(s, from, days, BIRTHDAYS);
        const kshaya = new Set(items.filter((i) => i.occurrence.note === 'kshaya-tithi').map((i) => iso(i.occurrence.date)));
        const expected: string[] = [];
        for (let i = 0; i <= days; i++) {
          const d = addDays(from, i);
          const info = hinduDayInfo(d, { location: PUNE, observance: 'sunrise' });
          // A birth in a nija month is never observed in an adhik month; for a vriddhi tithi the first day counts.
          const month = info.masaAmanta === want.masa && (want.adhik || !info.adhik);
          if (month && info.paksha === want.paksha && info.tithi === want.tithi && info.vriddhi !== 'second') expected.push(iso(d));
        }
        // A kshaya tithi names no day, so the engine places it on the day it elapses; that day is checked separately.
        expect(items.map((i) => iso(i.occurrence.date)).filter((d) => !kshaya.has(d))).toEqual(expected.filter((d) => !kshaya.has(d)));
        for (const item of items) {
          if (item.occurrence.note !== 'kshaya-tithi') continue;
          const info = hinduDayInfo(item.occurrence.date, { location: PUNE, observance: 'sunrise' });
          expect(info.kshayaTithiIndex).toBe(want.paksha === 'shukla' ? want.tithi : 15 + want.tithi);
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe('fixed observances', () => {
  const empty = new TreeBuilder().build();

  it('Pitru Paksha start and Sarva Pitri Amavasya at Pune', () => {
    const opts = { enabled: ['pitru-paksha', 'sarva-pitri'] };
    expect(brief(run(empty, day(2025, 9, 1), 30, opts))).toEqual(['2025-09-08 pitru-paksha -', '2025-09-21 sarva-pitri -']);
    expect(brief(run(empty, day(2026, 9, 1), 60, opts))).toEqual(['2026-09-27 pitru-paksha -', '2026-10-10 sarva-pitri -']);
  });

  it('items carry the pack but no person or event', () => {
    const [item] = run(empty, day(2025, 9, 1), 30);
    expect(item).toEqual({
      reminderId: 'pitru-paksha',
      packId: 'testpack',
      inDays: 7,
      occurrence: expect.objectContaining({ date: day(2025, 9, 8), source: expect.objectContaining({ masa: 'bhadrapada', paksha: 'krishna', tithi: 1 }) }),
    });
  });

  it('observances without an engine are skipped; computable ones work', () => {
    const pack: CulturePack = {
      ...PACK,
      calendars: [...PACK.calendars, 'korean-lunar', 'chinese-lunar'],
      reminders: [
        { id: 'chuseok', label: { en: 'Chuseok' }, source: { kind: 'fixed', observance: 'chuseok' }, defaultOn: true, leadDays: [] },
        { id: 'muertos', label: { en: 'Día de Muertos' }, source: { kind: 'fixed', observance: 'dia-de-muertos' }, defaultOn: true, leadDays: [] },
        { id: 'qingming', label: { en: 'Qingming' }, source: { kind: 'fixed', observance: 'qingming' }, defaultOn: true, leadDays: [] },
      ],
    };
    expect(brief(upcomingReminders(empty, { from: day(2026, 1, 1), days: 364, ctx: PUNE_CTX, packs: [pack] }))).toEqual([
      '2026-04-05 qingming -',
      '2026-11-02 muertos -',
    ]);
  });
});

describe('enabled reminders', () => {
  const state = new TreeBuilder()
    .person('ravi').born('ravi', gdate(1990, 9, 10))
    .person('asha', { sex: 'female' }).born('asha', gdate(1992, 9, 12))
    .union('u1', 'ravi', 'asha').event('wed', { unionId: 'u1', type: 'marriage', date: gdate(2015, 9, 14) })
    .person('aaji', { living: 'deceased' }).died('aaji', gdate(2024, 10, 2))
    .build();

  it('defaults to the pack’s defaultOn reminders', () => {
    expect(brief(run(state, day(2025, 9, 1), 30))).toEqual([
      '2025-09-08 pitru-paksha -',
      '2025-09-10 birthday ravi',
      '2025-09-12 birthday asha',
      '2025-09-21 shraddha aaji',
    ]);
  });

  it('an explicit list replaces the defaults', () => {
    expect(brief(run(state, day(2025, 9, 1), 30, { enabled: ['wedding', 'sarva-pitri'] }))).toEqual([
      '2025-09-14 wedding u1',
      '2025-09-21 sarva-pitri -',
    ]);
    expect(run(state, day(2025, 9, 1), 30, { enabled: [] })).toEqual([]);
    expect(run(state, day(2025, 9, 1), 30, { enabled: ['no-such-reminder'] })).toEqual([]);
  });

  it('accepts pack-qualified ids', () => {
    expect(brief(run(state, day(2025, 9, 1), 30, { enabled: ['testpack.wedding'] }))).toEqual(['2025-09-14 wedding u1']);
    expect(run(state, day(2025, 9, 1), 30, { enabled: ['otherpack.wedding'] })).toEqual([]);
  });

  it('the same reminder from two packs reminds once', () => {
    const twin: CulturePack = { ...testPack(), id: 'twin' };
    const items = run(state, day(2025, 9, 1), 30, { packs: [PACK, twin], enabled: ['birthday'] });
    expect(brief(items)).toEqual(['2025-09-10 birthday ravi', '2025-09-12 birthday asha']);
    expect(items.every((i) => i.packId === 'testpack')).toBe(true);
  });
});

describe('privacy', () => {
  const state = new TreeBuilder()
    .member('u-admin', 'admin')
    .member('u-viewer', 'viewer')
    .member('u-asha', 'viewer')
    .member('u-out', 'viewer')
    .person('ravi').born('ravi', gdate(1990, 9, 10))
    .person('hidden', { privacy: { dates: 'admins' } }).born('hidden', gdate(1990, 9, 11))
    .person('asha', { sex: 'female', privacy: { dates: 'self' } }).born('asha', gdate(1992, 9, 12))
    .person('kid').born('kid', gdate(2020, 9, 13))
    .union('u1', 'ravi', 'asha').event('wed', { unionId: 'u1', type: 'marriage', date: gdate(2015, 9, 14) })
    .union('u2', 'ravi', 'hidden').event('wed2', { unionId: 'u2', type: 'marriage', date: gdate(2016, 9, 15) })
    .claim('asha', 'u-asha')
    .raw({ type: 'member.remove', userId: 'u-out' })
    .build();
  const opts = (viewer?: string): Partial<UpcomingOptions> => ({
    enabled: ['birthday', 'wedding', 'pitru-paksha'],
    ...(viewer !== undefined ? { viewer } : {}),
  });
  const from = day(2025, 9, 1);

  it('without a viewer everything is included', () => {
    expect(brief(run(state, from, 30, opts()))).toEqual([
      '2025-09-08 pitru-paksha -',
      '2025-09-10 birthday ravi',
      '2025-09-11 birthday hidden',
      '2025-09-12 birthday asha',
      '2025-09-13 birthday kid',
      '2025-09-14 wedding u1',
      '2025-09-15 wedding u2',
    ]);
  });

  it('a plain member sees members-level dates only (not admins-only, self-only or minors)', () => {
    expect(brief(run(state, from, 30, opts('u-viewer')))).toEqual(['2025-09-08 pitru-paksha -', '2025-09-10 birthday ravi']);
  });

  it('admins see admins-level dates and minors, but not a claimed person’s self-only dates', () => {
    expect(brief(run(state, from, 30, opts('u-admin')))).toEqual([
      '2025-09-08 pitru-paksha -',
      '2025-09-10 birthday ravi',
      '2025-09-11 birthday hidden',
      '2025-09-13 birthday kid',
      '2025-09-15 wedding u2',
    ]);
    expect(brief(run(state, from, 30, opts(OWNER)))).toEqual(brief(run(state, from, 30, opts('u-admin'))));
  });

  it('the claimant sees their own self-only dates and their couple events', () => {
    expect(brief(run(state, from, 30, opts('u-asha')))).toEqual([
      '2025-09-08 pitru-paksha -',
      '2025-09-10 birthday ravi',
      '2025-09-12 birthday asha',
      '2025-09-14 wedding u1',
    ]);
  });

  it('non-members and removed members get observances only', () => {
    expect(brief(run(state, from, 30, opts('stranger')))).toEqual(['2025-09-08 pitru-paksha -']);
    expect(brief(run(state, from, 30, opts('u-out')))).toEqual(['2025-09-08 pitru-paksha -']);
  });

  it('minor status is judged on the from day', () => {
    // kid (born 2020-09-13) is a minor in 2025 but an adult in 2039.
    expect(brief(only(run(state, day(2039, 9, 1), 30, opts('u-viewer')), 'birthday'))).toEqual([
      '2039-09-10 birthday ravi',
      '2039-09-13 birthday kid',
    ]);
  });

  it('person events agree with core.canSee on the dates group for every viewer', () => {
    for (const viewer of [OWNER, 'u-admin', 'u-viewer', 'u-asha', 'u-out', 'stranger']) {
      const got = only(run(state, from, 30, opts(viewer)), 'birthday').map((i) => i.personId);
      const expected = ['ravi', 'hidden', 'asha', 'kid'].filter((pid) => canSee(state, viewer, pid, 'dates', from));
      expect(got).toEqual(expected);
    }
  });
});

describe('ordering, validation and purity', () => {
  it('sorts by date, then person id', () => {
    const s = new TreeBuilder()
      .person('b').born('b', gdate(1990, 5, 2))
      .person('c').born('c', gdate(1990, 5, 1))
      .person('a').born('a', gdate(1991, 5, 2))
      .build();
    expect(brief(run(s, day(2026, 5, 1), 5))).toEqual(['2026-05-01 birthday c', '2026-05-02 birthday a', '2026-05-02 birthday b']);
  });

  it('rejects invalid options', () => {
    const s = new TreeBuilder().build();
    expect(() => run(s, { year: 2026, month: 2, day: 30 }, 5)).toThrow(RangeError);
    expect(() => run(s, day(2026, 1, 1), -1)).toThrow(RangeError);
    expect(() => run(s, day(2026, 1, 1), 1.5)).toThrow(RangeError);
    expect(() => run(s, day(2026, 1, 1), 5, { ctx: { location: { ...PUNE, lat: 91 } } })).toThrow(RangeError);
    expect(() => run(s, day(2026, 1, 1), 5, { ctx: { location: { ...PUNE, tz: 'Not/AZone' } } })).toThrow(RangeError);
    expect(() => run(s, day(2026, 1, 1), 5, { hinduCalendar: 'gregorian' as never })).toThrow(RangeError);
  });

  it('rejects a location without a usable time zone up front, instead of silently dropping tithi reminders', () => {
    const s = new TreeBuilder()
      .person('x', { living: 'deceased' }).died('x', gdate(2024, 10, 2))
      .person('y').born('y', gdate(1990, 9, 10))
      .build();
    const { lat, lng } = PUNE;
    for (const location of [{ lat, lng }, { lat, lng, tz: '' }, { lat, lng, tz: 42 }]) {
      expect(() => run(s, day(2025, 9, 1), 30, { ctx: { location: location as unknown as GeoLocation }, enabled: ['birthday', 'shraddha'] })).toThrow(RangeError);
    }
  });

  it('items never share occurrence objects, even when several events repeat on the same rule', () => {
    const s = new TreeBuilder()
      .person('a').born('a', gdate(1990, 9, 10))
      .person('b').born('b', gdate(1985, 9, 10))
      .person('c', { living: 'deceased' }).died('c', gdate(2024, 10, 2))
      .person('d', { living: 'deceased' }).died('d', gdate(2024, 10, 2))
      .build();
    const items = run(s, day(2025, 9, 1), 30, { enabled: ['birthday', 'shraddha'] });
    expect(brief(items)).toEqual(['2025-09-10 birthday a', '2025-09-10 birthday b', '2025-09-21 shraddha c', '2025-09-21 shraddha d']);
    const [a, b, c, d] = items;
    expect(a!.occurrence).toEqual(b!.occurrence);
    expect(c!.occurrence).toEqual(d!.occurrence);
    a!.occurrence.date.day = 99;
    (c!.occurrence.source as HinduParts).tithi = 1;
    expect(b!.occurrence.date.day).toBe(10);
    expect((d!.occurrence.source as HinduParts).tithi).toBe(15);
  });

  it('does not mutate the state or the options', () => {
    const s = new TreeBuilder()
      .person('x', { living: 'deceased' }).died('x', gdate(2024, 10, 2))
      .person('y').born('y', gdate(1990, 9, 10))
      .build();
    const opts: UpcomingOptions = { from: day(2025, 9, 1), days: 30, ctx: PUNE_CTX, packs: [testPack()], enabled: ['birthday', 'shraddha'] };
    const before = JSON.stringify([s, opts]);
    const a = upcomingReminders(s, opts);
    expect(JSON.stringify([s, opts])).toBe(before);
    expect(upcomingReminders(s, opts)).toEqual(a);
  });

  const md = fc.record({ month: fc.integer({ min: 1, max: 12 }), day: fc.integer({ min: 1, max: 31 }) }).filter((x) => x.day <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][x.month - 1]!);

  it('gregorian birthdays match an independent day-by-day oracle (property)', () => {
    fc.assert(
      fc.property(
        fc.array(md, { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 0, max: 365 * 10 }),
        fc.integer({ min: 0, max: 400 }),
        (birthdays, offset, days) => {
          const b = new TreeBuilder();
          birthdays.forEach((bd, i) => b.person(`p${i}`).born(`p${i}`, gdate(undefined, bd.month, bd.day)));
          const from = addDays(day(2020, 1, 1), offset);
          const items = run(b.build(), from, days, BIRTHDAYS);

          const expected: string[] = [];
          for (let i = 0; i <= days; i++) {
            const d = addDays(from, i);
            birthdays.forEach((bd, k) => {
              const hit = (bd.month === d.month && bd.day === d.day) || (bd.month === 2 && bd.day === 29 && !isLeapYear(d.year) && d.month === 2 && d.day === 28);
              if (hit) expected.push(`${iso(d)} birthday p${k}`);
            });
          }
          // "<iso date> birthday p<k>" with single-digit k sorts by date, then person id.
          expect(brief(items)).toEqual(expected.sort());
          for (const item of items) {
            expect(item.inDays).toBe(daysBetween(from, item.occurrence.date));
            expect(item.inDays).toBeGreaterThanOrEqual(0);
            expect(item.inDays).toBeLessThanOrEqual(days);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
