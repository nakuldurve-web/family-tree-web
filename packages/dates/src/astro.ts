/**
 * Astronomical primitives for the Hindu lunisolar engine, on top of astronomy-engine.
 *
 * Conventions:
 * - Elongation is the Moon's geocentric apparent ecliptic longitude minus the
 *   Sun's, in [0, 360) (astronomy-engine `MoonPhase`). A difference of two
 *   longitudes is the same tropical or sidereal, so no ayanamsa is involved.
 * - Every tithi boundary and new moon is found with `SearchMoonPhase`, which
 *   uses the same elongation function, so "tithi at an instant" and "when does
 *   the tithi end" cannot disagree beyond its 0.1 s tolerance.
 * - Sunrise/sunset are astronomy-engine's: the Sun's upper limb on the
 *   horizon with standard refraction, as most modern panchangs use.
 */
import { Body, MoonPhase, Observer, SearchMoonPhase, SearchRiseSet, SearchSunLongitude, SunPosition } from 'astronomy-engine';
import { addDays } from './gregorian';
import { assertTimeZone, startOfLocalDay, zonedTimeToUtc } from './timezone';
import type { GeoLocation, GregorianDay } from './types';
import { BoundedCache, dayKey, locationKey } from './cache';

export const MEAN_SYNODIC_MONTH = 29.530588853;
export const MS_PER_DAY = 86_400_000;
/** 2000-01-01T12:00Z, the J2000.0 epoch (UT) used by astronomy-engine's `ut` day count. */
const J2000_MS = Date.UTC(2000, 0, 1, 12);
/** Meeus's mean new moon of lunation 0 (2000-01-06), in days since J2000. Only used as a rounding anchor. */
const LUNATION_ZERO_DAYS = 5.09766;

function assertInstant(instant: Date, what: string): number {
  const t = instant instanceof Date ? instant.getTime() : Number.NaN;
  if (!Number.isFinite(t)) throw new RangeError(`@ft/dates: ${what} needs a valid Date`);
  return t;
}

const normalize360 = (deg: number): number => ((deg % 360) + 360) % 360;

/** Moon-minus-Sun geocentric ecliptic longitude in [0, 360). */
export function elongationAt(instant: Date): number {
  assertInstant(instant, 'elongationAt');
  return normalize360(MoonPhase(instant));
}

/** Tithi index 1..30 for an elongation: floor(elongation / 12) + 1. */
export function tithiIndexFromElongation(elongation: number): number {
  const k = Math.floor(normalize360(elongation) / 12) + 1;
  return Math.min(30, Math.max(1, k));
}

export function tithiIndexAt(instant: Date): number {
  return tithiIndexFromElongation(elongationAt(instant));
}

/** Instant at which the elongation next reaches `targetDeg`, searching forward from `from`. */
export function nextElongation(targetDeg: number, from: Date, limitDays = 32): Date {
  const t = SearchMoonPhase(normalize360(targetDeg), from, limitDays);
  if (!t) throw new Error(`@ft/dates: elongation ${targetDeg} not reached within ${limitDays} days of ${from.toISOString()}`);
  return t.date;
}

/** End of the tithi `index` (1..30) that is current at `from`. */
export function tithiEndAfter(index: number, from: Date): Date {
  return nextElongation((index * 12) % 360, from, 3);
}

/**
 * Lunation number of an instant: 0 is the lunation beginning with the new moon of
 * 2000-01-06, negative before. Derived from the elongation itself (time since the
 * last new moon is about elongation/360 of a synodic month; the error is under two
 * days, far less than the half-month rounding margin), so it increments exactly
 * when the elongation wraps from 360 to 0 and always agrees with the tithi index.
 */
export function lunationNumberAt(instant: Date, elongation = elongationAt(instant)): number {
  const days = (instant.getTime() - J2000_MS) / MS_PER_DAY;
  // `|| 0` turns Math.round's -0 into 0.
  return Math.round((days - (normalize360(elongation) / 360) * MEAN_SYNODIC_MONTH - LUNATION_ZERO_DAYS) / MEAN_SYNODIC_MONTH) || 0;
}

const newMoonCache = new BoundedCache<number, number>(4000);

/** Instant of the new moon that begins lunation `n`. */
export function newMoonOfLunation(n: number): Date {
  if (!Number.isInteger(n)) throw new RangeError(`@ft/dates: lunation number must be an integer, got ${n}`);
  const cached = newMoonCache.get(n);
  if (cached !== undefined) return new Date(cached);
  // True new moons stray at most ~0.6 days from the mean; start 2 days early.
  const meanMs = J2000_MS + (LUNATION_ZERO_DAYS + n * MEAN_SYNODIC_MONTH) * MS_PER_DAY;
  const found = nextElongation(0, new Date(meanMs - 2 * MS_PER_DAY), 5);
  newMoonCache.set(n, found.getTime());
  return found;
}

/** Apparent tropical longitude of the Sun (true equinox of date), degrees [0, 360). */
export function sunTropicalLongitude(instant: Date): number {
  assertInstant(instant, 'sunTropicalLongitude');
  return normalize360(SunPosition(instant).elon);
}

/**
 * Approximate Lahiri (Chitrapaksha) ayanamsa in degrees: a linear fit,
 * 23.85709 deg at J2000.0 growing 50.29"/year. Within about 1' of the official
 * value for 1900-2100, which shifts a sankranti by under half a minute; that only
 * matters when a sankranti and a new moon fall within minutes of each other.
 */
export function lahiriAyanamsa(instant: Date): number {
  const t = assertInstant(instant, 'lahiriAyanamsa');
  const years = (t - J2000_MS) / MS_PER_DAY / 365.25;
  return 23.85709 + 0.013969 * years;
}

/** Sidereal (nirayana) solar longitude = tropical - Lahiri ayanamsa, degrees [0, 360). */
export function siderealSunLongitude(instant: Date): number {
  return normalize360(sunTropicalLongitude(instant) - lahiriAyanamsa(instant));
}

/** Sidereal sign (rashi) of the Sun, 0 = Mesha ... 11 = Meena. */
export function sunRashiAt(instant: Date): number {
  return Math.min(11, Math.floor(siderealSunLongitude(instant) / 30));
}

/** Instant the Sun's apparent tropical longitude reaches `deg`, searching forward `limitDays` from `from`. */
export function sunReachesLongitude(deg: number, from: Date, limitDays: number): Date {
  const t = SearchSunLongitude(normalize360(deg), from, limitDays);
  if (!t) throw new Error(`@ft/dates: solar longitude ${deg} not reached within ${limitDays} days of ${from.toISOString()}`);
  return t.date;
}

export function assertLocation(loc: GeoLocation): void {
  if (loc === null || typeof loc !== 'object') throw new RangeError('@ft/dates: a location is required');
  if (!Number.isFinite(loc.lat) || loc.lat < -90 || loc.lat > 90) throw new RangeError(`@ft/dates: invalid latitude ${loc.lat}`);
  if (!Number.isFinite(loc.lng) || loc.lng < -180 || loc.lng > 180) throw new RangeError(`@ft/dates: invalid longitude ${loc.lng}`);
  if (loc.elevation !== undefined && !Number.isFinite(loc.elevation)) throw new RangeError(`@ft/dates: invalid elevation ${loc.elevation}`);
  assertTimeZone(loc.tz);
}

export interface SunTimes {
  sunrise: Date;
  sunset: Date;
  /** True when the Sun does not rise or set that day (polar regions) and 06:00/18:00 local time stand in. */
  fallback: boolean;
}

const sunCache = new BoundedCache<string, { rise: number; set: number; fallback: boolean }>(50_000);

/** Local sunrise and sunset of a civil day. Polar days/nights fall back to 06:00 and 18:00 local time. */
export function sunTimes(day: GregorianDay, loc: GeoLocation): SunTimes {
  const key = `${dayKey(day)}|${locationKey(loc)}`;
  let entry = sunCache.get(key);
  if (!entry) {
    assertLocation(loc);
    const observer = new Observer(loc.lat, loc.lng, loc.elevation ?? 0);
    const midnight = startOfLocalDay(day, loc.tz);
    const nextMidnight = startOfLocalDay(addDays(day, 1), loc.tz);
    const span = (nextMidnight.getTime() - midnight.getTime()) / MS_PER_DAY;
    let rise = SearchRiseSet(Body.Sun, observer, +1, midnight, span)?.date ?? null;
    let set = rise ? SearchRiseSet(Body.Sun, observer, -1, rise, 1)?.date ?? null : null;
    let fallback = false;
    if (!rise || !set) {
      rise = zonedTimeToUtc(day, { hour: 6, minute: 0 }, loc.tz);
      set = zonedTimeToUtc(day, { hour: 18, minute: 0 }, loc.tz);
      fallback = true;
    }
    entry = { rise: rise.getTime(), set: set.getTime(), fallback };
    sunCache.set(key, entry);
  }
  return { sunrise: new Date(entry.rise), sunset: new Date(entry.set), fallback: entry.fallback };
}
