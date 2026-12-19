/**
 * Proleptic Gregorian arithmetic via Julian Day Numbers (JDN).
 *
 * Years use astronomical numbering (year 0 = 1 BC, -1 = 2 BC) so leap-year and
 * day arithmetic stay uniform across the era boundary.
 */
import type { GregorianDay } from './types';

/** Years beyond this magnitude are rejected so JDN arithmetic stays exact. */
const MAX_ABS_YEAR = 1_000_000;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Days in `month` (1-12) of `year`; 0 for an invalid month. */
export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) return 0;
  if (month === 2 && isLeapYear(year)) return 29;
  return MONTH_DAYS[month - 1] ?? 0;
}

export function isValidGregorian(d: GregorianDay): boolean {
  if (d === null || typeof d !== 'object') return false;
  const { year, month, day } = d;
  if (!Number.isInteger(year) || Math.abs(year) > MAX_ABS_YEAR) return false;
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  return Number.isInteger(day) && day >= 1 && day <= daysInMonth(year, month);
}

function assertValid(d: GregorianDay, what: string): void {
  if (!isValidGregorian(d)) throw new RangeError(`@ft/dates: invalid Gregorian day for ${what}: ${JSON.stringify(d)}`);
}

/** JDN of a Gregorian day (noon-based integer day count; 2000-01-01 = 2451545). */
export function toJulianDay(d: GregorianDay): number {
  assertValid(d, 'toJulianDay');
  return jdnUnchecked(d.year, d.month, d.day);
}

/** Fliegel and Van Flandern, written with floor division so it also holds for negative years. */
function jdnUnchecked(year: number, month: number, day: number): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return (
    day + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045
  );
}

export function fromJulianDay(jdn: number): GregorianDay {
  if (!Number.isInteger(jdn)) throw new RangeError(`@ft/dates: Julian day number must be an integer, got ${jdn}`);
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return {
    year: 100 * b + d - 4800 + Math.floor(m / 10),
    month: m + 3 - 12 * Math.floor(m / 10),
    day: e - Math.floor((153 * m + 2) / 5) + 1,
  };
}

export function addDays(d: GregorianDay, n: number): GregorianDay {
  assertValid(d, 'addDays');
  if (!Number.isInteger(n)) throw new RangeError(`@ft/dates: addDays needs an integer day count, got ${n}`);
  return fromJulianDay(jdnUnchecked(d.year, d.month, d.day) + n);
}

/** Sort comparator (-1, 0, 1). Compares field by field and never throws, so it is safe on unvalidated data. */
export function compareDays(a: GregorianDay, b: GregorianDay): number {
  if (a.year !== b.year) return a.year < b.year ? -1 : 1;
  if (a.month !== b.month) return a.month < b.month ? -1 : 1;
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  return 0;
}

/** Signed number of days from `a` to `b` (positive when `b` is later). */
export function daysBetween(a: GregorianDay, b: GregorianDay): number {
  assertValid(a, 'daysBetween');
  assertValid(b, 'daysBetween');
  return jdnUnchecked(b.year, b.month, b.day) - jdnUnchecked(a.year, a.month, a.day);
}

/** 0 = Sunday ... 6 = Saturday. */
export function dayOfWeek(d: GregorianDay): number {
  return (((toJulianDay(d) + 1) % 7) + 7) % 7;
}

/** "YYYY-MM-DD" (years outside 0-9999 are written with a sign, as in ISO 8601 expanded form). */
export function formatIsoDay(d: GregorianDay): string {
  const pad = (n: number, w: number) => String(Math.abs(n)).padStart(w, '0');
  const y = d.year >= 0 && d.year <= 9999 ? pad(d.year, 4) : `${d.year < 0 ? '-' : '+'}${pad(d.year, 6)}`;
  return `${y}-${pad(d.month, 2)}-${pad(d.day, 2)}`;
}

/** Parses "YYYY-MM-DD"; returns null when malformed or not a real day. */
export function parseIsoDay(text: string): GregorianDay | null {
  const m = /^([+-]?\d{4,6})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const d = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  return isValidGregorian(d) ? d : null;
}

/** Feb 29 (or any day past the month's end) moved to the month's last day. */
export function clampDay(year: number, month: number, day: number): { date: GregorianDay; clamped: boolean } {
  const last = daysInMonth(year, month);
  if (last === 0) throw new RangeError(`@ft/dates: invalid month ${month}`);
  return day > last ? { date: { year, month, day: last }, clamped: true } : { date: { year, month, day }, clamped: false };
}
