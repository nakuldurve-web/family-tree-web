import { afterEach, describe, expect, it } from 'vitest';
import {
  CalendarNotAvailableError, fromGregorian, getEngine, gregorianEngine, hinduEngine, registerEngine, resetEngines, toGregorian,
} from '../src/index';
import type { CalendarEngine, CalendarId } from '../src/index';

const ctx = { location: { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata' } };

afterEach(() => resetEngines());

describe('registry', () => {
  it('has Gregorian and Hindu engines built in', () => {
    expect(getEngine('gregorian')).toBe(gregorianEngine);
    expect(getEngine('hindu-amanta')).toBe(hinduEngine);
    expect(getEngine('hindu-purnimanta')).toBe(hinduEngine);
  });

  it('returns null for calendars without an engine', () => {
    const missing: CalendarId[] = ['hijri', 'hebrew', 'chinese-lunar', 'korean-lunar', 'vietnamese-lunar', 'bikram-sambat', 'bangla'];
    for (const id of missing) expect(getEngine(id)).toBeNull();
  });

  it('accepts new engines and can be reset', () => {
    const fake: CalendarEngine = {
      ids: ['hijri'],
      toGregorian: () => ({ year: 2024, month: 3, day: 11 }),
      fromGregorian: () => ({ calendar: 'hijri', year: 1445, month: 9, day: 1 }),
    };
    registerEngine(fake);
    expect(getEngine('hijri')).toBe(fake);
    expect(toGregorian({ calendar: 'hijri', year: 1445, month: 9, day: 1 }, ctx)).toEqual({ year: 2024, month: 3, day: 11 });
    resetEngines();
    expect(getEngine('hijri')).toBeNull();
  });

  it('rejects malformed engines', () => {
    expect(() => registerEngine({ ids: [], toGregorian: () => null, fromGregorian: () => ({ calendar: 'gregorian' }) })).toThrow(TypeError);
    expect(() => registerEngine({ ids: ['hijri'] } as unknown as CalendarEngine)).toThrow(TypeError);
  });
});

describe('convert functions', () => {
  it('converts Gregorian parts', () => {
    expect(toGregorian({ calendar: 'gregorian', year: 2024, month: 2, day: 29 }, ctx)).toEqual({ year: 2024, month: 2, day: 29 });
    expect(toGregorian({ calendar: 'gregorian', year: 2023, month: 2, day: 29 }, ctx)).toBeNull();
    expect(toGregorian({ calendar: 'gregorian', year: 2024, month: 2 }, ctx)).toBeNull();
    expect(fromGregorian({ year: 2024, month: 2, day: 29 }, 'gregorian', ctx)).toEqual({ calendar: 'gregorian', year: 2024, month: 2, day: 29 });
    expect(() => fromGregorian({ year: 2023, month: 2, day: 29 }, 'gregorian', ctx)).toThrow(RangeError);
  });

  it('engines refuse calendars they do not own', () => {
    expect(gregorianEngine.toGregorian({ calendar: 'hindu-amanta', year: 2081 }, ctx)).toBeNull();
    expect(hinduEngine.toGregorian({ calendar: 'gregorian', year: 2024, month: 1, day: 1 }, ctx)).toBeNull();
    expect(() => gregorianEngine.fromGregorian({ year: 2024, month: 1, day: 1 }, 'hijri', ctx)).toThrow(RangeError);
    expect(() => hinduEngine.fromGregorian({ year: 2024, month: 1, day: 1 }, 'gregorian', ctx)).toThrow(RangeError);
  });

  it('throws "calendar not available" for calendars without an engine', () => {
    expect(() => toGregorian({ calendar: 'hebrew', year: 5784, month: 1, day: 1 }, ctx)).toThrow(CalendarNotAvailableError);
    expect(() => fromGregorian({ year: 2024, month: 1, day: 1 }, 'bangla', ctx)).toThrow(/calendar not available: bangla/);
    // Without the explicit capture this used to pass silently if nothing was thrown.
    let caught: unknown;
    try {
      fromGregorian({ year: 2024, month: 1, day: 1 }, 'korean-lunar', ctx);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(CalendarNotAvailableError);
    expect((caught as CalendarNotAvailableError).calendar).toBe('korean-lunar');
  });
});
