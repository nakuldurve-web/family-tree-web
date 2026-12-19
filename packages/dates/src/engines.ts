/**
 * Calendar engine registry and the generic convert functions.
 *
 * Gregorian and Hindu (amanta, purnimanta) engines are built in. Hijri, Hebrew,
 * East Asian lunar, Bikram Sambat and Bangla have no engine yet: `getEngine`
 * returns null for them and the convert functions throw `CalendarNotAvailableError`.
 */
import { isValidGregorian } from './gregorian';
import { hinduDateOf, hinduToGregorian, isHinduCalendar } from './hindu';
import type { CalendarContext, CalendarEngine, CalendarId, DateParts, GregorianDay, HinduParts } from './types';

export class CalendarNotAvailableError extends Error {
  readonly calendar: string;
  constructor(calendar: string, detail?: string) {
    super(`@ft/dates: calendar not available: ${calendar}${detail ? ` (${detail})` : ''}`);
    this.name = 'CalendarNotAvailableError';
    this.calendar = calendar;
  }
}

export const gregorianEngine: CalendarEngine = {
  ids: ['gregorian'],
  toGregorian(parts: DateParts): GregorianDay | null {
    if (parts.calendar !== 'gregorian') return null;
    const { year, month, day } = parts;
    if (year === undefined || month === undefined || day === undefined) return null;
    const d = { year, month, day };
    return isValidGregorian(d) ? d : null;
  },
  fromGregorian(day: GregorianDay, calendar: CalendarId): DateParts {
    if (calendar !== 'gregorian') throw new RangeError(`@ft/dates: the Gregorian engine cannot express ${calendar}`);
    if (!isValidGregorian(day)) throw new RangeError(`@ft/dates: invalid Gregorian day ${JSON.stringify(day)}`);
    return { calendar: 'gregorian', year: day.year, month: day.month, day: day.day };
  },
};

export const hinduEngine: CalendarEngine = {
  ids: ['hindu-amanta', 'hindu-purnimanta'],
  toGregorian(parts: DateParts, ctx: CalendarContext): GregorianDay | null {
    if (!isHinduCalendar(parts.calendar)) return null;
    return hinduToGregorian(parts as HinduParts, ctx);
  },
  fromGregorian(day: GregorianDay, calendar: CalendarId, ctx: CalendarContext): DateParts {
    if (!isHinduCalendar(calendar)) throw new RangeError(`@ft/dates: the Hindu engine cannot express ${calendar}`);
    return hinduDateOf(day, calendar, ctx);
  },
};

const BUILT_IN: readonly CalendarEngine[] = [gregorianEngine, hinduEngine];
const registry = new Map<CalendarId, CalendarEngine>();
for (const e of BUILT_IN) for (const id of e.ids) registry.set(id, e);

/** Register (or replace) the engine for each of its ids. */
export function registerEngine(engine: CalendarEngine): void {
  if (!engine || !Array.isArray(engine.ids) || engine.ids.length === 0) {
    throw new TypeError('@ft/dates: an engine must declare at least one calendar id');
  }
  if (typeof engine.toGregorian !== 'function' || typeof engine.fromGregorian !== 'function') {
    throw new TypeError('@ft/dates: an engine must implement toGregorian and fromGregorian');
  }
  for (const id of engine.ids) registry.set(id, engine);
}

export function getEngine(id: CalendarId): CalendarEngine | null {
  return registry.get(id) ?? null;
}

/** Restore the built-in registry (drops engines added with `registerEngine`). Mainly for tests. */
export function resetEngines(): void {
  registry.clear();
  for (const e of BUILT_IN) for (const id of e.ids) registry.set(id, e);
}

function engineFor(id: CalendarId): CalendarEngine {
  const engine = getEngine(id);
  if (!engine) throw new CalendarNotAvailableError(id);
  return engine;
}

export function toGregorian(parts: DateParts, ctx: CalendarContext): GregorianDay | null {
  if (!parts || typeof parts !== 'object') return null;
  return engineFor(parts.calendar).toGregorian(parts, ctx);
}

export function fromGregorian(day: GregorianDay, calendar: CalendarId, ctx: CalendarContext): DateParts {
  return engineFor(calendar).fromGregorian(day, calendar, ctx);
}
