import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { localDateOf, startOfLocalDay, timeZoneOffsetMs, todayIn, zonedTimeToUtc } from '../src/index';

const HOUR = 3_600_000;

describe('todayIn', () => {
  const now = new Date('2024-03-09T20:00:00Z');
  it('gives the civil date in the zone', () => {
    expect(todayIn('Asia/Kolkata', now)).toEqual({ year: 2024, month: 3, day: 10 }); // 01:30 IST next day
    expect(todayIn('America/Los_Angeles', now)).toEqual({ year: 2024, month: 3, day: 9 });
    expect(todayIn('UTC', now)).toEqual({ year: 2024, month: 3, day: 9 });
    expect(todayIn('Pacific/Kiritimati', new Date('2024-12-31T10:30:00Z'))).toEqual({ year: 2025, month: 1, day: 1 }); // UTC+14
  });

  it('rejects unknown zones and invalid instants', () => {
    expect(() => todayIn('Mars/Olympus_Mons', now)).toThrow(RangeError);
    expect(() => todayIn('Asia/Kolkata', new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('zonedTimeToUtc', () => {
  it('converts fixed-offset zones', () => {
    expect(zonedTimeToUtc({ year: 2024, month: 1, day: 1 }, { hour: 5, minute: 30 }, 'Asia/Kolkata').toISOString()).toBe('2024-01-01T00:00:00.000Z');
    expect(zonedTimeToUtc({ year: 2024, month: 6, day: 15 }, { hour: 0, minute: 0 }, 'Asia/Kathmandu').toISOString()).toBe('2024-06-14T18:15:00.000Z');
  });

  it('follows DST in New York', () => {
    const ny = 'America/New_York';
    expect(zonedTimeToUtc({ year: 2024, month: 1, day: 15 }, { hour: 12, minute: 0 }, ny).toISOString()).toBe('2024-01-15T17:00:00.000Z');
    expect(zonedTimeToUtc({ year: 2024, month: 7, day: 15 }, { hour: 12, minute: 0 }, ny).toISOString()).toBe('2024-07-15T16:00:00.000Z');
    // Spring-forward gap: 02:30 does not exist; pushed forward to 03:30 EDT.
    expect(zonedTimeToUtc({ year: 2024, month: 3, day: 10 }, { hour: 2, minute: 30 }, ny).toISOString()).toBe('2024-03-10T07:30:00.000Z');
    // Just either side of the gap.
    expect(zonedTimeToUtc({ year: 2024, month: 3, day: 10 }, { hour: 1, minute: 59 }, ny).toISOString()).toBe('2024-03-10T06:59:00.000Z');
    expect(zonedTimeToUtc({ year: 2024, month: 3, day: 10 }, { hour: 3, minute: 0 }, ny).toISOString()).toBe('2024-03-10T07:00:00.000Z');
    // Fall-back overlap: 01:30 happens twice; the earlier (EDT) instant wins.
    expect(zonedTimeToUtc({ year: 2024, month: 11, day: 3 }, { hour: 1, minute: 30 }, ny).toISOString()).toBe('2024-11-03T05:30:00.000Z');
  });

  it('handles southern-hemisphere and half-hour DST', () => {
    // Lord Howe Island shifts by 30 minutes: +10:30 standard, +11 in summer.
    expect(zonedTimeToUtc({ year: 2024, month: 1, day: 15 }, { hour: 12, minute: 0 }, 'Australia/Lord_Howe').toISOString()).toBe('2024-01-15T01:00:00.000Z');
    expect(zonedTimeToUtc({ year: 2024, month: 7, day: 15 }, { hour: 12, minute: 0 }, 'Australia/Lord_Howe').toISOString()).toBe('2024-07-15T01:30:00.000Z');
    expect(zonedTimeToUtc({ year: 2024, month: 1, day: 15 }, { hour: 12, minute: 0 }, 'Australia/Sydney').toISOString()).toBe('2024-01-15T01:00:00.000Z');
  });

  it('handles zones whose midnight is skipped', () => {
    // America/Santiago springs forward at 24:00 -> 01:00 (2024-09-08).
    const start = startOfLocalDay({ year: 2024, month: 9, day: 8 }, 'America/Santiago');
    expect(localDateOf(start, 'America/Santiago')).toEqual({ year: 2024, month: 9, day: 8 });
  });

  it('inverts the zone wall clock away from transitions (property)', () => {
    const zones = ['Asia/Kolkata', 'America/New_York', 'Europe/London', 'Australia/Sydney', 'America/Sao_Paulo', 'Asia/Tokyo'];
    fc.assert(
      fc.property(fc.integer({ min: Date.UTC(1950, 0, 1), max: Date.UTC(2050, 0, 1) }), fc.constantFrom(...zones), (ms, tz) => {
        const instant = new Date(Math.floor(ms / 1000) * 1000);
        const parts = new Intl.DateTimeFormat('en-US', {
          timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
        }).formatToParts(instant);
        const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
        const back = zonedTimeToUtc(
          { year: get('year'), month: get('month'), day: get('day') },
          { hour: get('hour'), minute: get('minute'), second: get('second') },
          tz,
        );
        // In a fall-back overlap the earlier of two instants is returned; otherwise exact.
        const diff = instant.getTime() - back.getTime();
        expect([0, HOUR, HOUR / 2]).toContain(diff);
        if (diff !== 0) expect(timeZoneOffsetMs(back, tz)).not.toBe(timeZoneOffsetMs(instant, tz));
      }),
      { numRuns: 300 },
    );
  });

  it('validates input', () => {
    expect(() => zonedTimeToUtc({ year: 2024, month: 2, day: 30 }, { hour: 0, minute: 0 }, 'UTC')).toThrow(RangeError);
    expect(() => zonedTimeToUtc({ year: 2024, month: 2, day: 1 }, { hour: 24, minute: 0 }, 'UTC')).toThrow(RangeError);
    expect(() => zonedTimeToUtc({ year: 2024, month: 2, day: 1 }, { hour: 0, minute: 0 }, 'Nowhere/Land')).toThrow(RangeError);
  });

  it('reports offsets', () => {
    expect(timeZoneOffsetMs(new Date('2024-01-01T00:00:00Z'), 'Asia/Kolkata')).toBe(5.5 * HOUR);
    expect(timeZoneOffsetMs(new Date('2024-07-01T00:00:00Z'), 'America/New_York')).toBe(-4 * HOUR);
  });
});
