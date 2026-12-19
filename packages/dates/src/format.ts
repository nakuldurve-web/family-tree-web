/**
 * Human-readable dates. English wording by default. A non-English locale only
 * changes how Gregorian months and days are written (via Intl); qualifier words
 * and Hindu month names stay English until translated terms are reviewed.
 */
import { daysInMonth } from './gregorian';
import { MASAS } from './types';
import type { DateParts, FamilyDate, GregorianParts } from './types';

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const MASA_LABELS: Record<string, string> = {
  chaitra: 'Chaitra', vaishakha: 'Vaishakha', jyeshtha: 'Jyeshtha', ashadha: 'Ashadha', shravana: 'Shravana', bhadrapada: 'Bhadrapada',
  ashvin: 'Ashvin', kartika: 'Kartika', margashirsha: 'Margashirsha', pausha: 'Pausha', magha: 'Magha', phalguna: 'Phalguna',
};

const HIJRI_MONTHS = ['Muharram', 'Safar', "Rabi' al-Awwal", "Rabi' al-Thani", 'Jumada al-Ula', 'Jumada al-Akhirah', 'Rajab', "Sha'ban", 'Ramadan', 'Shawwal', "Dhu al-Qa'dah", 'Dhu al-Hijjah'];
const BIKRAM_MONTHS = ['Baishakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Asoj', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
const BANGLA_MONTHS = ['Boishakh', 'Joishtho', 'Asharh', 'Srabon', 'Bhadro', 'Ashwin', 'Kartik', 'Ogrohayon', 'Poush', 'Magh', 'Falgun', 'Choitro'];

const LUNAR_LABELS: Record<string, string> = {
  'chinese-lunar': 'Chinese lunar',
  'korean-lunar': 'Korean lunar',
  'vietnamese-lunar': 'Vietnamese lunar',
};

// A Map, so a malformed stored qualifier such as "constructor" finds nothing.
const QUALIFIER_WORDS = new Map<string, string>([
  ['about', 'about'],
  ['before', 'before'],
  ['after', 'after'],
  ['calculated', 'calculated'],
  ['estimated', 'estimated'],
]);

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const validMonth = (m: unknown): m is number => isInt(m) && m >= 1 && m <= 12;

/** The day, if the month has it; a year-less 29 February is kept (leap-year birthday). */
function validDay(p: GregorianParts): number | undefined {
  if (!validMonth(p.month) || !isInt(p.day) || p.day < 1) return undefined;
  return p.day <= daysInMonth(isInt(p.year) ? p.year : 2000, p.month) ? p.day : undefined;
}

/** Astronomical year 0 is 1 BC. */
const yearText = (y: number): string => (y > 0 ? String(y) : `${1 - y} BC`);

function isEnglish(locale: string): boolean {
  return /^en(?:-|$)/i.test(locale);
}

function gregorianIntl(p: GregorianParts, locale: string): string | null {
  const month = validMonth(p.month) ? p.month : undefined;
  const year = isInt(p.year) && p.year > 0 ? p.year : undefined;
  const day = validDay(p);
  const opts: Intl.DateTimeFormatOptions = { timeZone: 'UTC' };
  if (year !== undefined) opts.year = 'numeric';
  if (month !== undefined) opts.month = 'long';
  if (day !== undefined) opts.day = 'numeric';
  if (opts.year === undefined && opts.month === undefined) return null;
  const d = new Date(0);
  // 2000 is a leap year, so a year-less 29 February still renders.
  d.setUTCFullYear(year ?? 2000, (month ?? 1) - 1, day ?? 1);
  try {
    return new Intl.DateTimeFormat(locale, opts).format(d);
  } catch {
    return null;
  }
}

function formatGregorian(p: GregorianParts, locale: string): string {
  // Intl writes BC years with locale-specific eras inconsistently, so those stay English.
  if (!isEnglish(locale) && !(isInt(p.year) && p.year <= 0)) {
    const intl = gregorianIntl(p, locale);
    if (intl) return intl;
  }
  const month = validMonth(p.month) ? MONTHS_EN[p.month - 1] : undefined;
  const dayNum = validDay(p);
  const day = dayNum !== undefined ? String(dayNum) : undefined;
  const year = isInt(p.year) ? yearText(p.year) : undefined;
  return [day, month, year].filter(Boolean).join(' ');
}

function formatHindu(p: Extract<DateParts, { calendar: 'hindu-amanta' | 'hindu-purnimanta' }>): string {
  const words: string[] = [];
  if (p.adhik === true) words.push('Adhik');
  if (p.masa && (MASAS as readonly string[]).includes(p.masa)) words.push(MASA_LABELS[p.masa] ?? p.masa);
  if (p.paksha === 'shukla') words.push('Shukla');
  if (p.paksha === 'krishna') words.push('Krishna');
  if (isInt(p.tithi)) words.push(String(p.tithi));
  const main = words.join(' ');
  if (!isInt(p.year)) return main;
  return main ? `${main}, VS ${p.year}` : `VS ${p.year}`;
}

function formatNamedMonths(day: unknown, month: unknown, year: unknown, names: string[], era: string): string {
  const m = validMonth(month) ? names[month - 1] : undefined;
  const d = m && isInt(day) ? String(day) : undefined;
  const y = isInt(year) ? `${year} ${era}` : undefined;
  return [d, m, y].filter(Boolean).join(' ');
}

function formatParts(parts: DateParts | undefined, locale: string): string {
  if (!parts || typeof parts !== 'object') return '';
  switch (parts.calendar) {
    case 'gregorian':
      return formatGregorian(parts, locale);
    case 'hindu-amanta':
    case 'hindu-purnimanta':
      return formatHindu(parts);
    case 'chinese-lunar':
    case 'korean-lunar':
    case 'vietnamese-lunar': {
      const bits: string[] = [];
      if (isInt(parts.year)) bits.push(String(parts.year));
      if (isInt(parts.month)) bits.push(`${parts.leapMonth ? 'leap ' : ''}month ${parts.month}`);
      if (isInt(parts.day)) bits.push(`day ${parts.day}`);
      if (bits.length === 0) return '';
      return `${LUNAR_LABELS[parts.calendar]} ${bits.join(', ')}`;
    }
    case 'hijri':
      return formatNamedMonths(parts.day, parts.month, parts.year, HIJRI_MONTHS, 'AH');
    case 'bikram-sambat':
      return formatNamedMonths(parts.day, parts.month, parts.year, BIKRAM_MONTHS, 'BS');
    case 'bangla':
      return formatNamedMonths(parts.day, parts.month, parts.year, BANGLA_MONTHS, 'Bangabda');
    case 'hebrew': {
      // Hebrew month numbering differs between conventions (Nisan-first vs Tishrei-first), so stay numeric.
      const bits: string[] = [];
      if (isInt(parts.year)) bits.push(String(parts.year));
      if (isInt(parts.month)) bits.push(`month ${parts.month}`);
      if (isInt(parts.day)) bits.push(`day ${parts.day}`);
      return bits.length ? `Hebrew ${bits.join(', ')}` : '';
    }
    default:
      return '';
  }
}

/** e.g. "about 1950", "14 March 1950", "Adhik Shravana Shukla 5, VS 2080", "between 1950 and 1955". */
export function formatFamilyDate(date: FamilyDate, locale = 'en'): string {
  if (!date || typeof date !== 'object') return 'unknown';
  const main = formatParts(date.parts, locale);
  if (date.rangeEnd) {
    const end = formatParts(date.rangeEnd, locale);
    if (main && end) return `between ${main} and ${end}`;
  }
  if (!main) return date.original?.trim() || 'unknown';
  const word = typeof date.qualifier === 'string' ? QUALIFIER_WORDS.get(date.qualifier) : undefined;
  return word ? `${word} ${main}` : main;
}
