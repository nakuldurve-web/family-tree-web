/**
 * Hindu lunisolar calendar (amanta and purnimanta) for a reference location.
 *
 * Rules implemented (see docs/implementation-plan.md section 5.2):
 * - Tithi index at an instant = floor(elongation / 12) + 1 (1..30; 1-15 shukla, 16-30 krishna).
 * - A civil day takes the tithi prevailing at its observance moment:
 *     sunrise  - local sunrise (the panchang "day tithi"), the default;
 *     aparahna - the midpoint of aparahna. Daytime (sunrise to sunset) is split
 *                into five equal parts; aparahna is the fourth, so its midpoint is
 *                sunrise + 3.5/5 of daytime. Used for shraddha.
 * - Kshaya tithi: begins after one observance moment and ends before the next, so
 *   no day is named after it; it is attributed to the day during which it elapses.
 *   Vriddhi tithi: prevails at two consecutive observance moments.
 * - Amanta lunar month: new moon to new moon. The month during which the Sun
 *   enters sidereal rashi r (0 = Mesha) is masa r (0 = Chaitra). A month with no
 *   sankranti is adhik and takes the next month's name; a month with two (kshaya
 *   masa) is named by the first and the second name is skipped. Both reduce to:
 *   masa = (rashi of the Sun at the opening new moon + 1) mod 12.
 * - Purnimanta: the shukla paksha keeps the amanta name; the krishna paksha takes
 *   the next amanta month's name. The adhik flag is the amanta month's.
 * - Vikram Samvat (chaitradi) = Gregorian year of the opening new moon of the
 *   year's first Chaitra + 57. If Chaitra itself is adhik, the year starts with
 *   the adhik month. Purnimanta Chaitra krishna therefore closes the old year.
 */
import { addDays, isValidGregorian } from './gregorian';
import { localDateOf } from './timezone';
import {
  MEAN_SYNODIC_MONTH, MS_PER_DAY, assertLocation, elongationAt, lahiriAyanamsa, lunationNumberAt, newMoonOfLunation,
  sunRashiAt, sunReachesLongitude, sunTimes, tithiEndAfter, tithiIndexFromElongation,
} from './astro';
import { BoundedCache, dayKey, locationKey } from './cache';
import { MASAS } from './types';
import type {
  CalendarContext, GeoLocation, GregorianDay, HinduCalendarId, HinduParts, Masa, Paksha, TithiObservance,
} from './types';

/** Facts about one civil day in the Hindu lunisolar calendar at a location. */
export interface HinduDayInfo {
  day: GregorianDay;
  /** Local sunrise (UTC instant). */
  sunrise: Date;
  /** Tithi prevailing at the chosen observance moment (sunrise by default), 1-30 (1-15 shukla, 16-30 krishna). */
  tithiIndex: number;
  paksha: Paksha;
  /** 1-15 within the paksha. */
  tithi: number;
  /** Month name under each convention. */
  masaAmanta: Masa;
  masaPurnimanta: Masa;
  /** Whether the amanta lunar month containing this day is adhik (intercalary). */
  adhik: boolean;
  /** Vikram Samvat (chaitradi) year. */
  vikramSamvat: number;
  /** UTC instant at which the prevailing tithi ends. */
  tithiEndsAt: Date;
  /** A tithi that begins after this sunrise and ends before the next one (skipped). Uses the observance moments. */
  kshayaTithiIndex?: number;
  /** Local sunset (UTC instant). */
  sunset?: Date;
  /** The observance moment whose tithi names the day. */
  observedAt?: Date;
  /** Set when the same tithi prevails on two consecutive days: which of the two this is. */
  vriddhi?: 'first' | 'second';
  /** Set when the amanta month holds two sankrantis: the month name skipped this year. */
  kshayaMasa?: Masa;
  /** Opening and closing new moons of the amanta month. */
  lunarMonthStart?: Date;
  lunarMonthEnd?: Date;
  /** True when the Sun does not rise/set here that day and 06:00/18:00 local time stood in. */
  sunFallback?: boolean;
}

export interface LunarMonth {
  /** Lunation number (0 = the lunation opening with the new moon of 2000-01-06). */
  lunation: number;
  start: Date;
  end: Date;
  masaIndex: number;
  masa: Masa;
  adhik: boolean;
  /** For a kshaya month (two sankrantis): the name that is skipped. */
  kshayaMasa?: Masa;
}

/**
 * Proleptic Gregorian years (astronomical numbering) the engine computes for.
 * Far outside this window astronomy-engine's extrapolated Delta T pushes true new
 * moons out of the search windows (searches start failing near 9300 CE) and the
 * sankranti anchor drifts (inconsistent Vikram years before about 3600 BCE).
 * The window is a conservative subset of what was checked to be self-consistent.
 * Outside it, Hindu conversions return null (toGregorian) or throw RangeError
 * (hinduDayInfo, lunationsOfVikramYear); Delta T is uncertain by hours that far
 * out, so a sunrise tithi would not be trustworthy anyway.
 */
export const HINDU_MIN_GREGORIAN_YEAR = -2000;
export const HINDU_MAX_GREGORIAN_YEAR = 5000;
/**
 * Every Vikram Samvat year that overlaps the Gregorian window (VS year vs runs from
 * spring of vs-57 to spring of vs-56), so hinduDateOf of any supported day names a
 * year that toGregorian accepts.
 */
export const HINDU_MIN_VS = HINDU_MIN_GREGORIAN_YEAR + 56;
export const HINDU_MAX_VS = HINDU_MAX_GREGORIAN_YEAR + 57;

export function isSupportedVikramYear(vs: number): boolean {
  return Number.isInteger(vs) && vs >= HINDU_MIN_VS && vs <= HINDU_MAX_VS;
}

const OBSERVANCES: readonly TithiObservance[] = ['sunrise', 'aparahna'];
const mod = (a: number, n: number): number => ((a % n) + n) % n;
const masaName = (i: number): Masa => MASAS[mod(i, 12)] as Masa;

export function isMasa(v: unknown): v is Masa {
  return typeof v === 'string' && (MASAS as readonly string[]).includes(v);
}

export function isPaksha(v: unknown): v is Paksha {
  return v === 'shukla' || v === 'krishna';
}

export function isHinduCalendar(v: unknown): v is HinduCalendarId {
  return v === 'hindu-amanta' || v === 'hindu-purnimanta';
}

function resolveObservance(obs: TithiObservance | undefined): TithiObservance {
  const o = obs ?? 'sunrise';
  if (!OBSERVANCES.includes(o)) throw new RangeError(`@ft/dates: unknown tithi observance ${String(o)}`);
  return o;
}

// ───────────────────────────── Lunar months ─────────────────────────────

interface MonthEntry {
  start: number;
  end: number;
  masaIndex: number;
  adhik: boolean;
  kshayaMasaIndex?: number;
}

const monthCache = new BoundedCache<number, MonthEntry>(4000);

function monthEntry(n: number): MonthEntry {
  let e = monthCache.get(n);
  if (!e) {
    const start = newMoonOfLunation(n);
    const end = newMoonOfLunation(n + 1);
    const r1 = sunRashiAt(start);
    const r2 = sunRashiAt(end);
    const sankrantis = mod(r2 - r1, 12);
    e = { start: start.getTime(), end: end.getTime(), masaIndex: mod(r1 + 1, 12), adhik: sankrantis === 0 };
    if (sankrantis >= 2) e.kshayaMasaIndex = mod(r1 + 2, 12);
    monthCache.set(n, e);
  }
  return e;
}

/** The amanta lunar month with lunation number `n`. */
export function lunarMonth(n: number): LunarMonth {
  if (!Number.isInteger(n)) throw new RangeError(`@ft/dates: lunation number must be an integer, got ${n}`);
  const e = monthEntry(n);
  const m: LunarMonth = {
    lunation: n,
    start: new Date(e.start),
    end: new Date(e.end),
    masaIndex: e.masaIndex,
    masa: masaName(e.masaIndex),
    adhik: e.adhik,
  };
  if (e.kshayaMasaIndex !== undefined) m.kshayaMasa = masaName(e.kshayaMasaIndex);
  return m;
}

/** The amanta lunar month containing an instant. */
export function lunarMonthAt(instant: Date): LunarMonth {
  return lunarMonth(lunationNumberAt(instant));
}

const yearStartCache = new BoundedCache<number, number>(4000);

/** Lunation opening the Vikram Samvat year that contains lunation `n` (masa numbering drops from Phalguna to Chaitra there). */
function yearStartLunation(n: number): number {
  const cached = yearStartCache.get(n);
  if (cached !== undefined) return cached;
  let m = n;
  for (let i = 0; i < 16; i++) {
    if (monthEntry(m - 1).masaIndex > monthEntry(m).masaIndex) {
      yearStartCache.set(n, m);
      return m;
    }
    m--;
  }
  throw new Error(`@ft/dates: could not locate the start of the year containing lunation ${n}`);
}

/** Instant the sidereal Sun is `pastDeg` degrees into Mesha, in (proleptic Gregorian) year `g`. */
function meshaSankranti(g: number, pastDeg: number): Date {
  const equinox = new Date(0);
  equinox.setUTCFullYear(g, 2, 20);
  const ayanamsa = lahiriAyanamsa(equinox);
  // The Sun moves about 360 deg per 365.24 days; the ayanamsa barely changes over a few weeks.
  const estimate = equinox.getTime() + ((ayanamsa + pastDeg) * 365.2422 / 360) * MS_PER_DAY;
  return sunReachesLongitude(ayanamsa + pastDeg, new Date(estimate - 8 * MS_PER_DAY), 16);
}

function vikramSamvatOfLunation(n: number): number {
  return new Date(monthEntry(yearStartLunation(n)).start).getUTCFullYear() + 57;
}

/** Lunation numbers of the amanta months making up Vikram Samvat year `vs`, in order (12 or 13 entries). */
export function lunationsOfVikramYear(vs: number): number[] {
  if (!Number.isInteger(vs)) throw new RangeError(`@ft/dates: Vikram Samvat year must be an integer, got ${vs}`);
  if (!isSupportedVikramYear(vs)) {
    throw new RangeError(`@ft/dates: Vikram Samvat ${vs} is outside the supported range ${HINDU_MIN_VS}..${HINDU_MAX_VS}`);
  }
  // The Sun enters Mesha during (nija) Chaitra by definition, so half a day after
  // Mesha sankranti always lies in the year's Chaitra or Vaishakha. This anchor
  // follows the slow drift of the sidereal year through the Gregorian calendar.
  const anchor = (g: number) => yearStartLunation(lunationNumberAt(meshaSankranti(g, 0.5)));
  const first = anchor(vs - 57);
  const next = anchor(vs - 56);
  const out: number[] = [];
  for (let m = first; m < next; m++) out.push(m);
  return out;
}

// ───────────────────────────── Civil days ─────────────────────────────

interface DayState {
  /** Observance moment, epoch ms. */
  obs: number;
  elongation: number;
  tithiIndex: number;
  lunation: number;
  /** lunation * 30 + (tithiIndex - 1): a running tithi count, non-decreasing day by day. */
  abs: number;
  endsAt?: number;
}

const dayStateCache = new BoundedCache<string, DayState>(60_000);

function observanceInstant(day: GregorianDay, loc: GeoLocation, observance: TithiObservance): Date {
  const { sunrise, sunset } = sunTimes(day, loc);
  if (observance === 'sunrise') return sunrise;
  return new Date(sunrise.getTime() + 0.7 * (sunset.getTime() - sunrise.getTime()));
}

function dayState(day: GregorianDay, loc: GeoLocation, observance: TithiObservance): DayState {
  const key = `${dayKey(day)}|${locationKey(loc)}|${observance}`;
  let s = dayStateCache.get(key);
  if (!s) {
    const obs = observanceInstant(day, loc, observance);
    const elongation = elongationAt(obs);
    const tithiIndex = tithiIndexFromElongation(elongation);
    const lunation = lunationNumberAt(obs, elongation);
    s = { obs: obs.getTime(), elongation, tithiIndex, lunation, abs: lunation * 30 + tithiIndex - 1 };
    dayStateCache.set(key, s);
  }
  return s;
}

function assertDay(day: GregorianDay): void {
  if (!isValidGregorian(day)) throw new RangeError(`@ft/dates: invalid Gregorian day ${JSON.stringify(day)}`);
  if (day.year < HINDU_MIN_GREGORIAN_YEAR || day.year > HINDU_MAX_GREGORIAN_YEAR) {
    throw new RangeError(
      `@ft/dates: year ${day.year} is outside the supported range ${HINDU_MIN_GREGORIAN_YEAR}..${HINDU_MAX_GREGORIAN_YEAR} of the Hindu calendar`,
    );
  }
}

/** The instant whose tithi names `day` under the context's observance rule. */
export function observanceMoment(day: GregorianDay, ctx: CalendarContext): Date {
  assertDay(day);
  assertLocation(ctx.location);
  return observanceInstant(day, ctx.location, resolveObservance(ctx.observance));
}

const pakshaOf = (tithiIndex: number): Paksha => (tithiIndex <= 15 ? 'shukla' : 'krishna');
const tithiInPaksha = (tithiIndex: number): number => ((tithiIndex - 1) % 15) + 1;

export function hinduDayInfo(day: GregorianDay, ctx: CalendarContext): HinduDayInfo {
  assertDay(day);
  assertLocation(ctx.location);
  const loc = ctx.location;
  const observance = resolveObservance(ctx.observance);
  const cur = dayState(day, loc, observance);
  const next = dayState(addDays(day, 1), loc, observance);
  const prev = dayState(addDays(day, -1), loc, observance);
  if (cur.endsAt === undefined) cur.endsAt = tithiEndAfter(cur.tithiIndex, new Date(cur.obs)).getTime();

  const month = monthEntry(cur.lunation);
  const paksha = pakshaOf(cur.tithiIndex);
  const masaAmanta = masaName(month.masaIndex);
  const masaPurnimanta = paksha === 'shukla' ? masaAmanta : masaName(monthEntry(cur.lunation + 1).masaIndex);
  const sun = sunTimes(day, loc);

  const info: HinduDayInfo = {
    day: { year: day.year, month: day.month, day: day.day },
    sunrise: sun.sunrise,
    tithiIndex: cur.tithiIndex,
    paksha,
    tithi: tithiInPaksha(cur.tithiIndex),
    masaAmanta,
    masaPurnimanta,
    adhik: month.adhik,
    vikramSamvat: vikramSamvatOfLunation(cur.lunation),
    tithiEndsAt: new Date(cur.endsAt),
    sunset: sun.sunset,
    observedAt: new Date(cur.obs),
    lunarMonthStart: new Date(month.start),
    lunarMonthEnd: new Date(month.end),
  };
  // At most one tithi can be skipped: a tithi lasts at least ~19.5 h.
  if (next.abs - cur.abs >= 2) info.kshayaTithiIndex = mod(cur.abs + 1, 30) + 1;
  if (next.abs === cur.abs) info.vriddhi = 'first';
  else if (prev.abs === cur.abs) info.vriddhi = 'second';
  if (month.kshayaMasaIndex !== undefined) info.kshayaMasa = masaName(month.kshayaMasaIndex);
  if (sun.fallback) info.sunFallback = true;
  return info;
}

export type HinduDate = Required<Omit<HinduParts, 'adhik'>> & { adhik: boolean };

export function hinduDateOf(day: GregorianDay, calendar: HinduCalendarId, ctx: CalendarContext): HinduDate {
  if (!isHinduCalendar(calendar)) throw new RangeError(`@ft/dates: not a Hindu calendar: ${String(calendar)}`);
  const info = hinduDayInfo(day, ctx);
  return {
    calendar,
    year: info.vikramSamvat,
    masa: calendar === 'hindu-amanta' ? info.masaAmanta : info.masaPurnimanta,
    paksha: info.paksha,
    tithi: info.tithi,
    adhik: info.adhik,
  };
}

// ───────────────────────────── Hindu date -> civil day ─────────────────────────────

/** Name a paksha of amanta month `m` carries under a convention. */
function halfName(m: number, paksha: Paksha, calendar: HinduCalendarId): number {
  return calendar === 'hindu-purnimanta' && paksha === 'krishna' ? monthEntry(m + 1).masaIndex : monthEntry(m).masaIndex;
}

function halfSkippedName(m: number, paksha: Paksha, calendar: HinduCalendarId): number | undefined {
  return calendar === 'hindu-purnimanta' && paksha === 'krishna' ? monthEntry(m + 1).kshayaMasaIndex : monthEntry(m).kshayaMasaIndex;
}

export interface LunationMatch {
  lunation: number;
  /** True when the requested name was skipped this year (kshaya masa) and the merged month stands in. */
  viaKshayaMasa: boolean;
}

/**
 * The amanta month whose `paksha` is called `masa` (adhik or nija) in Vikram
 * Samvat year `vs` under `calendar`. When a nija month name was skipped (kshaya
 * masa), the merged month that absorbed it is returned instead.
 */
export function findLunation(
  vs: number, masa: Masa, paksha: Paksha, adhik: boolean, calendar: HinduCalendarId,
): LunationMatch | null {
  const target = MASAS.indexOf(masa);
  const months = lunationsOfVikramYear(vs);
  for (const m of months) {
    if (halfName(m, paksha, calendar) === target && monthEntry(m).adhik === adhik) return { lunation: m, viaKshayaMasa: false };
  }
  if (!adhik) {
    for (const m of months) {
      if (halfSkippedName(m, paksha, calendar) !== target) continue;
      // Purnimanta krishna of an adhik amanta month is the *adhik* half of the next
      // month's name. The nija purnimanta month carrying that name (and its skipped
      // name) has the krishna half before the adhik month: nija krishna, adhik shukla,
      // adhik krishna, nija shukla.
      if (monthEntry(m).adhik) {
        if (calendar === 'hindu-purnimanta' && paksha === 'krishna' && !monthEntry(m - 1).adhik) return { lunation: m - 1, viaKshayaMasa: true };
        continue;
      }
      return { lunation: m, viaKshayaMasa: true };
    }
  }
  return null;
}

export interface TithiDay {
  day: GregorianDay;
  note?: 'kshaya-tithi' | 'vriddhi-tithi';
}

/**
 * The civil day named after tithi `tithiIndex` (1..30) of lunation `lunation`.
 * Vriddhi: the first of the two days. Kshaya: the day during which the tithi elapses
 * (it starts after that day's observance moment and ends before the next day's).
 */
export function findTithiDay(lunation: number, tithiIndex: number, loc: GeoLocation, observance: TithiObservance): TithiDay {
  if (!Number.isInteger(tithiIndex) || tithiIndex < 1 || tithiIndex > 30) throw new RangeError(`@ft/dates: tithi index must be 1..30, got ${tithiIndex}`);
  assertLocation(loc);
  const obs = resolveObservance(observance);
  const target = lunation * 30 + tithiIndex - 1;
  const startMs = monthEntry(lunation).start;
  const estimate = new Date(startMs + ((tithiIndex - 0.5) / 30) * MEAN_SYNODIC_MONTH * MS_PER_DAY);
  let d = localDateOf(estimate, loc.tz);
  // Step back until strictly before the target, then forward to the first day at or past it.
  for (let i = 0; i < 10 && dayState(d, loc, obs).abs >= target; i++) d = addDays(d, -1);
  let next = addDays(d, 1);
  for (let i = 0; i < 10 && dayState(next, loc, obs).abs < target; i++) {
    d = next;
    next = addDays(next, 1);
  }
  const s = dayState(next, loc, obs);
  if (dayState(d, loc, obs).abs >= target || s.abs < target) {
    throw new Error(`@ft/dates: could not place tithi ${tithiIndex} of lunation ${lunation}`);
  }
  if (s.abs === target) {
    const after = dayState(addDays(next, 1), loc, obs);
    return after.abs === target ? { day: next, note: 'vriddhi-tithi' } : { day: next };
  }
  return { day: d, note: 'kshaya-tithi' };
}

export interface ResolvedHinduDate extends TithiDay {
  lunation: number;
  viaKshayaMasa: boolean;
}

/** Full resolution of complete Hindu parts; null when parts are incomplete or name a month that year lacks. */
export function resolveHinduParts(parts: HinduParts, ctx: CalendarContext): ResolvedHinduDate | null {
  if (!isHinduCalendar(parts.calendar)) return null;
  const { year, masa, paksha, tithi } = parts;
  // Out-of-range years are "invalid parts" in the CalendarEngine sense: null, not an exception.
  if (year === undefined || !isSupportedVikramYear(year)) return null;
  if (!isMasa(masa) || !isPaksha(paksha)) return null;
  if (tithi === undefined || !Number.isInteger(tithi) || tithi < 1 || tithi > 15) return null;
  assertLocation(ctx.location);
  const match = findLunation(year, masa, paksha, parts.adhik === true, parts.calendar);
  if (!match) return null;
  const tithiIndex = paksha === 'shukla' ? tithi : 15 + tithi;
  const found = findTithiDay(match.lunation, tithiIndex, ctx.location, resolveObservance(ctx.observance));
  return { ...found, lunation: match.lunation, viaKshayaMasa: match.viaKshayaMasa };
}

export function hinduToGregorian(parts: HinduParts, ctx: CalendarContext): GregorianDay | null {
  return resolveHinduParts(parts, ctx)?.day ?? null;
}
