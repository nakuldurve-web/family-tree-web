/**
 * Small Gregorian helpers for age and ordering maths. @ft/dates owns calendar
 * conversion; here we only read `FamilyDate.approx` (or Gregorian parts) and
 * turn it into a conservative interval of possible days.
 */
import type { FamilyDate, GregorianDay } from '@ft/dates';
import { isObj } from './guards';

export interface Approx {
  year: number;
  month?: number;
  day?: number;
}

/** Inclusive interval of day numbers (days since 1970-01-01); bounds may be infinite. */
export interface DayInterval {
  lo: number;
  hi: number;
}

/** Days since 1970-01-01 for a proleptic Gregorian date (H. Hinnant's algorithm). */
export function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const mp = (m + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function civilFromDays(z: number): GregorianDay {
  const zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

export function daysInMonth(y: number, m: number): number {
  return daysFromCivil(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1) - daysFromCivil(y, m, 1);
}

const intOr = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);

function readApprox(v: unknown): Approx | null {
  if (!isObj(v)) return null;
  const year = intOr(v.year);
  if (year === undefined) return null;
  const month = intOr(v.month);
  if (month === undefined || month < 1 || month > 12) return { year };
  const day = intOr(v.day);
  if (day === undefined || day < 1) return { year, month };
  return { year, month, day: Math.min(day, daysInMonth(year, month)) };
}

/** Gregorian approximation of a date: `approx` when present, else Gregorian parts, else null. */
export function approxOfDate(date: FamilyDate | undefined): Approx | null {
  if (!isObj(date)) return null;
  const fromApprox = readApprox(date.approx);
  if (fromApprox) return fromApprox;
  const parts: unknown = date.parts;
  if (isObj(parts) && parts.calendar === 'gregorian') return readApprox(parts);
  return null;
}

function unitInterval(a: Approx): DayInterval {
  if (a.month === undefined) return { lo: daysFromCivil(a.year, 1, 1), hi: daysFromCivil(a.year, 12, 31) };
  if (a.day === undefined) {
    return { lo: daysFromCivil(a.year, a.month, 1), hi: daysFromCivil(a.year, a.month, daysInMonth(a.year, a.month)) };
  }
  const d = daysFromCivil(a.year, a.month, a.day);
  return { lo: d, hi: d };
}

/** Uncertainty added on each side of an 'about'/'estimated' date. */
const FUZZ_DAYS = 2 * 366;

/**
 * Interval of days the date may denote. 'about'/'estimated' widen by two years,
 * 'before'/'after' open one side, and a range extends to the end of `rangeEnd`
 * (unbounded when the range end is not Gregorian, since we cannot convert it here).
 */
export function dateInterval(date: FamilyDate | undefined): DayInterval | null {
  const a = approxOfDate(date);
  if (!a || !date) return null;
  let { lo, hi } = unitInterval(a);
  const q = date.qualifier;
  if (q === 'about' || q === 'estimated') {
    lo -= FUZZ_DAYS;
    hi += FUZZ_DAYS;
  } else if (q === 'before') {
    lo = -Infinity;
  } else if (q === 'after') {
    hi = Infinity;
  }
  if (date.rangeEnd !== undefined) {
    const end: unknown = date.rangeEnd;
    const ea = isObj(end) && end.calendar === 'gregorian' ? readApprox(end) : null;
    hi = ea ? Math.max(hi, unitInterval(ea).hi) : Infinity;
  }
  return { lo, hi };
}

export function isPreciseDay(i: DayInterval): boolean {
  return Number.isFinite(i.lo) && i.lo === i.hi;
}

/** Whole years from `birth` to `on`. */
export function ageBetween(birth: GregorianDay, on: GregorianDay): number {
  let age = on.year - birth.year;
  if (on.month < birth.month || (on.month === birth.month && on.day < birth.day)) age -= 1;
  return age;
}

/**
 * The youngest age the person can have on `today` given the birth date's
 * uncertainty (assumes the latest possible birth day). Null when unbounded.
 */
export function minAgeOn(date: FamilyDate | undefined, today: GregorianDay): number | null {
  const i = dateInterval(date);
  if (!i || !Number.isFinite(i.hi)) return null;
  return ageBetween(civilFromDays(i.hi), today);
}
