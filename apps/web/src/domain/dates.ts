/**
 * Simple Gregorian dates for the forms: a year alone, a year and month, or a full date,
 * optionally "about". Stored as @ft/dates FamilyDate (calendar 'gregorian'; the parts
 * present give the precision) with `approx` filled for sorting.
 */
import { isValidGregorian, type FamilyDate } from '@ft/dates';
import type { Id, LifeEvent, TreeState } from '@ft/core';
import { num, t, type MessageKey } from '../i18n';

export interface DateInput {
  year?: number;
  month?: number;
  day?: number;
  about?: boolean;
}

const MIN_YEAR = 1;
const MAX_YEAR = 2200;

/** A FamilyDate from form input, or null when there is nothing (or nothing valid) to store. */
export function toFamilyDate(input: DateInput | undefined): FamilyDate | null {
  if (!input || input.year === undefined || !Number.isInteger(input.year)) return null;
  const { year } = input;
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  const month = input.month !== undefined && Number.isInteger(input.month) && input.month >= 1 && input.month <= 12 ? input.month : undefined;
  const day = month !== undefined && input.day !== undefined && Number.isInteger(input.day) && isValidGregorian({ year, month, day: input.day }) ? input.day : undefined;
  const parts = { calendar: 'gregorian' as const, year, ...(month !== undefined ? { month } : {}), ...(day !== undefined ? { day } : {}) };
  return {
    parts,
    ...(input.about ? { qualifier: 'about' as const } : {}),
    approx: { year, ...(month !== undefined ? { month } : {}), ...(day !== undefined ? { day } : {}) },
  };
}

/** Form input for a stored date (non-Gregorian dates show their approximate year). */
export function fromFamilyDate(d: FamilyDate | undefined): DateInput {
  if (!d) return {};
  const about = d.qualifier === 'about' || d.qualifier === 'estimated';
  if (d.parts.calendar === 'gregorian') {
    const p = d.parts;
    return { ...(p.year !== undefined ? { year: p.year } : {}), ...(p.month !== undefined ? { month: p.month } : {}), ...(p.day !== undefined ? { day: p.day } : {}), ...(about ? { about } : {}) };
  }
  return d.approx ? { year: d.approx.year, about: true } : {};
}

/** The (approximate) Gregorian year of a date. */
export function yearOf(d: FamilyDate | undefined): number | undefined {
  if (!d) return undefined;
  if (d.parts.calendar === 'gregorian' && d.parts.year !== undefined) return d.parts.year;
  return d.approx?.year;
}

/** "1950", "March 1950", "12 March 1950", "about 1950". */
export function formatDate(d: FamilyDate | undefined): string {
  if (!d) return '';
  const i = fromFamilyDate(d);
  if (i.year === undefined) return d.original ?? '';
  let s = num(i.year);
  if (i.month !== undefined) s = `${t(`date.month.${i.month}` as MessageKey)} ${s}`;
  if (i.day !== undefined) s = `${num(i.day)} ${s}`;
  return i.about ? t('date.about', { date: s }) : s;
}

/**
 * Active events by person, built once per events collection (core's applyOp replaces a
 * collection it changes, so a cached index is never stale), so looking up many people's
 * dates stays fast in big trees.
 */
const eventIndex = new WeakMap<TreeState['events'], Map<Id, LifeEvent[]>>();
function eventsByPerson(state: TreeState): Map<Id, LifeEvent[]> {
  let idx = eventIndex.get(state.events);
  if (!idx) {
    idx = new Map();
    for (const e of Object.values(state.events)) {
      if (e.deletedAt !== undefined || e.personId === undefined) continue;
      const list = idx.get(e.personId);
      if (list) list.push(e);
      else idx.set(e.personId, [e]);
    }
    eventIndex.set(state.events, idx);
  }
  return idx;
}

/** The first active event of a type for a person (lowest id wins, so every client agrees). */
export function eventOf(state: TreeState, personId: Id, type: LifeEvent['type']): LifeEvent | undefined {
  let best: LifeEvent | undefined;
  for (const e of eventsByPerson(state).get(personId) ?? []) {
    if (e.type !== type) continue;
    if (!best || e.id < best.id) best = e;
  }
  return best;
}

/** "1950–2010", "b. 1950", "d. 2010" or "" from the birth and death events. */
export function lifeYears(state: TreeState, personId: Id): string {
  const b = yearOf(eventOf(state, personId, 'birth')?.date);
  const deathEvent = eventOf(state, personId, 'death');
  const d = yearOf(deathEvent?.date);
  const deceased = state.persons[personId]?.living === 'deceased';
  if (b !== undefined && d !== undefined) return `${num(b)}–${num(d)}`;
  if (b !== undefined) return deceased ? `${num(b)}–?` : t('date.born', { year: b });
  if (d !== undefined) return t('date.died', { year: d });
  return '';
}

/** Parses an <input type="date"> value ("YYYY-MM-DD"). */
export function parseIsoInput(v: string): DateInput {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return {};
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

export function isoInputOf(i: DateInput): string {
  if (i.year === undefined || i.month === undefined || i.day === undefined) return '';
  return `${String(i.year).padStart(4, '0')}-${String(i.month).padStart(2, '0')}-${String(i.day).padStart(2, '0')}`;
}
