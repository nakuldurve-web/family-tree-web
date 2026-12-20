/**
 * The shared packages the Worker bundles must work inside workerd, not only in
 * Node: the India pack (validated at import time, so in the Worker's global
 * scope), astronomy-engine (Hindu calendar and sunrise) and Intl time zones.
 * Calendar vectors are public festival dates, as in @ft/dates' own tests.
 */
import { describe, expect, it } from 'vitest';
import { emptyTree, type UserId } from '@ft/core';
import { hinduDateOf, parseIsoDay, sunTimes, toGregorian, type GregorianDay } from '@ft/dates';
import { INDIA_PACK_ID, INDIA_VARIANTS, indiaPack } from '@ft/pack-india';
import { checkPack, resolvePackVariant, upcomingReminders } from '@ft/packs';

const PUNE = { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata', label: 'Pune' };
const MIN = 60_000;

const day = (iso: string): GregorianDay => {
  const d = parseIsoDay(iso);
  if (!d) throw new Error(`bad test date ${iso}`);
  return d;
};

describe('the Workers runtime', () => {
  it('loads and validates the India pack', () => {
    expect(indiaPack.id).toBe(INDIA_PACK_ID);
    expect(checkPack(indiaPack)).toEqual([]);
    for (const v of INDIA_VARIANTS) expect(resolvePackVariant(indiaPack, v)).toBeTruthy();
  });

  it('runs astronomy-engine: Gudi Padwa 2025 is Chaitra shukla 1, VS 2082, in Pune', () => {
    const ctx = { location: PUNE };
    expect(hinduDateOf(day('2025-03-30'), 'hindu-amanta', ctx)).toEqual({
      calendar: 'hindu-amanta', year: 2082, masa: 'chaitra', paksha: 'shukla', tithi: 1, adhik: false,
    });
    expect(toGregorian({ calendar: 'hindu-amanta', year: 2082, masa: 'chaitra', paksha: 'shukla', tithi: 1 }, ctx)).toEqual(day('2025-03-30'));
  });

  it('computes sunrise with time zones (Pune, 1 January 2024, about 07:07 IST)', () => {
    const ist = (sunTimes({ year: 2024, month: 1, day: 1 }, PUNE).sunrise.getTime() + 5.5 * 3_600_000) % 86_400_000;
    expect(Math.abs(ist - (7 * 60 + 7) * MIN)).toBeLessThan(3 * MIN);
    expect(new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date('2024-01-01T00:00:00Z'))).toBe('05');
  });

  it('computes the pack’s lunar reminders (Pitru Paksha 2026)', () => {
    const state = emptyTree({ name: 'Runtime check' }, 'u-runtime' as UserId, Date.UTC(2026, 0, 1));
    const items = upcomingReminders(state, {
      from: day('2026-09-01'), days: 60, ctx: { location: PUNE }, packs: [indiaPack],
      enabled: ['pitru-paksha', 'sarva-pitri-amavasya'],
    });
    expect(items.map((i) => i.reminderId)).toEqual(['pitru-paksha', 'sarva-pitri-amavasya']);
    const amavasya = items[1]!.occurrence.date;
    expect(hinduDateOf(amavasya, 'hindu-amanta', { location: PUNE })).toMatchObject({ masa: 'bhadrapada', paksha: 'krishna', tithi: 15 });
    expect(items[1]!.inDays - items[0]!.inDays).toBeGreaterThanOrEqual(13);
    expect(items[1]!.inDays - items[0]!.inDays).toBeLessThanOrEqual(16);
  });
});
