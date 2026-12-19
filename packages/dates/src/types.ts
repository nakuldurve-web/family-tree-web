/**
 * Calendar-aware dates.
 *
 * Rule: a date remembers the calendar it was entered in. Converting a lunar or
 * tithi date to Gregorian loses the anniversary, so the original parts are the
 * source of truth and `approx` is only a derived sort key.
 */

export type CalendarId =
  | 'gregorian'
  | 'hindu-amanta' // month ends at new moon (Marathi, Gujarati, Kannada, Telugu)
  | 'hindu-purnimanta' // month ends at full moon (most Hindi-speaking regions)
  | 'hijri'
  | 'hebrew'
  | 'chinese-lunar'
  | 'korean-lunar'
  | 'vietnamese-lunar'
  | 'bikram-sambat'
  | 'bangla';

export type HinduCalendarId = 'hindu-amanta' | 'hindu-purnimanta';
export type EastAsianLunarCalendarId = 'chinese-lunar' | 'korean-lunar' | 'vietnamese-lunar';

/** How certain / bounded a date is. */
export type DateQualifier = 'exact' | 'about' | 'before' | 'after' | 'calculated' | 'estimated';

export interface GregorianDay {
  year: number;
  /** 1-12 */
  month: number;
  /** 1-31 */
  day: number;
}

export interface GregorianParts {
  calendar: 'gregorian';
  year?: number;
  month?: number;
  day?: number;
}

/** Lunar month names, in chaitradi order. */
export type Masa =
  | 'chaitra'
  | 'vaishakha'
  | 'jyeshtha'
  | 'ashadha'
  | 'shravana'
  | 'bhadrapada'
  | 'ashvin'
  | 'kartika'
  | 'margashirsha'
  | 'pausha'
  | 'magha'
  | 'phalguna';

export const MASAS: readonly Masa[] = [
  'chaitra',
  'vaishakha',
  'jyeshtha',
  'ashadha',
  'shravana',
  'bhadrapada',
  'ashvin',
  'kartika',
  'margashirsha',
  'pausha',
  'magha',
  'phalguna',
] as const;

/** Waxing (shukla) or waning (krishna) fortnight. */
export type Paksha = 'shukla' | 'krishna';

export interface HinduParts {
  calendar: HinduCalendarId;
  /** Vikram Samvat year (chaitradi). Optional: anniversaries do not need it. */
  year?: number;
  masa?: Masa;
  /** True for an intercalary (adhik) month. */
  adhik?: boolean;
  paksha?: Paksha;
  /** 1-15 within the paksha. Krishna 15 = amavasya, Shukla 15 = purnima. */
  tithi?: number;
}

export interface LunarParts {
  calendar: EastAsianLunarCalendarId;
  year?: number;
  /** 1-12 */
  month?: number;
  leapMonth?: boolean;
  /** 1-30 */
  day?: number;
}

export interface GenericParts {
  calendar: 'hijri' | 'hebrew' | 'bikram-sambat' | 'bangla';
  year?: number;
  month?: number;
  day?: number;
}

export type DateParts = GregorianParts | HinduParts | LunarParts | GenericParts;

/** A (possibly partial, possibly uncertain) date in any calendar. */
export interface FamilyDate {
  parts: DateParts;
  /** Defaults to 'exact'. */
  qualifier?: DateQualifier;
  /** When set, the date is a range from `parts` to `rangeEnd` (GEDCOM "BET ... AND ..."). */
  rangeEnd?: DateParts;
  /** What the user originally typed, if it was free text. */
  original?: string;
  /** Derived Gregorian approximation, used only for sorting and age maths. */
  approx?: { year: number; month?: number; day?: number };
}

export interface GeoLocation {
  /** Degrees, north positive. */
  lat: number;
  /** Degrees, east positive. */
  lng: number;
  /** IANA time zone, e.g. "Asia/Kolkata". */
  tz: string;
  /** Metres; optional. */
  elevation?: number;
  label?: string;
}

/**
 * Which moment of the civil day decides the tithi.
 * - sunrise: the tithi prevailing at local sunrise (the "day's" tithi in panchangs)
 * - aparahna: the tithi prevailing in the afternoon (used for shraddha)
 */
export type TithiObservance = 'sunrise' | 'aparahna';

export interface CalendarContext {
  location: GeoLocation;
  observance?: TithiObservance;
}

export interface CalendarEngine {
  readonly ids: readonly CalendarId[];
  /** Convert a complete-enough date to a Gregorian day. Returns null when parts are insufficient or invalid. */
  toGregorian(parts: DateParts, ctx: CalendarContext): GregorianDay | null;
  /** Express a Gregorian day in this engine's calendar. */
  fromGregorian(day: GregorianDay, calendar: CalendarId, ctx: CalendarContext): DateParts;
}

/** How a recurring observance (birthday, death anniversary, festival) repeats. */
export type RecurrenceRule =
  | { kind: 'yearly-gregorian'; month: number; day: number }
  | {
      kind: 'yearly-tithi';
      calendar: HinduCalendarId;
      masa: Masa;
      paksha: Paksha;
      tithi: number;
      observance: TithiObservance;
      /** In a year with an adhik month of the same name: observe in the nija (regular) month, the adhik month, or both. */
      adhikPolicy: 'nija' | 'adhik' | 'both';
    }
  | {
      kind: 'yearly-lunar';
      calendar: EastAsianLunarCalendarId;
      month: number;
      day: number;
      leapPolicy: 'regular' | 'leap' | 'both';
    }
  | { kind: 'fixed-observance'; id: FixedObservanceId }
  | { kind: 'nth-anniversary'; base: GregorianDay; years: number[] };

/** Named observances the engines know how to compute. */
export type FixedObservanceId =
  | 'pitru-paksha-start' // Bhadrapada (purnimanta Ashvin) Krishna Pratipada
  | 'sarva-pitri-amavasya' // Mahalaya Amavasya, last day of Pitru Paksha
  | 'qingming'
  | 'chuseok'
  | 'dia-de-muertos';

export interface Occurrence {
  date: GregorianDay;
  /** The calendar date that produced this occurrence (e.g. the tithi). */
  source: DateParts;
  /** Set when the result needed a judgement call (kshaya tithi, adhik month, leap month). */
  note?: 'kshaya-tithi' | 'vriddhi-tithi' | 'adhik-month' | 'leap-month' | 'day-clamped';
}
