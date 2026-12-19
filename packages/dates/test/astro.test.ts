import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { EclipticGeoMoon, SearchMoonPhase, SunPosition } from 'astronomy-engine';
import {
  MEAN_SYNODIC_MONTH, elongationAt, lahiriAyanamsa, lunationNumberAt, newMoonOfLunation, siderealSunLongitude,
  sunRashiAt, sunTimes, tithiEndAfter, tithiIndexAt, tithiIndexFromElongation,
} from '../src/index';

const PUNE = { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata' };
const DELHI = { lat: 28.6139, lng: 77.209, tz: 'Asia/Kolkata' };
const MIN = 60_000;
const DAY = 86_400_000;

/** Elongation from a different code path: Brown's lunar theory + VSOP Sun, both ecliptic of date. */
function independentElongation(t: Date): number {
  return (((EclipticGeoMoon(t).lon - SunPosition(t).elon) % 360) + 360) % 360;
}

const arbInstant = fc.integer({ min: Date.UTC(1900, 0, 1), max: Date.UTC(2100, 0, 1) }).map((ms) => new Date(ms));

describe('tithi index', () => {
  it('maps elongation to 1..30', () => {
    expect(tithiIndexFromElongation(0)).toBe(1);
    expect(tithiIndexFromElongation(11.999)).toBe(1);
    expect(tithiIndexFromElongation(12)).toBe(2);
    expect(tithiIndexFromElongation(179.9)).toBe(15);
    expect(tithiIndexFromElongation(180)).toBe(16);
    expect(tithiIndexFromElongation(359.999)).toBe(30);
    expect(tithiIndexFromElongation(360)).toBe(1);
    expect(tithiIndexFromElongation(-1)).toBe(30);
  });

  it('agrees with an independently computed elongation (property)', () => {
    fc.assert(
      fc.property(arbInstant, (t) => {
        const e = independentElongation(t);
        const toBoundary = Math.min(e % 12, 12 - (e % 12));
        // The two lunar theories differ by a few arcseconds; skip instants that close to a boundary.
        fc.pre(toBoundary > 0.01);
        expect(tithiIndexAt(t)).toBe(Math.floor(e / 12) + 1);
        const diff = Math.abs(elongationAt(t) - e);
        expect(Math.min(diff, 360 - diff)).toBeLessThan(0.01);
      }),
      { numRuns: 300 },
    );
  });

  it('finds tithi ends where the elongation crosses the next multiple of 12 (property)', () => {
    fc.assert(
      fc.property(arbInstant, (t) => {
        const k = tithiIndexAt(t);
        const end = tithiEndAfter(k, t);
        const hours = (end.getTime() - t.getTime()) / 3_600_000;
        expect(hours).toBeGreaterThan(-0.001);
        expect(hours).toBeLessThan(27); // a tithi never lasts more than ~26.8 h
        expect(tithiIndexAt(new Date(end.getTime() - 5_000))).toBe(k);
        expect(tithiIndexAt(new Date(end.getTime() + 5_000))).toBe((k % 30) + 1);
      }),
      { numRuns: 100 },
    );
  });

  it('rejects invalid instants', () => {
    expect(() => tithiIndexAt(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('new moons and lunations', () => {
  it('new moons from SearchMoonPhase have elongation near 0', () => {
    let t = new Date('1990-01-01T00:00:00Z');
    for (let i = 0; i < 40; i++) {
      const nm = SearchMoonPhase(0, t, 40);
      expect(nm).not.toBeNull();
      const e = elongationAt(nm!.date);
      expect(Math.min(e, 360 - e)).toBeLessThan(1e-3);
      t = new Date(nm!.date.getTime() + 20 * DAY);
    }
  });

  it('numbers lunations from the new moon of 2000-01-06', () => {
    const nm0 = newMoonOfLunation(0);
    expect(nm0.toISOString().slice(0, 13)).toBe('2000-01-06T18');
    expect(lunationNumberAt(new Date(nm0.getTime() + MIN))).toBe(0);
    expect(lunationNumberAt(new Date(nm0.getTime() - MIN))).toBe(-1);
    const nm = newMoonOfLunation(300);
    expect(Math.abs((nm.getTime() - nm0.getTime()) / DAY - 300 * MEAN_SYNODIC_MONTH)).toBeLessThan(1);
  });

  it('lunation numbers change exactly at new moons (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -1500, max: 1500 }), (n) => {
        const start = newMoonOfLunation(n).getTime();
        const end = newMoonOfLunation(n + 1).getTime();
        expect(lunationNumberAt(new Date(start + 2_000))).toBe(n);
        expect(lunationNumberAt(new Date(end - 2_000))).toBe(n);
        expect(lunationNumberAt(new Date((start + end) / 2))).toBe(n);
        expect(lunationNumberAt(new Date(end + 2_000))).toBe(n + 1);
      }),
      { numRuns: 60 },
    );
  });
});

describe('sidereal sun', () => {
  it('uses an approximately Lahiri ayanamsa', () => {
    expect(lahiriAyanamsa(new Date('2000-01-01T12:00:00Z'))).toBeCloseTo(23.85709, 5);
    // Published Lahiri for 2024-01-01 is about 24 deg 11.6'.
    expect(lahiriAyanamsa(new Date('2024-01-01T00:00:00Z'))).toBeCloseTo(24.193, 2);
  });

  it('puts Mesha sankranti 2024 on the evening of 13 April (IST)', () => {
    // Panchangs give about 21:15 IST (15:45 UTC).
    expect(sunRashiAt(new Date('2024-04-13T14:30:00Z'))).toBe(11);
    expect(sunRashiAt(new Date('2024-04-13T17:00:00Z'))).toBe(0);
    expect(siderealSunLongitude(new Date('2024-01-15T12:00:00Z'))).toBeGreaterThan(270); // Makara sankranti is 14/15 Jan
    expect(siderealSunLongitude(new Date('2024-01-15T12:00:00Z'))).toBeLessThan(271);
  });
});

describe('sunrise and sunset', () => {
  const ist = (d: Date) => (d.getTime() + 5.5 * 3_600_000) % DAY;
  const hm = (h: number, m: number) => (h * 60 + m) * MIN;

  it('matches published times within a few minutes', () => {
    expect(Math.abs(ist(sunTimes({ year: 2024, month: 6, day: 21 }, DELHI).sunrise) - hm(5, 24))).toBeLessThan(3 * MIN);
    expect(Math.abs(ist(sunTimes({ year: 2024, month: 6, day: 21 }, DELHI).sunset) - hm(19, 22))).toBeLessThan(3 * MIN);
    expect(Math.abs(ist(sunTimes({ year: 2024, month: 12, day: 21 }, DELHI).sunrise) - hm(7, 10))).toBeLessThan(3 * MIN);
    expect(Math.abs(ist(sunTimes({ year: 2024, month: 1, day: 1 }, PUNE).sunrise) - hm(7, 7))).toBeLessThan(3 * MIN);
  });

  it('falls back to 06:00/18:00 local time in polar day or night', () => {
    const tromso = { lat: 69.6492, lng: 18.9553, tz: 'Europe/Oslo' };
    const summer = sunTimes({ year: 2024, month: 6, day: 21 }, tromso);
    expect(summer.fallback).toBe(true);
    expect(summer.sunrise.toISOString()).toBe('2024-06-21T04:00:00.000Z');
    expect(sunTimes({ year: 2024, month: 12, day: 21 }, tromso).fallback).toBe(true);
    expect(sunTimes({ year: 2024, month: 3, day: 21 }, tromso).fallback).toBe(false);
  });

  it('returns fresh Date objects (callers cannot corrupt the cache)', () => {
    const a = sunTimes({ year: 2024, month: 5, day: 5 }, PUNE);
    a.sunrise.setTime(0);
    expect(sunTimes({ year: 2024, month: 5, day: 5 }, PUNE).sunrise.getTime()).not.toBe(0);
  });
});
