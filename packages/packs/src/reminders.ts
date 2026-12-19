/**
 * Upcoming reminders: birthdays, death anniversaries (shraddha by tithi),
 * wedding anniversaries and fixed observances such as Pitru Paksha.
 *
 * Pure: time comes in as `opts.from`; nothing reads the clock.
 *
 * Rules:
 * - Event reminders repeat each active event of their type whose person (or
 *   both union partners, for couple events) is active.
 * - Birthdays of deceased people are skipped unless the event sets
 *   `observeBy` explicitly (a family observing a jayanti by tithi).
 * - Death reminders apply only to people who are not marked living.
 * - The event's `observeBy` overrides the reminder's. Gregorian observance
 *   repeats the event's month/day; Hindu observance repeats a tithi taken from
 *   the event's `observedParts`, its Hindu date, or, failing those, derived
 *   from its exact Gregorian date at the reference location. Other calendars
 *   have no engine yet and are skipped.
 * - With a viewer, only events that viewer may see are included (core's
 *   privacy rules: the 'dates' group of the person, or of both partners).
 */
import { projectState, type EventType, type Id, type LifeEvent, type Person, type TreeState, type UserId } from '@ft/core';
import {
  CalendarNotAvailableError, MASAS, compareDays, daysBetween, daysInMonth, hinduDateOf, isValidGregorian, addDays,
  occurrencesBetween, toGregorian,
  type CalendarContext, type DateParts, type FamilyDate, type GeoLocation, type GregorianDay, type HinduCalendarId,
  type HinduParts, type Masa, type Occurrence, type RecurrenceRule, type TithiObservance,
} from '@ft/dates';
import type { CulturePack, ReminderDef } from './types';
import { isHinduCalendarId } from './enums';

export interface ReminderItem {
  reminderId: string;
  /** The pack that defines the reminder. */
  packId?: string;
  personId?: Id;
  /** For couple events (e.g. a wedding anniversary): the union. */
  unionId?: Id;
  eventId?: Id;
  eventType?: EventType;
  occurrence: Occurrence;
  /** Days from `from` to the occurrence. */
  inDays: number;
}

export interface UpcomingOptions {
  from: GregorianDay;
  days: number;
  ctx: CalendarContext;
  packs: CulturePack[];
  /**
   * Reminder ids switched on (defaults to each pack's defaultOn reminders).
   * An entry matches a reminder by its id or by "<pack>.<id>".
   */
  enabled?: string[];
  /** Only events the viewer may see (respect privacy) when set. */
  viewer?: UserId;
  /**
   * Hindu calendar used to derive a tithi from a Gregorian date (amanta and
   * purnimanta name krishna-paksha months differently). Defaults to the first
   * Hindu calendar the reminder's pack lists.
   */
  hinduCalendar?: HinduCalendarId;
}

type EventSource = Extract<ReminderDef['source'], { kind: 'event' }>;

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const dayKey = (d: GregorianDay): string => `${d.year}-${d.month}-${d.day}`;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

function assertLocation(loc: GeoLocation | undefined): void {
  if (!loc || typeof loc !== 'object') throw new RangeError('@ft/packs: opts.ctx.location is required');
  if (!Number.isFinite(loc.lat) || loc.lat < -90 || loc.lat > 90) throw new RangeError(`@ft/packs: invalid latitude ${loc.lat}`);
  if (!Number.isFinite(loc.lng) || loc.lng < -180 || loc.lng > 180) throw new RangeError(`@ft/packs: invalid longitude ${loc.lng}`);
  if (loc.elevation !== undefined && !Number.isFinite(loc.elevation)) throw new RangeError(`@ft/packs: invalid elevation ${loc.elevation}`);
  // Intl accepts timeZone: undefined (it means the host's zone), so the type is checked first. Without this, the
  // per-record RangeError from @ft/dates would be swallowed and every tithi reminder silently dropped.
  if (typeof loc.tz !== 'string' || loc.tz === '') throw new RangeError(`@ft/packs: invalid time zone ${String(loc.tz)}`);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: loc.tz });
  } catch {
    throw new RangeError(`@ft/packs: invalid time zone ${String(loc.tz)}`);
  }
}

/** Errors that mean "this record cannot produce a reminder", not a bug: bad or out-of-range data, missing engine. */
const isDataError = (e: unknown): boolean => e instanceof RangeError || e instanceof CalendarNotAvailableError;

function activePerson(state: TreeState, id: Id | undefined): Person | undefined {
  if (id === undefined || !hasOwn(state.persons, id)) return undefined;
  const p = state.persons[id];
  return p && p.deletedAt === undefined ? p : undefined;
}

/** People with an active death event (used when `living` is 'unknown'). */
function peopleWithDeathEvent(state: TreeState): Set<Id> {
  const out = new Set<Id>();
  for (const e of Object.values(state.events)) {
    if (e.deletedAt === undefined && e.type === 'death' && e.personId !== undefined) out.add(e.personId);
  }
  return out;
}

/** A date that names a specific day (not a bound or a range). Qualifiers like 'about' still name the day. */
function namesADay(date: FamilyDate): boolean {
  return date.rangeEnd === undefined && date.qualifier !== 'before' && date.qualifier !== 'after';
}

function validMonthDay(month: unknown, day: unknown, year?: unknown): { month: number; day: number } | null {
  if (!isInt(month) || !isInt(day) || month < 1 || month > 12) return null;
  if (isInt(year)) return isValidGregorian({ year, month, day }) ? { month, day } : null;
  // Without a year, 29 February is a real (leap-year) birthday; 2000 was a leap year.
  return day >= 1 && day <= daysInMonth(2000, month) ? { month, day } : null;
}

/** Gregorian month/day an event repeats on, or null when unknown. */
function gregorianMonthDay(event: LifeEvent, ctx: CalendarContext): { month: number; day: number } | null {
  const op = event.observedParts;
  if (op?.calendar === 'gregorian') {
    const md = validMonthDay(op.month, op.day, op.year);
    if (md) return md;
  }
  const date = event.date;
  if (!date || !namesADay(date)) return null;
  const parts = date.parts;
  if (parts.calendar === 'gregorian') return validMonthDay(parts.month, parts.day, parts.year);
  // A date entered in another calendar repeats on the Gregorian day it fell on.
  const day = toGregorian(parts, ctx);
  return day ? { month: day.month, day: day.day } : null;
}

type TithiParts = HinduParts & { masa: Masa; paksha: 'shukla' | 'krishna'; tithi: number };

function asTithiParts(parts: DateParts | undefined): TithiParts | null {
  if (!parts || !isHinduCalendarId(parts.calendar)) return null;
  const h = parts as HinduParts;
  if (!MASAS.includes(h.masa as Masa)) return null;
  if (h.paksha !== 'shukla' && h.paksha !== 'krishna') return null;
  if (!isInt(h.tithi) || h.tithi < 1 || h.tithi > 15) return null;
  return h as TithiParts;
}

/** The Gregorian day of an event when it is known exactly (day precision, no qualifier other than 'exact'). */
function exactGregorianDay(date: FamilyDate | undefined): GregorianDay | null {
  if (!date || date.rangeEnd !== undefined || (date.qualifier !== undefined && date.qualifier !== 'exact')) return null;
  const p = date.parts;
  if (p.calendar !== 'gregorian' || !isInt(p.year) || !isInt(p.month) || !isInt(p.day)) return null;
  const d = { year: p.year, month: p.month, day: p.day };
  return isValidGregorian(d) ? d : null;
}

function firstHinduCalendar(pack: CulturePack): HinduCalendarId | undefined {
  return pack.calendars.find(isHinduCalendarId);
}

/** Per-call memo of tithi derivations; deriving is the costly astronomical step. */
type DeriveTithi = (day: GregorianDay, calendar: HinduCalendarId, observance: TithiObservance) => TithiParts;

function tithiRule(event: LifeEvent, reminder: ReminderDef, pack: CulturePack, opts: UpcomingOptions, derive: DeriveTithi): RecurrenceRule | null {
  const observance = reminder.tithiObservance ?? 'sunrise';
  let parts: TithiParts | null = asTithiParts(event.observedParts);
  if (!parts && event.date && namesADay(event.date)) parts = asTithiParts(event.date.parts);
  if (!parts) {
    const day = exactGregorianDay(event.date);
    const calendar = opts.hinduCalendar ?? firstHinduCalendar(pack);
    if (!day || !calendar) return null;
    parts = derive(day, calendar, observance);
  }
  return {
    kind: 'yearly-tithi',
    calendar: parts.calendar,
    masa: parts.masa,
    paksha: parts.paksha,
    tithi: parts.tithi,
    observance,
    // Born or died in an adhik month: observe in the adhik month in years that have one, else the nija month.
    adhikPolicy: parts.adhik ? 'adhik' : 'nija',
  };
}

function ruleFor(
  event: LifeEvent, reminder: ReminderDef, source: EventSource, pack: CulturePack, opts: UpcomingOptions, derive: DeriveTithi,
): RecurrenceRule | null {
  const observeBy = event.observeBy ?? source.observeBy;
  switch (observeBy) {
    case 'gregorian': {
      const md = gregorianMonthDay(event, opts.ctx);
      return md ? { kind: 'yearly-gregorian', month: md.month, day: md.day } : null;
    }
    case 'hindu':
      return tithiRule(event, reminder, pack, opts, derive);
    default:
      return null;
  }
}

/** Every rule is built with a fixed key order, so its JSON is a stable cache key. */
const ruleKey = (rule: RecurrenceRule): string => JSON.stringify(rule);

/** Items get their own copy: a cached occurrence list is shared by every event on the same rule. */
const copyOccurrence = (o: Occurrence): Occurrence => ({ ...o, date: { ...o.date }, source: { ...o.source } });

function reminderEnabled(pack: CulturePack, reminder: ReminderDef, enabled: ReadonlySet<string> | undefined): boolean {
  if (!enabled) return reminder.defaultOn;
  return enabled.has(reminder.id) || enabled.has(`${pack.id}.${reminder.id}`);
}

function compareItems(a: ReminderItem, b: ReminderItem): number {
  const str = (x: string | undefined, y: string | undefined): number => {
    const p = x ?? '';
    const q = y ?? '';
    return p < q ? -1 : p > q ? 1 : 0;
  };
  return (
    compareDays(a.occurrence.date, b.occurrence.date) ||
    str(a.personId, b.personId) ||
    str(a.unionId, b.unionId) ||
    str(a.reminderId, b.reminderId) ||
    str(a.eventId, b.eventId)
  );
}

/** Upcoming reminders across the tree in [from, from+days], sorted by date, then person id. */
export function upcomingReminders(state: TreeState, opts: UpcomingOptions): ReminderItem[] {
  const { from, days } = opts;
  if (!from || !isValidGregorian(from)) throw new RangeError(`@ft/packs: invalid from day ${JSON.stringify(from)}`);
  if (!isInt(days) || days < 0) throw new RangeError(`@ft/packs: days must be a non-negative integer, got ${String(days)}`);
  assertLocation(opts.ctx?.location);
  if (opts.hinduCalendar !== undefined && !isHinduCalendarId(opts.hinduCalendar)) {
    throw new RangeError(`@ft/packs: hinduCalendar must be hindu-amanta or hindu-purnimanta, got ${String(opts.hinduCalendar)}`);
  }
  const to = addDays(from, days);
  const enabled = opts.enabled ? new Set(opts.enabled) : undefined;
  const viewer = opts.viewer;

  let deathEventPeople: Set<Id> | undefined;
  const isDeceased = (p: Person): boolean => {
    if (p.living === 'deceased') return true;
    if (p.living === 'living') return false;
    deathEventPeople ??= peopleWithDeathEvent(state);
    return deathEventPeople.has(p.id);
  };
  // Core's per-viewer projection keeps exactly the events whose dates the viewer may see (canSee 'dates' on the
  // person; for couple events, the union and both partners' dates). One projection is far cheaper than a canSee
  // call per person, which re-derives minor status from all events each time.
  let visibleEvents: TreeState['events'] | undefined;
  const eventVisible = (id: Id): boolean => {
    if (viewer === undefined) return true;
    visibleEvents ??= projectState(state, viewer, from).events;
    return hasOwn(visibleEvents, id);
  };

  // Many events share a rule (hundreds of distinct tithis across thousands of deaths, one per birthday date), and
  // each tithi expansion is astronomical work, so occurrences are computed once per rule within this call.
  const occurrenceCache = new Map<string, Occurrence[]>();
  const between = (rule: RecurrenceRule): Occurrence[] => {
    const key = ruleKey(rule);
    let found = occurrenceCache.get(key);
    if (!found) {
      found = occurrencesBetween(rule, from, to, opts.ctx);
      occurrenceCache.set(key, found);
    }
    return found;
  };
  const derivedCache = new Map<string, TithiParts>();
  const derive: DeriveTithi = (d, calendar, observance) => {
    const key = `${dayKey(d)}|${calendar}|${observance}`;
    let parts = derivedCache.get(key);
    if (!parts) {
      parts = hinduDateOf(d, calendar, { location: opts.ctx.location, observance });
      derivedCache.set(key, parts);
    }
    return parts;
  };

  const out: ReminderItem[] = [];
  const seen = new Set<string>();
  const push = (item: ReminderItem): void => {
    // The same reminder id from two packs would otherwise remind twice about one event on one day.
    const key = `${item.reminderId}\u0000${item.eventId ?? ''}\u0000${dayKey(item.occurrence.date)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  for (const pack of opts.packs) {
    for (const reminder of pack.reminders) {
      if (!reminderEnabled(pack, reminder, enabled)) continue;
      const source = reminder.source;

      if (source.kind === 'fixed') {
        let occurrences: Occurrence[];
        try {
          occurrences = between({ kind: 'fixed-observance', id: source.observance });
        } catch (e) {
          if (e instanceof CalendarNotAvailableError) continue;
          throw e;
        }
        for (const occurrence of occurrences) {
          push({ reminderId: reminder.id, packId: pack.id, occurrence: copyOccurrence(occurrence), inDays: daysBetween(from, occurrence.date) });
        }
        continue;
      }

      for (const event of Object.values(state.events)) {
        if (event.deletedAt !== undefined || event.type !== source.eventType) continue;
        const base: Omit<ReminderItem, 'occurrence' | 'inDays'> = { reminderId: reminder.id, packId: pack.id, eventId: event.id, eventType: event.type };

        if (event.personId !== undefined && event.unionId === undefined) {
          const person = activePerson(state, event.personId);
          if (!person) continue;
          if (source.eventType === 'birth' && event.observeBy === undefined && isDeceased(person)) continue;
          if (source.eventType === 'death' && !isDeceased(person)) continue;
          base.personId = person.id;
        } else if (event.unionId !== undefined && event.personId === undefined) {
          const union = hasOwn(state.unions, event.unionId) ? state.unions[event.unionId] : undefined;
          if (!union || union.deletedAt !== undefined) continue;
          const [a, b] = union.partners;
          if (!activePerson(state, a) || !activePerson(state, b)) continue;
          base.unionId = union.id;
        } else continue;
        if (!eventVisible(event.id)) continue;

        let occurrences: Occurrence[];
        try {
          const rule = ruleFor(event, reminder, source, pack, opts, derive);
          if (!rule) continue;
          occurrences = between(rule);
        } catch (e) {
          if (isDataError(e)) continue;
          throw e;
        }
        for (const occurrence of occurrences) push({ ...base, occurrence: copyOccurrence(occurrence), inDays: daysBetween(from, occurrence.date) });
      }
    }
  }
  return out.sort(compareItems);
}
