/**
 * GEDCOM dates ↔ FamilyDate.
 *
 * Grammar (both versions): [ABT|CAL|EST|BEF|AFT] date, BET date AND date,
 * FROM date [TO date], TO date, INT date (phrase), (phrase); a date is
 * [calendar] [[day] month] year [epoch], with month codes JAN…DEC (Hebrew and
 * French republican codes for those calendars). 5.5.1 writes calendars as
 * "@#DJULIAN@" escapes and may use dual years ("1749/50"); 7.0 writes "JULIAN"
 * and puts free text in a PHRASE substructure.
 *
 * What FamilyDate can say that GEDCOM cannot (tithi dates, other calendars,
 * a day without a year, a qualified range) is written as a Gregorian
 * approximation for other tools plus an extension structure that is
 * authoritative when we read the file back:
 *   _TITHI   Hindu calendar parts      (payload: key=value pairs, e.g. "calendar=hindu-amanta masa=phalguna paksha=krishna tithi=11")
 *   _CALDATE parts of any other calendar
 *     _END   the range end, same encoding
 *     _QUAL  the qualifier
 *     _ORIG  the original text
 *
 * The text a user typed (FamilyDate.original) goes to PHRASE (7.0), or to
 * "INT date (phrase)" / _ORIG (5.5.1). FROM…TO is read as a range and keeps
 * its text in `original`, so it is written back as FROM…TO.
 */
import { DatePartsSchema } from '@ft/api-contract';
import { approxOf, daysInMonth, formatFamilyDate, fromJulianDay, parseFamilyDate, type ApproxDate } from '@ft/dates';
import type { DateParts, DateQualifier, FamilyDate, GregorianParts } from '@ft/dates';
import type { GedcomVersion } from '../types';
import { child, node, type GedNode, type OutNode } from './lines';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_NAMES = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const HEBREW_MONTHS = ['TSH', 'CSH', 'KSL', 'TVT', 'SHV', 'ADR', 'ADS', 'NSN', 'IYR', 'SVN', 'TMZ', 'AAV', 'ELL'];
const FRENCH_MONTHS = ['VEND', 'BRUM', 'FRIM', 'NIVO', 'PLUV', 'VENT', 'GERM', 'FLOR', 'PRAI', 'MESS', 'THER', 'FRUC', 'COMP'];

/** Largest year the wire schema accepts (DatePartsSchema: ±9999). */
const MAX_YEAR = 9999;

export const TITHI_TAG = '_TITHI';
export const CALDATE_TAG = '_CALDATE';

type Cal = 'gregorian' | 'julian' | 'hebrew' | 'french' | 'other';

interface SimpleDate {
  cal: Cal;
  year: number;
  month?: number;
  day?: number;
  /** Needs the original text kept (Julian conversion, dual year, unsupported calendar). */
  lossy?: boolean;
}

const QUALIFIER_IN = new Map<string, DateQualifier>([
  ['ABT', 'about'],
  ['CAL', 'calculated'],
  ['EST', 'estimated'],
  ['BEF', 'before'],
  ['AFT', 'after'],
]);
const QUALIFIER_OUT = new Map<DateQualifier, string>([
  ['about', 'ABT'],
  ['calculated', 'CAL'],
  ['estimated', 'EST'],
  ['before', 'BEF'],
  ['after', 'AFT'],
]);

const CAL_WORDS = new Map<string, Cal>([
  ['GREGORIAN', 'gregorian'],
  ['DGREGORIAN', 'gregorian'],
  ['JULIAN', 'julian'],
  ['DJULIAN', 'julian'],
  ['HEBREW', 'hebrew'],
  ['DHEBREW', 'hebrew'],
  ['FRENCH_R', 'french'],
  ['DFRENCH R', 'french'],
  ['DFRENCH_R', 'french'],
]);

function julianLeap(y: number): boolean {
  return y % 4 === 0;
}

function monthIndex(token: string, cal: Cal): number | undefined {
  if (cal === 'hebrew') {
    const i = HEBREW_MONTHS.indexOf(token);
    return i >= 0 ? i + 1 : undefined;
  }
  if (cal === 'french') {
    const i = FRENCH_MONTHS.indexOf(token);
    return i >= 0 ? i + 1 : undefined;
  }
  const t = token.replace(/\.$/, '');
  let i = MONTHS.indexOf(t);
  if (i < 0) i = MONTH_NAMES.indexOf(t);
  if (i < 0 && t === 'SEPT') i = 8;
  return i >= 0 ? i + 1 : undefined;
}

/** One calendar date: "[calendar] [[day] month] year [epoch]". Input is upper case. */
function parseSimple(text: string): SimpleDate | null {
  let s = text.trim();
  let cal: Cal = 'gregorian';
  const esc = /^@#(D[A-Z_ ]+?)@\s*/.exec(s);
  if (esc) {
    cal = CAL_WORDS.get(esc[1] as string) ?? 'other';
    s = s.slice(esc[0].length);
  }
  let tokens = s.split(/\s+/).filter(Boolean);
  if (!esc && tokens.length > 0) {
    const first = tokens[0] as string;
    const c = CAL_WORDS.get(first);
    if (c) {
      cal = c;
      tokens = tokens.slice(1);
    } else if (/^_[A-Z0-9_]+$/.test(first)) {
      cal = 'other';
      tokens = tokens.slice(1);
    }
  }
  let bc = false;
  const last = tokens[tokens.length - 1];
  if (last !== undefined && /^(BC|B\.C\.|BCE|B\.C\.E\.)$/.test(last)) {
    bc = true;
    tokens = tokens.slice(0, -1);
  }
  if (tokens.length < 1 || tokens.length > 3) return null;
  const yearTok = tokens[tokens.length - 1] as string;
  const ym = /^(\d{1,4})(?:\/(\d{2}))?$/.exec(yearTok);
  if (!ym) return null;
  let year = Number(ym[1]);
  let lossy = cal !== 'gregorian' && cal !== 'hebrew';
  if (ym[2] !== undefined) {
    // Dual dating "1749/50": the later year is the one the modern calendar uses.
    let second = Math.floor(year / 100) * 100 + Number(ym[2]);
    if (second < year) second += 100;
    year = second;
    lossy = true;
  }
  if (bc) year = 1 - year;
  const out: SimpleDate = { cal, year };
  if (tokens.length >= 2) {
    const month = monthIndex(tokens[tokens.length - 2] as string, cal);
    if (month === undefined) return null;
    out.month = month;
  }
  if (tokens.length === 3) {
    const dt = tokens[0] as string;
    if (!/^\d{1,2}$/.test(dt)) return null;
    const day = Number(dt);
    const month = out.month as number;
    let max = 31;
    if (cal === 'gregorian') max = daysInMonth(year, month);
    else if (cal === 'julian') max = month === 2 ? (julianLeap(year) ? 29 : 28) : daysInMonth(2001, month);
    else if (cal === 'hebrew' || cal === 'french') max = 30;
    if (day < 1 || day > max) return null;
    out.day = day;
  }
  if (lossy) out.lossy = true;
  return out;
}

function julianToGregorian(y: number, m: number, d: number): { year: number; month: number; day: number } {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  const jdn = d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - 32083;
  return fromJulianDay(jdn);
}

function simpleToParts(sd: SimpleDate): DateParts | null {
  if (sd.cal === 'french' || sd.cal === 'other') return null;
  if (sd.cal === 'hebrew') {
    const p: DateParts = { calendar: 'hebrew', year: sd.year };
    if (sd.month !== undefined) p.month = sd.month;
    if (sd.day !== undefined) p.day = sd.day;
    return p;
  }
  if (sd.cal === 'julian' && sd.month !== undefined && sd.day !== undefined) {
    const g = julianToGregorian(sd.year, sd.month, sd.day);
    // Late Julian dates in year 9999 convert past the largest year a date may hold.
    return g.year <= MAX_YEAR ? { calendar: 'gregorian', ...g } : null;
  }
  const p: GregorianParts = { calendar: 'gregorian', year: sd.year };
  if (sd.month !== undefined) p.month = sd.month;
  if (sd.day !== undefined) p.day = sd.day;
  return p;
}

export type DateParse = { ok: true; date: FamilyDate; warning?: string } | { ok: false; date: FamilyDate; warning: string };

/**
 * Parses a GEDCOM date value. Text that is not GEDCOM grammar is tried with
 * @ft/dates' free-text parser, and otherwise kept as `original` with empty
 * Gregorian parts (ok: false, with a warning). Returns null for an empty value.
 */
export function parseGedcomDate(value: string): DateParse | null {
  const raw = value.replace(/\s+/g, ' ').trim();
  if (raw === '') return null;

  const phraseOnly = /^\((.*)\)$/.exec(raw);
  if (phraseOnly) return { ok: true, date: { parts: { calendar: 'gregorian' }, original: (phraseOnly[1] as string).trim() } };

  const simple = (t: string): { parts: DateParts; lossy: boolean } | null => {
    const sd = parseSimple(t);
    if (!sd) return null;
    const parts = simpleToParts(sd);
    return parts ? { parts, lossy: sd.lossy === true } : null;
  };

  let date: FamilyDate | null = null;
  let lossy = false;
  let m: RegExpExecArray | null;
  // A phrase after a date ("ABT 1890 (circa)") is not standard, but some tools write it.
  const tail = /^(?!INT\b)(.*\S)\s*\(([^()]*)\)$/i.exec(raw);
  const body = tail ? (tail[1] as string) : raw;
  const u = body.toUpperCase();
  if ((m = /^INT\.?\s+(.*?)\s*\((.*)\)$/i.exec(raw))) {
    const a = simple((m[1] as string).toUpperCase());
    if (a) date = { parts: a.parts, original: (m[2] as string).trim() };
  } else if ((m = /^(?:BET|BETWEEN)\.?\s+(.+?)\s+AND\s+(.+)$/.exec(u))) {
    const a = simple(m[1] as string);
    const b = simple(m[2] as string);
    if (a && b) {
      date = { parts: a.parts, rangeEnd: b.parts };
      lossy = a.lossy || b.lossy;
    }
  } else if ((m = /^FROM\s+(.+?)(?:\s+TO\s+(.+))?$/.exec(u))) {
    const a = simple(m[1] as string);
    const b = m[2] !== undefined ? simple(m[2]) : undefined;
    if (a && b !== null) {
      // FROM…TO is a period, not an uncertain range; the text is kept so it is written back the same way.
      date = b ? { parts: a.parts, rangeEnd: b.parts, original: raw } : { parts: a.parts, qualifier: 'after', original: raw };
    }
  } else if ((m = /^TO\s+(.+)$/.exec(u))) {
    const b = simple(m[1] as string);
    if (b) date = { parts: b.parts, qualifier: 'before', original: raw };
  } else if ((m = /^(ABT|CAL|EST|BEF|AFT)\.?\s+(.+)$/.exec(u))) {
    const a = simple(m[2] as string);
    if (a) {
      date = { parts: a.parts, qualifier: QUALIFIER_IN.get(m[1] as string) as DateQualifier };
      lossy = a.lossy;
    }
  } else {
    const a = simple(u);
    if (a) {
      date = { parts: a.parts };
      lossy = a.lossy;
    }
  }
  if (date && tail && date.original === undefined) {
    // Lossy conversions keep the whole text; otherwise the phrase is the original.
    date.original = lossy ? raw : (tail[2] as string).trim();
  }
  if (date) {
    if (lossy && date.original === undefined) date.original = raw;
    return { ok: true, date };
  }
  const loose = parseFamilyDate(raw);
  if (loose) return { ok: true, date: loose, warning: `date "${raw}" is not GEDCOM syntax; it was read as free text` };
  return { ok: false, date: { parts: { calendar: 'gregorian' }, original: raw }, warning: `date "${raw}" could not be understood; the text was kept` };
}

// ───────────────────────────── Custom part encoding ─────────────────────────────

const PART_KEYS = ['calendar', 'year', 'month', 'day', 'masa', 'adhik', 'paksha', 'tithi', 'leapMonth'] as const;

export function encodeParts(p: DateParts): string {
  const rec = p as unknown as Record<string, unknown>;
  return PART_KEYS.filter((k) => rec[k] !== undefined)
    .map((k) => `${k}=${String(rec[k])}`)
    .join(' ');
}

export function decodeParts(text: string): DateParts | null {
  const rec: Record<string, unknown> = {};
  for (const tok of text.trim().split(/\s+/).filter(Boolean)) {
    const eq = tok.indexOf('=');
    if (eq <= 0) return null;
    const k = tok.slice(0, eq);
    const v = tok.slice(eq + 1);
    if (!(PART_KEYS as readonly string[]).includes(k)) return null;
    rec[k] = v === 'true' ? true : v === 'false' ? false : /^-?\d+$/.test(v) ? Number(v) : v;
  }
  const parsed = DatePartsSchema.safeParse(rec);
  return parsed.success ? (parsed.data as DateParts) : null;
}

const isHindu = (p: DateParts): boolean => p.calendar === 'hindu-amanta' || p.calendar === 'hindu-purnimanta';

// ───────────────────────────── Writing ─────────────────────────────

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Gregorian parts GEDCOM can write: a year, and a day only with its month. */
function writable(p: DateParts | undefined): p is GregorianParts & { year: number } {
  if (!p || p.calendar !== 'gregorian') return false;
  if (!isInt(p.year) || p.year < -9998 || p.year > 9999) return false;
  if (p.month !== undefined && !(isInt(p.month) && p.month >= 1 && p.month <= 12)) return false;
  if (p.day !== undefined) {
    if (p.month === undefined || !isInt(p.day) || p.day < 1 || p.day > daysInMonth(p.year, p.month)) return false;
  }
  return true;
}

function simpleText(p: { year: number; month?: number; day?: number }, version: GedcomVersion): string {
  const year = p.year > 0 ? String(p.year) : `${1 - p.year} ${version === '7.0' ? 'BCE' : 'B.C.'}`;
  const month = p.month !== undefined ? MONTHS[p.month - 1] : undefined;
  return [p.day !== undefined && month ? String(p.day) : undefined, month, year].filter(Boolean).join(' ');
}

function standardText(d: FamilyDate, version: GedcomVersion): string | null {
  if (!writable(d.parts)) return null;
  const q = d.qualifier === 'exact' ? undefined : d.qualifier;
  if (d.rangeEnd !== undefined) {
    if (!writable(d.rangeEnd) || q !== undefined) return null;
    return `BET ${simpleText(d.parts, version)} AND ${simpleText(d.rangeEnd, version)}`;
  }
  const word = q ? QUALIFIER_OUT.get(q) : undefined;
  if (q && !word) return null;
  return `${word ? `${word} ` : ''}${simpleText(d.parts, version)}`;
}

function samePartsAndShape(a: FamilyDate, b: FamilyDate): boolean {
  const norm = (d: FamilyDate) =>
    JSON.stringify([encodeParts(d.parts), d.rangeEnd ? encodeParts(d.rangeEnd) : '', d.qualifier === 'exact' ? undefined : (d.qualifier ?? null)]);
  return norm(a) === norm(b);
}

/** FROM/TO text equivalent to the date, in canonical form (null when the original is not such text). */
function fromToText(d: FamilyDate, version: GedcomVersion): string | null {
  const orig = d.original;
  if (orig === undefined || !/^\s*(FROM|TO)\b/i.test(orig)) return null;
  const parsed = parseGedcomDate(orig);
  if (!parsed?.ok || !samePartsAndShape(parsed.date, d)) return null;
  if (!writable(d.parts) || (d.rangeEnd !== undefined && !writable(d.rangeEnd))) return null;
  if (d.rangeEnd) return `FROM ${simpleText(d.parts, version)} TO ${simpleText(d.rangeEnd, version)}`;
  return d.qualifier === 'after' ? `FROM ${simpleText(d.parts, version)}` : `TO ${simpleText(d.parts, version)}`;
}

function safeApprox(p: DateParts): ApproxDate | null {
  try {
    return approxOf({ parts: p });
  } catch {
    return null;
  }
}

/** Gregorian approximation for dates GEDCOM cannot carry (sort key for other tools). */
function approxText(d: FamilyDate, version: GedcomVersion): string {
  const a = safeApprox(d.parts);
  if (!a) return '';
  if (d.rangeEnd) {
    const b = safeApprox(d.rangeEnd);
    return b ? `BET ${simpleText(a, version)} AND ${simpleText(b, version)}` : '';
  }
  const q = d.qualifier === 'exact' ? undefined : d.qualifier;
  const word = q ? QUALIFIER_OUT.get(q) : a.day !== undefined && d.parts.year !== undefined ? undefined : 'ABT';
  return `${word ? `${word} ` : ''}${simpleText(a, version)}`;
}

/** Text that reads back unchanged from a 5.5.1 "(phrase)" payload. */
function inlinePhrase(s: string): boolean {
  return s !== '' && s === s.replace(/\s+/g, ' ').trim() && !/[()]/.test(s);
}

/** The DATE payload and its substructures for a FamilyDate. */
export function formatGedcomDate(d: FamilyDate, version: GedcomVersion): { value: string; children: OutNode[] } {
  const children: OutNode[] = [];
  const orig = d.original;
  const hasParts = (['year', 'month', 'day', 'masa', 'paksha', 'tithi'] as const).some(
    (k) => (d.parts as unknown as Record<string, unknown>)[k] !== undefined,
  );

  // Free text only: GEDCOM's own phrase form. 5.5.1 phrases sit in the payload, which is read
  // back with whitespace collapsed, so only text that survives that goes there.
  if (!hasParts && d.parts.calendar === 'gregorian' && !d.rangeEnd && (d.qualifier === undefined || d.qualifier === 'exact') && orig !== undefined && orig.trim() !== '') {
    if (version === '7.0') return { value: '', children: [node('PHRASE', orig)] };
    if (inlinePhrase(orig)) return { value: `(${orig})`, children };
  }

  const fromTo = fromToText(d, version);
  const std = fromTo ?? standardText(d, version);
  if (std !== null) {
    let value = std;
    // FROM/TO keeps its text in `original`; only a differently written original needs a phrase.
    const phrase = orig !== undefined && !(fromTo !== null && orig === fromTo) ? orig : undefined;
    if (phrase !== undefined) {
      if (version === '7.0') children.push(node('PHRASE', phrase));
      else if (fromTo === null && d.rangeEnd === undefined && (d.qualifier === undefined || d.qualifier === 'exact') && inlinePhrase(phrase)) {
        value = `INT ${std} (${phrase})`;
      } else children.push(node('_ORIG', phrase));
    }
    return { value, children };
  }

  let value = approxText(d, version);
  if (value === '') {
    const hint = formatFamilyDate(d).replace(/[\r\n()]/g, ' ');
    if (version === '7.0') children.push(node('PHRASE', hint));
    else value = `(${hint})`;
  }
  children.push(
    node(isHindu(d.parts) ? TITHI_TAG : CALDATE_TAG, encodeParts(d.parts), [
      d.rangeEnd && node('_END', encodeParts(d.rangeEnd)),
      d.qualifier !== undefined && node('_QUAL', d.qualifier),
      orig !== undefined && node('_ORIG', orig),
    ]),
  );
  return { value, children };
}

const QUALIFIERS: readonly DateQualifier[] = ['exact', 'about', 'before', 'after', 'calculated', 'estimated'];

/**
 * Reads a DATE structure. An extension structure (_TITHI/_CALDATE) wins over
 * the payload; otherwise the payload is parsed and PHRASE / _ORIG become
 * `original`.
 */
export function readGedcomDate(n: GedNode): { date?: FamilyDate; warnings: string[] } {
  const warnings: string[] = [];
  const custom = child(n, TITHI_TAG) ?? child(n, CALDATE_TAG);
  if (custom) {
    const parts = decodeParts(custom.value);
    if (parts) {
      const date: FamilyDate = { parts };
      const end = child(custom, '_END');
      if (end) {
        const e = decodeParts(end.value);
        if (e) date.rangeEnd = e;
        else warnings.push(`line ${end.line}: unreadable range end "${end.value}"`);
      }
      const q = child(custom, '_QUAL')?.value.trim();
      if (q !== undefined && (QUALIFIERS as readonly string[]).includes(q)) date.qualifier = q as DateQualifier;
      const o = child(custom, '_ORIG');
      if (o) date.original = o.value;
      return { date, warnings };
    }
    warnings.push(`line ${custom.line}: unreadable ${custom.tag} "${custom.value}"; the GEDCOM date was used instead`);
  }
  const parsed = parseGedcomDate(n.value);
  const phrase = child(n, 'PHRASE') ?? child(n, '_ORIG');
  if (!parsed) {
    if (phrase && phrase.value.trim() !== '') return { date: { parts: { calendar: 'gregorian' }, original: phrase.value }, warnings };
    return { warnings };
  }
  if (parsed.warning) warnings.push(`line ${n.line}: ${parsed.warning}`);
  const date: FamilyDate = { ...parsed.date };
  if (phrase) date.original = phrase.value;
  return { date, warnings };
}
