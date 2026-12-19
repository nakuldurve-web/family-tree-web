/** The pack's fields and reminders driving the shared engines on the fixture family. */
import { describe, expect, it } from 'vitest';
import { resolveAttribute } from '@ft/core';
import { fieldForKey, upcomingReminders } from '@ft/packs';
import { indiaPack } from '../src/index';
import { joshiFamily } from './fixture';

const state = joshiFamily();
const PUNE = { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata' };

function inherited(personId: string, key: string): string | null {
  const def = fieldForKey([indiaPack], key);
  if (!def) throw new Error(`no field for ${key}`);
  const r = resolveAttribute(state, personId, key, def.field);
  return r === null ? null : String(r.value);
}

describe('inherited fields (core.resolveAttribute with the pack rules)', () => {
  it('gotra passes down the father\'s line, and a married woman keeps her birth gotra', () => {
    expect(inherited('vinayak', 'india.gotra')).toBe('भारद्वाज');
    expect(inherited('sanjay', 'india.gotra')).toBe('भारद्वाज');
    expect(inherited('aarav', 'india.gotra')).toBe('भारद्वाज');
    expect(inherited('anita', 'india.gotra')).toBe('भारद्वाज');
    expect(inherited('madhuri', 'india.gotra')).toBe('कश्यप');
    // Not through the mother: Asha's father has no gotra recorded.
    expect(inherited('asha', 'india.gotra')).toBeNull();
  });

  it('kuldevi follows the husband\'s family after marriage', () => {
    expect(inherited('sanjay', 'india.kuldevi')).toBe('तुळजाभवानी');
    expect(inherited('madhuri', 'india.kuldevi')).toBe('तुळजाभवानी');
    expect(inherited('swati', 'india.kuldevi')).toBeNull();
    expect(inherited('kunal', 'india.kuldevi')).toBe('एकवीरा');
  });

  it('native place passes down the father\'s line and is kept on marriage', () => {
    expect(inherited('diya', 'india.native-place')).toBe('कोल्हापूर');
    expect(inherited('madhuri', 'india.native-place')).toBe('रत्नागिरी');
  });
});

describe('reminders (packs.upcomingReminders with the pack definitions)', () => {
  const ids = (items: ReturnType<typeof upcomingReminders>) => items.map((r) => `${r.reminderId}:${r.personId ?? r.unionId ?? ''}`);

  it('default-on reminders in the next two weeks', () => {
    const items = upcomingReminders(state, { from: { year: 2026, month: 12, day: 19 }, days: 14, ctx: { location: PUNE }, packs: [indiaPack] });
    const found = ids(items);
    expect(found).toContain('wedding-anniversary:u-sanjay-madhuri');
    expect(found).toContain('birthday-gregorian:diya');
    // Birthdays by tithi are off by default.
    expect(found.some((f) => f.startsWith('birthday-tithi'))).toBe(false);
    for (const item of items) expect(item.packId).toBe('india');
  });

  it('a member can switch on birthdays by tithi', () => {
    const items = upcomingReminders(state, {
      from: { year: 2027, month: 1, day: 1 },
      days: 366,
      ctx: { location: PUNE },
      packs: [indiaPack],
      enabled: ['india.birthday-tithi'],
    });
    expect(items.length).toBeGreaterThan(0);
    expect(new Set(items.map((r) => r.reminderId))).toEqual(new Set(['birthday-tithi']));
  });

  it('a member can switch on the Gregorian death anniversary', () => {
    const items = upcomingReminders(state, {
      from: { year: 2027, month: 1, day: 1 },
      days: 365,
      ctx: { location: PUNE },
      packs: [indiaPack],
      enabled: ['india.death-anniversary-gregorian'],
    });
    expect(items.map((r) => [r.reminderId, r.personId, r.occurrence.date])).toEqual([
      ['death-anniversary-gregorian', 'govind', { year: 2027, month: 9, day: 14 }],
    ]);
  });

  it('shraddha by tithi, Pitru Paksha and Sarva Pitri Amavasya come round once a year', () => {
    const items = upcomingReminders(state, { from: { year: 2027, month: 1, day: 1 }, days: 365, ctx: { location: PUNE }, packs: [indiaPack] });
    const byId = (id: string) => items.filter((r) => r.reminderId === id);
    // Govind died on an exact date, so his shraddha tithi can be derived from it.
    expect(byId('shraddha').map((r) => r.personId)).toEqual(['govind']);
    expect(byId('pitru-paksha')).toHaveLength(1);
    expect(byId('sarva-pitri-amavasya')).toHaveLength(1);
    const pp = byId('pitru-paksha')[0]?.occurrence.date;
    const spa = byId('sarva-pitri-amavasya')[0]?.occurrence.date;
    // Pitru Paksha falls in September or October and ends with Sarva Pitri Amavasya about two weeks later.
    expect([9, 10]).toContain(pp?.month);
    expect([9, 10]).toContain(spa?.month);
    const gap = Date.UTC(spa?.year ?? 0, (spa?.month ?? 1) - 1, spa?.day ?? 1) - Date.UTC(pp?.year ?? 0, (pp?.month ?? 1) - 1, pp?.day ?? 1);
    expect(gap / 86_400_000).toBeGreaterThanOrEqual(13);
    expect(gap / 86_400_000).toBeLessThanOrEqual(15);
    // Off by default: Gregorian death anniversaries and birthdays by tithi (Govind's death date is exact, so it would show).
    expect(byId('death-anniversary-gregorian')).toEqual([]);
    expect(byId('birthday-tithi')).toEqual([]);
  });

  it.each([
    // Published panchang dates: Pitru Paksha's pratipada shraddha and Sarva Pitri Amavasya.
    [2023, { year: 2023, month: 9, day: 30 }, { year: 2023, month: 10, day: 14 }],
    [2024, { year: 2024, month: 9, day: 18 }, { year: 2024, month: 10, day: 2 }],
    [2025, { year: 2025, month: 9, day: 8 }, { year: 2025, month: 9, day: 21 }],
  ])('Pitru Paksha %i at Pune matches the panchang', (year, start, amavasya) => {
    const items = upcomingReminders(state, { from: { year, month: 1, day: 1 }, days: 365, ctx: { location: PUNE }, packs: [indiaPack] });
    expect(items.filter((r) => r.reminderId === 'pitru-paksha').map((r) => r.occurrence.date)).toEqual([start]);
    expect(items.filter((r) => r.reminderId === 'sarva-pitri-amavasya').map((r) => r.occurrence.date)).toEqual([amavasya]);
  });
});
