/**
 * Recurring observances: birthdays, anniversaries, tithi-based shraddha, festivals.
 *
 * Each rule is expanded one "cycle" at a time: a Gregorian year for
 * Gregorian-based rules, a Vikram Samvat year for tithi rules. Cycles are
 * contiguous and in order, so concatenating them yields a sorted stream.
 */
import { clampDay, compareDays, daysInMonth, isValidGregorian } from './gregorian';
import { assertLocation, sunReachesLongitude } from './astro';
import { CalendarNotAvailableError } from './engines';
import { findLunation, findTithiDay, isHinduCalendar, isMasa, isPaksha } from './hindu';
import { localDateOf } from './timezone';
import type {
  CalendarContext, FixedObservanceId, GregorianDay, HinduParts, Occurrence, RecurrenceRule,
} from './types';

type TithiRule = Extract<RecurrenceRule, { kind: 'yearly-tithi' }>;

interface Plan {
  /** First cycle that can contain an occurrence on or after `day`. */
  firstCycle(day: GregorianDay): number;
  /** Last cycle that can contain an occurrence on or before `day`. */
  lastCycle(day: GregorianDay): number;
  /** Occurrences of one cycle, sorted by date. */
  inCycle(cycle: number): Occurrence[];
}

/** Hard stop for runaway ranges (e.g. a 100 000-year occurrencesBetween). */
const MAX_CYCLES = 10_000;

const FIXED_TITHI: Partial<Record<FixedObservanceId, Omit<TithiRule, 'kind'>>> = {
  // Pitru Paksha opens on amanta Bhadrapada (purnimanta Ashvin) krishna pratipada.
  'pitru-paksha-start': { calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 1, observance: 'sunrise', adhikPolicy: 'nija' },
  // Sarva Pitri (Mahalaya) Amavasya closes it.
  'sarva-pitri-amavasya': { calendar: 'hindu-amanta', masa: 'bhadrapada', paksha: 'krishna', tithi: 15, observance: 'sunrise', adhikPolicy: 'nija' },
};

function utcDate(year: number, monthIndex: number, day: number): Date {
  const d = new Date(0);
  d.setUTCFullYear(year, monthIndex, day);
  return d;
}

function gregorianYearPlan(make: (year: number) => Occurrence[]): Plan {
  return { firstCycle: (d) => d.year, lastCycle: (d) => d.year, inCycle: make };
}

function yearlyGregorianPlan(month: number, day: number): Plan {
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new RangeError(`@ft/dates: invalid month ${month} in yearly-gregorian rule`);
  // Feb 29 is the only day that exists in some years and not others; anything else past month end is a bad rule.
  if (!Number.isInteger(day) || day < 1 || day > daysInMonth(2000, month)) throw new RangeError(`@ft/dates: invalid day ${day} for month ${month} in yearly-gregorian rule`);
  return gregorianYearPlan((year) => {
    const { date, clamped } = clampDay(year, month, day);
    const occ: Occurrence = { date, source: { calendar: 'gregorian', month, day } };
    if (clamped) occ.note = 'day-clamped';
    return [occ];
  });
}

function validateTithiRule(rule: Omit<TithiRule, 'kind'>): void {
  if (!isHinduCalendar(rule.calendar)) throw new RangeError(`@ft/dates: yearly-tithi needs a Hindu calendar, got ${String(rule.calendar)}`);
  if (!isMasa(rule.masa)) throw new RangeError(`@ft/dates: unknown masa ${String(rule.masa)}`);
  if (!isPaksha(rule.paksha)) throw new RangeError(`@ft/dates: unknown paksha ${String(rule.paksha)}`);
  if (!Number.isInteger(rule.tithi) || rule.tithi < 1 || rule.tithi > 15) throw new RangeError(`@ft/dates: tithi must be 1..15, got ${rule.tithi}`);
  if (rule.observance !== 'sunrise' && rule.observance !== 'aparahna') throw new RangeError(`@ft/dates: unknown observance ${String(rule.observance)}`);
  if (!['nija', 'adhik', 'both'].includes(rule.adhikPolicy)) throw new RangeError(`@ft/dates: unknown adhikPolicy ${String(rule.adhikPolicy)}`);
}

/**
 * The rule's own observance (sunrise/aparahna) decides the day; `ctx.observance`
 * is ignored here so a shraddha rule stays aparahna whatever the caller's default.
 *
 * Notes: kshaya/vriddhi describe how the day was chosen and win over
 * 'adhik-month', which marks occurrences in a year that had an adhik month of
 * the rule's name (so the adhik policy decided). `source.adhik` always says
 * which month was used.
 */
function yearlyTithiPlan(rule: Omit<TithiRule, 'kind'>, ctx: CalendarContext): Plan {
  validateTithiRule(rule);
  assertLocation(ctx.location);
  const tithiIndex = rule.paksha === 'shukla' ? rule.tithi : 15 + rule.tithi;
  return {
    // A Vikram Samvat year starts in March/April of Gregorian year vs - 57.
    firstCycle: (d) => d.year + 56,
    lastCycle: (d) => d.year + 57,
    inCycle(vs) {
      const nija = findLunation(vs, rule.masa, rule.paksha, false, rule.calendar);
      const adhik = findLunation(vs, rule.masa, rule.paksha, true, rule.calendar);
      const picks: { lunation: number; adhik: boolean }[] = [];
      if (!adhik) {
        if (nija) picks.push({ lunation: nija.lunation, adhik: false });
      } else {
        if (rule.adhikPolicy !== 'nija') picks.push({ lunation: adhik.lunation, adhik: true });
        if (rule.adhikPolicy !== 'adhik' && nija) picks.push({ lunation: nija.lunation, adhik: false });
      }
      const out = picks.map(({ lunation, adhik: isAdhik }): Occurrence => {
        const found = findTithiDay(lunation, tithiIndex, ctx.location, rule.observance);
        const source: HinduParts = { calendar: rule.calendar, year: vs, masa: rule.masa, paksha: rule.paksha, tithi: rule.tithi, adhik: isAdhik };
        const occ: Occurrence = { date: found.day, source };
        if (found.note) occ.note = found.note;
        else if (adhik) occ.note = 'adhik-month';
        return occ;
      });
      return out.sort((a, b) => compareDays(a.date, b.date));
    },
  };
}

/** Qingming: the civil day in China (Asia/Shanghai) on which the Sun's apparent longitude reaches 15 degrees. */
function qingmingPlan(): Plan {
  return gregorianYearPlan((year) => {
    const instant = sunReachesLongitude(15, utcDate(year, 2, 25), 20);
    const date = localDateOf(instant, 'Asia/Shanghai');
    return [{ date, source: { calendar: 'gregorian', year: date.year, month: date.month, day: date.day } }];
  });
}

function fixedObservancePlan(id: FixedObservanceId, ctx: CalendarContext): Plan {
  const tithi = FIXED_TITHI[id];
  if (tithi) return yearlyTithiPlan(tithi, ctx);
  switch (id) {
    case 'qingming':
      return qingmingPlan();
    case 'dia-de-muertos':
      return gregorianYearPlan((year) => [{ date: { year, month: 11, day: 2 }, source: { calendar: 'gregorian', year, month: 11, day: 2 } }]);
    case 'chuseok':
      throw new CalendarNotAvailableError('korean-lunar', 'chuseok is Korean lunar 8/15');
    default:
      throw new RangeError(`@ft/dates: unknown fixed observance ${String(id)}`);
  }
}

function anniversaryOccurrences(base: GregorianDay, years: number[]): Occurrence[] {
  if (!isValidGregorian(base)) throw new RangeError(`@ft/dates: invalid anniversary base ${JSON.stringify(base)}`);
  if (!Array.isArray(years) || years.some((n) => !Number.isInteger(n) || n < 0)) {
    throw new RangeError('@ft/dates: anniversary years must be non-negative integers');
  }
  const unique = [...new Set(years)].sort((a, b) => a - b);
  return unique.map((n) => {
    const { date, clamped } = clampDay(base.year + n, base.month, base.day);
    const occ: Occurrence = { date, source: { calendar: 'gregorian', year: base.year, month: base.month, day: base.day } };
    if (clamped) occ.note = 'day-clamped';
    return occ;
  });
}

function planFor(rule: RecurrenceRule, ctx: CalendarContext): Plan | Occurrence[] {
  if (!rule || typeof rule !== 'object') throw new TypeError('@ft/dates: a recurrence rule is required');
  switch (rule.kind) {
    case 'yearly-gregorian':
      return yearlyGregorianPlan(rule.month, rule.day);
    case 'yearly-tithi': {
      const { kind: _kind, ...rest } = rule;
      return yearlyTithiPlan(rest, ctx);
    }
    case 'yearly-lunar':
      throw new CalendarNotAvailableError(rule.calendar);
    case 'fixed-observance':
      return fixedObservancePlan(rule.id, ctx);
    case 'nth-anniversary':
      return anniversaryOccurrences(rule.base, rule.years);
    default:
      throw new RangeError(`@ft/dates: unknown recurrence kind ${String((rule as { kind?: unknown }).kind)}`);
  }
}

function assertDay(d: GregorianDay, what: string): void {
  if (!isValidGregorian(d)) throw new RangeError(`@ft/dates: invalid ${what} ${JSON.stringify(d)}`);
}

export function nextOccurrences(rule: RecurrenceRule, from: GregorianDay, count: number, ctx: CalendarContext): Occurrence[] {
  assertDay(from, 'from day');
  if (!Number.isInteger(count) || count < 0) throw new RangeError(`@ft/dates: count must be a non-negative integer, got ${count}`);
  const plan = planFor(rule, ctx);
  if (Array.isArray(plan)) return plan.filter((o) => compareDays(o.date, from) >= 0).slice(0, count);
  const out: Occurrence[] = [];
  let cycle = plan.firstCycle(from);
  // Every cycle of every non-finite rule yields at least one occurrence; the cap only guards bugs.
  for (let i = 0; out.length < count && i < count + 50; i++, cycle++) {
    for (const o of plan.inCycle(cycle)) {
      if (out.length < count && compareDays(o.date, from) >= 0) out.push(o);
    }
  }
  return out;
}

export function occurrencesBetween(rule: RecurrenceRule, from: GregorianDay, to: GregorianDay, ctx: CalendarContext): Occurrence[] {
  assertDay(from, 'from day');
  assertDay(to, 'to day');
  const plan = planFor(rule, ctx);
  const inRange = (o: Occurrence) => compareDays(o.date, from) >= 0 && compareDays(o.date, to) <= 0;
  if (Array.isArray(plan)) return plan.filter(inRange);
  if (compareDays(from, to) > 0) return [];
  const first = plan.firstCycle(from);
  const last = plan.lastCycle(to);
  if (last - first > MAX_CYCLES) throw new RangeError(`@ft/dates: range too long (more than ${MAX_CYCLES} cycles)`);
  const out: Occurrence[] = [];
  for (let c = first; c <= last; c++) for (const o of plan.inCycle(c)) if (inRange(o)) out.push(o);
  return out;
}
