/**
 * Free-text date parsing. Accepts ISO-like forms, English month names and
 * abbreviations, GEDCOM qualifiers (ABT, EST, CAL, BEF, AFT, BET ... AND, FROM ... TO)
 * and Hindu dates such as "Adhik Shravana Shukla 5, VS 2080". The text as typed is
 * kept in `original`. Ambiguous input returns null rather than a guess.
 */
import { daysInMonth, isValidGregorian } from './gregorian';
import { MASAS } from './types';
import type { DateParts, DateQualifier, FamilyDate, GregorianParts, HinduCalendarId, HinduParts, Masa, Paksha } from './types';

export interface ParseOptions {
  /** Calendar for Hindu text without an explicit "amanta"/"purnimanta" word. Default 'hindu-amanta'. */
  hinduCalendar?: HinduCalendarId;
  /**
   * How to read all-numeric dates such as "03/04/1950". By default only forms
   * that can be read one way (e.g. "25/12/1950") are accepted.
   */
  numericOrder?: 'dmy' | 'mdy';
}

// Lookup tables are Maps, not object literals: user text such as "constructor" or
// "__proto__" must not resolve through Object.prototype.
const MONTH_WORDS = new Map<string, number>();
['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'].forEach(
  (name, i) => {
    MONTH_WORDS.set(name, i + 1);
    MONTH_WORDS.set(name.slice(0, 3), i + 1);
  },
);
MONTH_WORDS.set('sept', 9);

const MASA_WORDS = new Map<string, Masa>();
const masaVariants: Record<Masa, string[]> = {
  chaitra: ['chaitra', 'chaitr', 'chait', 'chaitar', 'caitra'],
  vaishakha: ['vaishakha', 'vaishakh', 'vaisakha', 'vaisakh', 'baisakh', 'baishakh', 'vaishaakh', 'vaisakhi'],
  jyeshtha: ['jyeshtha', 'jyeshth', 'jyestha', 'jyeshta', 'jeth', 'jaith', 'jeshtha', 'jyaishtha'],
  ashadha: ['ashadha', 'ashadh', 'asadha', 'asadh', 'aashadh', 'aashadha', 'asharh', 'ashad'],
  shravana: ['shravana', 'shravan', 'sravana', 'sravan', 'shrawan', 'sawan', 'saawan', 'savan'],
  bhadrapada: ['bhadrapada', 'bhadrapad', 'bhadra', 'bhadon', 'bhado', 'bhadrapadh', 'bhadrpad'],
  ashvin: ['ashvin', 'ashwin', 'ashvina', 'ashwina', 'asvina', 'asvin', 'aswin', 'ashvini', 'kunwar', 'asoj'],
  kartika: ['kartika', 'kartik', 'karthika', 'karthik', 'kaartik'],
  margashirsha: ['margashirsha', 'margashirsh', 'margashira', 'margasira', 'margshirsh', 'margasheersha', 'agrahayana', 'aghan', 'agahan'],
  pausha: ['pausha', 'paush', 'pausa', 'posh', 'poush', 'pushya'],
  magha: ['magha', 'magh', 'maagh'],
  phalguna: ['phalguna', 'phalgun', 'falgun', 'phagun', 'phalgoon', 'falguna'],
};
for (const m of MASAS) for (const w of masaVariants[m]) MASA_WORDS.set(w, m);

const PAKSHA_WORDS = new Map<string, Paksha>();
for (const w of ['shukla', 'sukla', 'shukl', 'shuddha', 'shudha', 'sud', 'sudi', 'shudi', 'suddha', 'shuklapaksha']) PAKSHA_WORDS.set(w, 'shukla');
for (const w of ['krishna', 'krsna', 'krishn', 'krushna', 'vadya', 'vad', 'vadi', 'badi', 'bahula', 'vady', 'krishnapaksha']) PAKSHA_WORDS.set(w, 'krishna');

/** Tithi names; 15 is split because purnima implies shukla and amavasya implies krishna. */
const TITHI_WORDS = new Map<string, { tithi: number; paksha?: Paksha }>();
const tithiVariants: [number, string[]][] = [
  [1, ['pratipada', 'pratipad', 'pratipat', 'padwa', 'padva', 'prathama', 'padyami']],
  [2, ['dwitiya', 'dvitiya', 'bij', 'beej', 'dooj', 'duj', 'vidiya']],
  [3, ['tritiya', 'trutiya', 'teej', 'tij']],
  [4, ['chaturthi', 'chauth', 'chavath', 'chaturthee']],
  [5, ['panchami', 'pancham', 'panchmi']],
  [6, ['shashthi', 'shashti', 'sashti', 'shasthi', 'chhath', 'chhathi']],
  [7, ['saptami', 'satam']],
  [8, ['ashtami', 'astami', 'atham']],
  [9, ['navami', 'naumi', 'nomi']],
  [10, ['dashami', 'dasami', 'dasmi']],
  [11, ['ekadashi', 'ekadasi', 'gyaras', 'ekadashee']],
  [12, ['dwadashi', 'dvadashi', 'dwadasi', 'baras', 'barasi']],
  [13, ['trayodashi', 'trayodasi', 'teras', 'terasi']],
  [14, ['chaturdashi', 'chaturdasi', 'chaudas', 'chaturdashee']],
];
for (const [n, words] of tithiVariants) for (const w of words) TITHI_WORDS.set(w, { tithi: n });
for (const w of ['purnima', 'poornima', 'pournima', 'purnamasi', 'punav', 'punam', 'poonam']) TITHI_WORDS.set(w, { tithi: 15, paksha: 'shukla' });
for (const w of ['amavasya', 'amavas', 'amas', 'amavasi', 'amavasai', 'amavashya']) TITHI_WORDS.set(w, { tithi: 15, paksha: 'krishna' });

const ADHIK_WORDS = new Set(['adhik', 'adhika', 'adhikmas', 'adhikmaas', 'purushottam', 'purushottama', 'mala', 'mal', 'malmas']);
const NIJA_WORDS = new Set(['nija', 'nij', 'shuddh']);
const SAMVAT_WORDS = new Set(['vs', 'samvat', 'vikram', 'vikrami', 'sam', 'samvath', 'vikramsamvat']);
const NOISE_WORDS = new Set(['tithi', 'paksha', 'paksh', 'masa', 'maas', 'mas', 'month', 'of', 'the', 'in']);

interface Qualified {
  qualifier?: DateQualifier;
  rest: string;
}

const QUALIFIER_PATTERNS: [RegExp, DateQualifier][] = [
  [/^(?:abt\.?|about|approx\.?|approximately|around|circa)\s+/, 'about'],
  [/^(?:ca\.|c\.)\s*/, 'about'],
  [/^(?:ca|c)\s+(?=\d)/, 'about'],
  [/^~\s*/, 'about'],
  [/^(?:est\.?|estimated)\s+/, 'estimated'],
  [/^(?:cal\.?|calc\.?|calculated)\s+/, 'calculated'],
  [/^(?:bef\.?|before|by)\s+/, 'before'],
  [/^<\s*/, 'before'],
  [/^(?:aft\.?|after)\s+/, 'after'],
  [/^>\s*/, 'after'],
];

function splitQualifier(s: string): Qualified {
  for (const [re, q] of QUALIFIER_PATTERNS) {
    const m = re.exec(s);
    if (m) return { qualifier: q, rest: s.slice(m[0].length).trim() };
  }
  // A trailing question mark ("1950?") reads as "about".
  if (s.endsWith('?')) return { qualifier: 'about', rest: s.slice(0, -1).trim() };
  return { rest: s };
}

function gregorian(year?: number, month?: number, day?: number): GregorianParts | null {
  if (year !== undefined && (!Number.isInteger(year) || year < 1 || year > 9999)) return null;
  if (month !== undefined && (!Number.isInteger(month) || month < 1 || month > 12)) return null;
  if (day !== undefined) {
    if (month === undefined) return null;
    // Without a year, allow 29 February (a leap-year birthday).
    const max = year === undefined ? daysInMonth(2000, month) : daysInMonth(year, month);
    if (!Number.isInteger(day) || day < 1 || day > max) return null;
  }
  const p: GregorianParts = { calendar: 'gregorian' };
  if (year !== undefined) p.year = year;
  if (month !== undefined) p.month = month;
  if (day !== undefined) p.day = day;
  return p;
}

function parseNumeric(s: string, opts: ParseOptions): GregorianParts | null | undefined {
  let m = /^(\d{1,4})$/.exec(s);
  if (m) return gregorian(Number(m[1]));
  m = /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (m) return gregorian(Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return gregorian(Number(m[2]), Number(m[1]));
  m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) {
    const d = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
    return isValidGregorian(d) ? gregorian(d.year, d.month, d.day) : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = Number(m[3]);
    let order = opts.numericOrder;
    if (!order) {
      if (a > 12 && b <= 12) order = 'dmy';
      else if (b > 12 && a <= 12) order = 'mdy';
      else if (a === b) order = 'dmy';
      else return null;
    }
    return order === 'dmy' ? gregorian(year, b, a) : gregorian(year, a, b);
  }
  return undefined;
}

/** Token-based English dates: "14 Mar 1950", "March 14th, 1950", "MAR 1950", "1950 Mar 14", "14 March". */
function parseWords(tokens: string[]): GregorianParts | null {
  const kinds = tokens.map((t) => (MONTH_WORDS.has(t) ? 'M' : /^\d{1,4}$/.test(t) ? 'N' : '?'));
  if (kinds.includes('?') || kinds.filter((k) => k === 'M').length !== 1) return null;
  const nums = tokens.filter((_, i) => kinds[i] === 'N').map((t) => ({ v: Number(t), len: t.length }));
  const month = MONTH_WORDS.get(tokens[kinds.indexOf('M')] as string) as number;
  const pattern = kinds.join('');
  const isDay = (n: { v: number; len: number }) => n.len <= 2 && n.v >= 1 && n.v <= 31;
  const [n1, n2] = nums;
  switch (pattern) {
    case 'M':
      return gregorian(undefined, month);
    case 'NM':
    case 'MN':
      if (!n1) return null;
      return isDay(n1) ? gregorian(undefined, month, n1.v) : gregorian(n1.v, month);
    case 'NMN':
      if (!n1 || !n2) return null;
      // "1950 Mar 14" puts the year first.
      if (n1.len >= 3 && isDay(n2)) return gregorian(n1.v, month, n2.v);
      return isDay(n1) ? gregorian(n2.v, month, n1.v) : null;
    case 'MNN':
      if (!n1 || !n2 || !isDay(n1)) return null;
      return gregorian(n2.v, month, n1.v);
    default:
      return null;
  }
}

function parseHindu(tokens: string[], opts: ParseOptions): HinduParts | null | undefined {
  const hinduish = tokens.some(
    (t) => MASA_WORDS.has(t) || PAKSHA_WORDS.has(t) || TITHI_WORDS.has(t) || ADHIK_WORDS.has(t) || SAMVAT_WORDS.has(t) || t === 'amanta' || t === 'purnimanta',
  );
  if (!hinduish) return undefined;
  let calendar: HinduCalendarId = opts.hinduCalendar ?? 'hindu-amanta';
  let masa: Masa | undefined;
  let paksha: Paksha | undefined;
  let tithi: number | undefined;
  let adhik: boolean | undefined;
  let year: number | undefined;
  let expectYear = false;
  let pendingNumber: number | undefined;
  const setPaksha = (p: Paksha) => {
    if (paksha && paksha !== p) return false;
    paksha = p;
    return true;
  };
  for (const t of tokens) {
    if (expectYear) {
      if (!/^\d{3,4}$/.test(t)) return null;
      year = Number(t);
      expectYear = false;
      continue;
    }
    if (SAMVAT_WORDS.has(t)) {
      // "2080 VS": a number just before the era word is the year.
      if (pendingNumber !== undefined && pendingNumber > 15) {
        year = pendingNumber;
        pendingNumber = undefined;
      } else if (year === undefined) expectYear = true;
      continue;
    }
    if (pendingNumber !== undefined) return null;
    const masaHit = MASA_WORDS.get(t);
    const pakshaHit = PAKSHA_WORDS.get(t);
    const tithiHit = TITHI_WORDS.get(t);
    if (masaHit) {
      if (masa) return null;
      masa = masaHit;
    } else if (pakshaHit) {
      if (!setPaksha(pakshaHit)) return null;
    } else if (tithiHit) {
      if (tithi !== undefined) return null;
      tithi = tithiHit.tithi;
      if (tithiHit.paksha && !setPaksha(tithiHit.paksha)) return null;
    } else if (ADHIK_WORDS.has(t)) adhik = true;
    else if (NIJA_WORDS.has(t)) adhik = false;
    else if (t === 'amanta') calendar = 'hindu-amanta';
    else if (t === 'purnimanta') calendar = 'hindu-purnimanta';
    else if (/^\d{1,4}$/.test(t)) {
      const n = Number(t);
      if (n >= 1 && n <= 15 && tithi === undefined) tithi = n;
      else pendingNumber = n;
    } else if (!NOISE_WORDS.has(t)) return null;
  }
  // A bare large number with no "VS"/"Samvat" could be a Gregorian year typed by mistake: refuse to guess.
  if (expectYear || pendingNumber !== undefined) return null;
  if (!masa && !(paksha && tithi !== undefined) && year === undefined) return null;
  if (tithi !== undefined && !paksha) return null;
  const p: HinduParts = { calendar };
  if (year !== undefined) p.year = year;
  if (masa) p.masa = masa;
  if (adhik !== undefined) p.adhik = adhik;
  if (paksha) p.paksha = paksha;
  if (tithi !== undefined) p.tithi = tithi;
  return p;
}

function parseSimple(text: string, opts: ParseOptions): DateParts | null {
  const s = text.trim();
  if (!s) return null;
  // A sentence-final full stop ("1950.") is not part of an all-numeric date.
  const numeric = parseNumeric(s.replace(/(\d)\.$/, '$1'), opts);
  if (numeric !== undefined) return numeric;
  const tokens = s
    .replace(/(\d)(st|nd|rd|th)\b/g, '$1')
    .split(/[\s,\-/()]+|\.(?=\s|$)|\.(?=\d)/)
    .map((t) => t.replace(/\./g, ''))
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const hindu = parseHindu(tokens, opts);
  if (hindu !== undefined) return hindu;
  return parseWords(tokens);
}

export function parseFamilyDate(text: string, opts: ParseOptions = {}): FamilyDate | null {
  if (typeof text !== 'string') return null;
  const s = text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!s) return null;

  const range =
    /^(?:bet|btw|between)\.?\s+(.+?)\s+(?:and|&)\s+(.+)$/.exec(s) ??
    /^from\s+(.+?)\s+to\s+(.+)$/.exec(s) ??
    /^(\d{3,4})\s*[-\u2013\u2014]\s*(\d{3,4})$/.exec(s) ??
    /^(.+?)\s+[\u2013\u2014]\s+(.+)$/.exec(s);
  if (range) {
    const a = parseSimple(range[1] as string, opts);
    const b = parseSimple(range[2] as string, opts);
    if (!a || !b) return null;
    return { parts: a, rangeEnd: b, original: text };
  }

  const { qualifier, rest } = splitQualifier(s);
  const parts = parseSimple(rest, opts);
  if (!parts) return null;
  const out: FamilyDate = { parts, original: text };
  if (qualifier) out.qualifier = qualifier;
  return out;
}
