/**
 * Sorting and age maths for FamilyDate. The original calendar parts stay the
 * source of truth; everything here works on a derived Gregorian approximation.
 */
import { daysInMonth, isValidGregorian } from './gregorian';
import { isMasa, resolveHinduParts } from './hindu';
import { MASAS } from './types';
import type { CalendarContext, DateParts, FamilyDate, GregorianDay } from './types';

export interface ApproxDate {
  year: number;
  month?: number;
  day?: number;
}

/**
 * Location used to place a Hindu date when the caller gives none: Ujjain, the
 * traditional prime meridian of Indian astronomy. Good enough for a sort key;
 * the civil day can differ by one from a family's own reference location.
 */
export const DEFAULT_HINDU_CONTEXT: Readonly<CalendarContext> = Object.freeze({
  // Frozen: it is shared module state, so a consumer mutating it would move every default sort key.
  location: Object.freeze({ lat: 23.1765, lng: 75.7885, tz: 'Asia/Kolkata', label: 'Ujjain' }),
});

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Keeps only the leading components that make sense: a day needs a valid month, a month needs a year. */
function sanitize(year: unknown, month: unknown, day: unknown): ApproxDate | null {
  if (!isInt(year)) return null;
  const out: ApproxDate = { year };
  if (isInt(month) && month >= 1 && month <= 12) {
    out.month = month;
    if (isInt(day) && day >= 1 && day <= daysInMonth(year, month)) out.day = day;
  }
  return out;
}

/** Rough Gregorian year (and month) of a Hindu date that cannot be resolved to a day. */
function estimateHindu(year: number, masa: unknown): ApproxDate {
  if (!isMasa(masa)) return { year: year - 57 };
  const i = MASAS.indexOf(masa);
  // Amanta Chaitra mostly covers April, Vaishakha May, ... Pausha January.
  return { year: year - 57 + (i >= 9 ? 1 : 0), month: ((i + 3) % 12) + 1 };
}

/**
 * Year-level approximations for calendars without an engine. Each era's year
 * starts at a known point of the Gregorian year:
 * - Hijri: year H starts about 621.5643 + 0.970229 H (Gregorian years).
 * - Hebrew: AM year starts at Tishrei (Sep/Oct); Jan-Sep lie in Gregorian H - 3760.
 * - East Asian lunar: the year starts Jan/Feb, so it is the Gregorian year except the 12th month.
 * - Bikram Sambat (Nepal) and Bangla: start mid-April; months 10-12 lie in the next Gregorian year.
 */
function estimateOther(parts: DateParts): ApproxDate | null {
  const year = parts.year;
  if (!isInt(year)) return null;
  const month = 'month' in parts && isInt(parts.month) ? parts.month : undefined;
  switch (parts.calendar) {
    case 'hijri':
      return { year: Math.floor(621.5643 + 0.970229 * (year + ((month ?? 1) - 1) / 12)) };
    case 'hebrew':
      return { year: year - 3760 };
    case 'chinese-lunar':
    case 'korean-lunar':
    case 'vietnamese-lunar':
      return { year: year + (month === 12 ? 1 : 0) };
    case 'bikram-sambat':
      return { year: year - 57 + (month !== undefined && month >= 10 ? 1 : 0) };
    case 'bangla':
      return { year: year + 593 + (month !== undefined && month >= 10 ? 1 : 0) };
    default:
      return null;
  }
}

function approxOfParts(parts: DateParts | undefined, ctx: CalendarContext | undefined): ApproxDate | null {
  if (!parts || typeof parts !== 'object') return null;
  switch (parts.calendar) {
    case 'gregorian':
      return sanitize(parts.year, parts.month, parts.day);
    case 'hindu-amanta':
    case 'hindu-purnimanta': {
      if (!isInt(parts.year)) return null;
      const resolved = resolveHinduParts(parts, ctx ?? DEFAULT_HINDU_CONTEXT);
      if (resolved) return { ...resolved.day };
      return estimateHindu(parts.year, parts.masa);
    }
    default:
      return estimateOther(parts);
  }
}

export function approxOf(date: FamilyDate, ctx?: CalendarContext): ApproxDate | null {
  if (!date || typeof date !== 'object') return null;
  if (date.approx) {
    const a = sanitize(date.approx.year, date.approx.month, date.approx.day);
    if (a) return a;
  }
  return approxOfParts(date.parts, ctx);
}

const sign = (n: number): number => (n < 0 ? -1 : n > 0 ? 1 : 0);

/** Missing components sort before present ones, so "1950" < "1950-03" < "1950-03-14": a total order. */
function compareComponent(a: number | undefined, b: number | undefined): number {
  if (a === undefined) return b === undefined ? 0 : -1;
  if (b === undefined) return 1;
  return sign(a - b);
}

/**
 * Sort comparator. Unknown or unplaceable dates sort last. Dates compare by
 * year, then month, then day, as far as both are known; when one stops early
 * it sorts first. Qualifiers (about/before/after) and range ends are ignored.
 */
export function compareFamilyDates(a: FamilyDate | undefined, b: FamilyDate | undefined): number {
  const ka = a ? approxOf(a) : null;
  const kb = b ? approxOf(b) : null;
  if (!ka) return kb ? 1 : 0;
  if (!kb) return -1;
  return compareComponent(ka.year, kb.year) || compareComponent(ka.month, kb.month) || compareComponent(ka.day, kb.day);
}

/** Latest calendar day an approximation can stand for ("1950" -> 31 Dec 1950). */
function latestDay(a: ApproxDate): GregorianDay {
  const month = a.month ?? 12;
  return { year: a.year, month, day: a.day ?? daysInMonth(a.year, month) };
}

function laterOf(x: ApproxDate, y: ApproxDate): ApproxDate {
  const a = latestDay(x);
  const b = latestDay(y);
  const cmp = compareComponent(a.year, b.year) || compareComponent(a.month, b.month) || compareComponent(a.day, b.day);
  return cmp > 0 ? x : y;
}

/**
 * Whole years from birth to `on`, or null when unknown or `on` is before the birth.
 *
 * Partial dates give the age the person has certainly reached (a lower bound):
 * born "1950", on 2000-06-01 gives 49, because the birthday might be later in
 * the year. A range uses its later bound (the latest possible birth). Qualifiers are
 * ignored. A 29 February birthday counts as reached on 1 March in common years.
 */
export function ageOn(birth: FamilyDate | undefined, on: GregorianDay): number | null {
  if (!isValidGregorian(on)) throw new RangeError(`@ft/dates: invalid day ${JSON.stringify(on)}`);
  if (!birth) return null;
  const start = approxOf(birth);
  const end = birth.rangeEnd ? approxOfParts(birth.rangeEnd, undefined) : null;
  // A range's later bound is the latest possible birth. Ranges are not always typed
  // in order ("BET 1955 AND 1950" parses), so take whichever bound is later.
  const b = start && end ? laterOf(start, end) : (end ?? start);
  if (!b) return null;
  // Latest possible birthday within the birth year, given what is known.
  const { month, day } = latestDay(b);
  const reached = on.month > month || (on.month === month && on.day >= day);
  const years = on.year - b.year - (reached ? 0 : 1);
  if (years >= 0) return years;
  // Born in the same year as `on` but possibly before it: age 0 unless `on` is certainly before the birth.
  if (on.year === b.year) {
    const earliestMonth = b.month ?? 1;
    const earliestDay = b.day ?? 1;
    const afterEarliest = on.month > earliestMonth || (on.month === earliestMonth && on.day >= earliestDay);
    return afterEarliest ? 0 : null;
  }
  return null;
}
