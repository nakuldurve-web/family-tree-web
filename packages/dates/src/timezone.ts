/**
 * IANA time-zone helpers built only on Intl.DateTimeFormat (no tz database of our own),
 * so they run unchanged in Workers, browsers and React Native with Intl support.
 */
import { addDays, isValidGregorian } from './gregorian';
import type { GregorianDay } from './types';

export interface LocalTime {
  hour: number;
  minute: number;
  second?: number;
  millisecond?: number;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const MS_PER_DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    // Throws RangeError for an unknown zone, which we let propagate.
    f = new Intl.DateTimeFormat('en-US-u-nu-latn', {
      timeZone: tz,
      hourCycle: 'h23',
      era: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Throws RangeError unless `tz` is an IANA zone known to this runtime. */
export function assertTimeZone(tz: string): void {
  if (typeof tz !== 'string' || tz.length === 0) throw new RangeError('@ft/dates: time zone must be a non-empty string');
  formatterFor(tz);
}

function assertInstant(instant: Date, what: string): number {
  const t = instant instanceof Date ? instant.getTime() : Number.NaN;
  if (!Number.isFinite(t)) throw new RangeError(`@ft/dates: ${what} needs a valid Date`);
  return t;
}

/** Epoch ms of a wall-clock reading interpreted as UTC (handles years 0-99, which Date.UTC maps to 19xx). */
function wallToEpoch(w: WallClock, ms = 0): number {
  const d = new Date(0);
  d.setUTCFullYear(w.year, w.month - 1, w.day);
  d.setUTCHours(w.hour, w.minute, w.second, ms);
  return d.getTime();
}

function wallClockAt(epochMs: number, tz: string): WallClock {
  const parts = formatterFor(tz).formatToParts(new Date(epochMs));
  const out: WallClock = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  let bc = false;
  for (const p of parts) {
    switch (p.type) {
      case 'year': out.year = Number(p.value); break;
      case 'month': out.month = Number(p.value); break;
      case 'day': out.day = Number(p.value); break;
      case 'hour': out.hour = Number(p.value) % 24; break;
      case 'minute': out.minute = Number(p.value); break;
      case 'second': out.second = Number(p.value); break;
      case 'era': bc = /^b/i.test(p.value); break;
      default: break;
    }
  }
  // Intl reports 1 BC as year 1 with era "BC"; convert to astronomical numbering.
  if (bc) out.year = 1 - out.year;
  return out;
}

/** UTC offset of `tz` at an instant, in ms (positive east of Greenwich). */
export function timeZoneOffsetMs(instant: Date, tz: string): number {
  return offsetAt(assertInstant(instant, 'timeZoneOffsetMs'), tz);
}

function offsetAt(epochMs: number, tz: string): number {
  const whole = Math.floor(epochMs / 1000) * 1000;
  return wallToEpoch(wallClockAt(whole, tz)) - whole;
}

/** The civil date in `tz` at an instant. */
export function localDateOf(instant: Date, tz: string): GregorianDay {
  const w = wallClockAt(assertInstant(instant, 'localDateOf'), tz);
  return { year: w.year, month: w.month, day: w.day };
}

export function todayIn(tz: string, now: Date): GregorianDay {
  return localDateOf(now, tz);
}

/**
 * The UTC instant of a local civil date and time in an IANA zone.
 *
 * Offsets are sampled a day either side of the wall time, which brackets any
 * single transition. Disambiguation matches Temporal's "compatible" mode: in a
 * DST overlap the earlier instant wins; in a gap (a local time that never
 * happens) the time is pushed forward by the gap length, e.g. 02:30 on a
 * spring-forward night becomes 03:30.
 */
export function zonedTimeToUtc(day: GregorianDay, time: LocalTime, tz: string): Date {
  if (!isValidGregorian(day)) throw new RangeError(`@ft/dates: invalid day ${JSON.stringify(day)}`);
  const { hour, minute } = time;
  const second = time.second ?? 0;
  const millisecond = time.millisecond ?? 0;
  const ok = (v: number, max: number) => Number.isInteger(v) && v >= 0 && v <= max;
  if (!ok(hour, 23) || !ok(minute, 59) || !ok(second, 59) || !ok(millisecond, 999)) {
    throw new RangeError(`@ft/dates: invalid local time ${JSON.stringify(time)}`);
  }
  assertTimeZone(tz);
  const wall = wallToEpoch({ ...day, hour, minute, second }, millisecond);
  const before = offsetAt(wall - MS_PER_DAY, tz);
  const after = offsetAt(wall + MS_PER_DAY, tz);
  const candidates = before === after ? [wall - before] : [wall - before, wall - after];
  const valid = candidates.filter((c) => offsetAt(c, tz) === wall - c);
  if (valid.length > 0) return new Date(Math.min(...valid));
  // A gap: reading the wall time with the pre-transition offset lands after the jump.
  if (before !== after) return new Date(wall - before);
  // Equal offsets either side but no match: two transitions within two days
  // (practically unheard of). Iterate on the offset at the guess itself.
  let guess = wall - before;
  for (let i = 0; i < 4; i++) {
    const next = wall - offsetAt(guess, tz);
    if (next === guess) return new Date(guess);
    guess = next;
  }
  return new Date(wall - before);
}

/** UTC instant of local midnight starting `day` (or the first valid instant of the day if midnight is skipped). */
export function startOfLocalDay(day: GregorianDay, tz: string): Date {
  return zonedTimeToUtc(day, { hour: 0, minute: 0 }, tz);
}

/** Length of a local civil day in ms (23 or 25 hours across DST changes). */
export function localDayLengthMs(day: GregorianDay, tz: string): number {
  return startOfLocalDay(addDays(day, 1), tz).getTime() - startOfLocalDay(day, tz).getTime();
}
