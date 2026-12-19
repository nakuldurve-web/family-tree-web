/* PUBLIC API CONTRACT — implementations replace the stubs; keep these signatures. */
import type {
  CalendarContext, CalendarEngine, CalendarId, DateParts, FamilyDate, GregorianDay,
  HinduCalendarId, Masa, Occurrence, Paksha, RecurrenceRule,
} from './types';
export * from './types';

const todo = (name: string): never => { throw new Error(`@ft/dates: ${name} not implemented`); };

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
  /** A tithi that begins after this sunrise and ends before the next one (skipped). */
  kshayaTithiIndex?: number;
}

export const gregorianEngine: CalendarEngine = { ids: ['gregorian'], toGregorian: () => todo('gregorianEngine'), fromGregorian: () => todo('gregorianEngine') };
export const hinduEngine: CalendarEngine = { ids: ['hindu-amanta', 'hindu-purnimanta'], toGregorian: () => todo('hinduEngine'), fromGregorian: () => todo('hinduEngine') };

export function registerEngine(_engine: CalendarEngine): void { todo('registerEngine'); }
export function getEngine(_id: CalendarId): CalendarEngine | null { return todo('getEngine'); }
export function toGregorian(_parts: DateParts, _ctx: CalendarContext): GregorianDay | null { return todo('toGregorian'); }
export function fromGregorian(_day: GregorianDay, _calendar: CalendarId, _ctx: CalendarContext): DateParts { return todo('fromGregorian'); }

/** Hindu calendar facts for a civil day (observance defaults to sunrise). */
export function hinduDayInfo(_day: GregorianDay, _ctx: CalendarContext): HinduDayInfo { return todo('hinduDayInfo'); }
/** Tithi index (1-30) at an instant. */
export function tithiIndexAt(_instant: Date): number { return todo('tithiIndexAt'); }
/** The Hindu date (for a death anniversary etc.) of a Gregorian day under a convention. */
export function hinduDateOf(_day: GregorianDay, _calendar: HinduCalendarId, _ctx: CalendarContext): Required<Omit<import('./types').HinduParts, 'adhik'>> & { adhik: boolean } { return todo('hinduDateOf'); }

/** Next `count` occurrences on or after `from`. */
export function nextOccurrences(_rule: RecurrenceRule, _from: GregorianDay, _count: number, _ctx: CalendarContext): Occurrence[] { return todo('nextOccurrences'); }
/** All occurrences in [from, to] inclusive. */
export function occurrencesBetween(_rule: RecurrenceRule, _from: GregorianDay, _to: GregorianDay, _ctx: CalendarContext): Occurrence[] { return todo('occurrencesBetween'); }

/** Derived Gregorian approximation of a FamilyDate (uses existing `approx` or converts when possible). */
export function approxOf(_date: FamilyDate, _ctx?: CalendarContext): { year: number; month?: number; day?: number } | null { return todo('approxOf'); }
/** Sort comparator; undefined/unknown dates sort last. */
export function compareFamilyDates(_a: FamilyDate | undefined, _b: FamilyDate | undefined): number { return todo('compareFamilyDates'); }
/** Whole years between birth and `on`, or null if unknown. */
export function ageOn(_birth: FamilyDate | undefined, _on: GregorianDay): number | null { return todo('ageOn'); }
/** Parse "1950", "1950-03", "1950-03-14", "14 Mar 1950", "abt 1950", "before 1960", "BET 1950 AND 1955". */
export function parseFamilyDate(_text: string): FamilyDate | null { return todo('parseFamilyDate'); }
/** Human-readable text, e.g. "about 1950", "14 March 1950", "Bhadrapada Krishna 5". */
export function formatFamilyDate(_date: FamilyDate, _locale?: string): string { return todo('formatFamilyDate'); }

export function isValidGregorian(_d: GregorianDay): boolean { return todo('isValidGregorian'); }
export function addDays(_d: GregorianDay, _n: number): GregorianDay { return todo('addDays'); }
export function compareDays(_a: GregorianDay, _b: GregorianDay): number { return todo('compareDays'); }
export function daysBetween(_a: GregorianDay, _b: GregorianDay): number { return todo('daysBetween'); }
export function todayIn(_tz: string, _now: Date): GregorianDay { return todo('todayIn'); }
