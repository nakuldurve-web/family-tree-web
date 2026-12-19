import { describe, expect, it } from 'vitest';
import { parseFamilyDate } from '@ft/dates';
import { DatePartsSchema, FamilyDateSchema, GeoLocationSchema, MAX_STRING } from '../src/index';
import { fullDate, location, wire } from './fixtures';

const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(true);
const bad = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(false);

describe('DatePartsSchema', () => {
  it('accepts each calendar family with its own parts', () => {
    ok(DatePartsSchema, { calendar: 'gregorian' });
    ok(DatePartsSchema, { calendar: 'gregorian', year: 1950, month: 2, day: 29 });
    ok(DatePartsSchema, { calendar: 'hindu-amanta', masa: 'shravana', paksha: 'shukla', tithi: 15, adhik: true });
    ok(DatePartsSchema, { calendar: 'hindu-purnimanta', year: 2080 });
    ok(DatePartsSchema, { calendar: 'chinese-lunar', year: 2024, month: 8, day: 30, leapMonth: true });
    ok(DatePartsSchema, { calendar: 'korean-lunar', month: 1, day: 1 });
    ok(DatePartsSchema, { calendar: 'vietnamese-lunar' });
    ok(DatePartsSchema, { calendar: 'hebrew', year: 5785, month: 13, day: 1 });
    ok(DatePartsSchema, { calendar: 'bikram-sambat', year: 2081, month: 3, day: 32 });
    ok(DatePartsSchema, { calendar: 'hijri', year: 1446, month: 9 });
    ok(DatePartsSchema, { calendar: 'bangla', year: 1431 });
    ok(DatePartsSchema, { calendar: 'gregorian', year: -500 });
  });

  it('rejects parts that belong to another calendar family', () => {
    bad(DatePartsSchema, { calendar: 'gregorian', masa: 'chaitra' });
    bad(DatePartsSchema, { calendar: 'hindu-amanta', month: 3 });
    bad(DatePartsSchema, { calendar: 'chinese-lunar', tithi: 3 });
    bad(DatePartsSchema, { calendar: 'hijri', leapMonth: true });
  });

  it('rejects unknown calendars and keys', () => {
    bad(DatePartsSchema, { calendar: 'julian', year: 1700 });
    bad(DatePartsSchema, { year: 1700 });
    bad(DatePartsSchema, { calendar: 'gregorian', year: 1700, era: 'CE' });
    const r = DatePartsSchema.safeParse({ calendar: 'gregorian', extra: 1 });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.code).toBe('unrecognized_keys');
  });

  it('enforces ranges per family', () => {
    bad(DatePartsSchema, { calendar: 'gregorian', month: 0 });
    bad(DatePartsSchema, { calendar: 'gregorian', month: 13 });
    bad(DatePartsSchema, { calendar: 'gregorian', day: 32 });
    bad(DatePartsSchema, { calendar: 'gregorian', year: 10000 });
    bad(DatePartsSchema, { calendar: 'gregorian', year: 1950.5 });
    bad(DatePartsSchema, { calendar: 'hindu-amanta', tithi: 0 });
    bad(DatePartsSchema, { calendar: 'hindu-amanta', tithi: 16 });
    bad(DatePartsSchema, { calendar: 'hindu-amanta', masa: 'january' });
    bad(DatePartsSchema, { calendar: 'hindu-amanta', paksha: 'dark' });
    bad(DatePartsSchema, { calendar: 'korean-lunar', day: 31 });
    bad(DatePartsSchema, { calendar: 'korean-lunar', month: 13 });
    bad(DatePartsSchema, { calendar: 'hebrew', month: 14 });
    bad(DatePartsSchema, { calendar: 'bikram-sambat', day: 33 });
    bad(DatePartsSchema, { calendar: 'gregorian', year: '1950' });
    bad(DatePartsSchema, { calendar: 'gregorian', year: Number.NaN });
  });
});

describe('FamilyDateSchema', () => {
  it('accepts a full date and survives a JSON round trip', () => {
    expect(FamilyDateSchema.parse(fullDate)).toEqual(fullDate);
    expect(FamilyDateSchema.parse(wire(fullDate))).toEqual(fullDate);
    ok(FamilyDateSchema, { parts: { calendar: 'gregorian', year: 1900 } });
  });

  it('rejects bad qualifiers, ranges, approx and unknown keys', () => {
    bad(FamilyDateSchema, { parts: { calendar: 'gregorian' }, qualifier: 'circa' });
    bad(FamilyDateSchema, { parts: { calendar: 'gregorian' }, rangeEnd: { calendar: 'mayan' } });
    bad(FamilyDateSchema, { parts: { calendar: 'gregorian' }, approx: { month: 3 } });
    bad(FamilyDateSchema, { parts: { calendar: 'gregorian' }, approx: { year: 1900, month: 13 } });
    bad(FamilyDateSchema, { parts: { calendar: 'gregorian' }, approx: { year: 1900, hour: 3 } });
    bad(FamilyDateSchema, { parts: { calendar: 'gregorian' }, precision: 'day' });
    bad(FamilyDateSchema, { parts: { calendar: 'gregorian' }, original: 'x'.repeat(MAX_STRING + 1) });
    bad(FamilyDateSchema, {});
  });

  it('accepts what @ft/dates parseFamilyDate produces', () => {
    const inputs = [
      '12 March 1950',
      'about 1890',
      'before 1900',
      'between 1940 and 1945',
      'Bhadrapada Krishna Amavasya',
      'Shravan Shukla 5 2080',
      'adhik Jyeshtha shukla 3',
      '1950',
      'March 1950',
      '25/12/1950',
    ];
    let parsed = 0;
    for (const text of inputs) {
      const d = parseFamilyDate(text);
      if (!d) continue;
      parsed++;
      const r = FamilyDateSchema.safeParse(wire(d));
      expect(r.success, `${text}: ${JSON.stringify(d)}`).toBe(true);
    }
    expect(parsed).toBeGreaterThanOrEqual(5);
  });
});

describe('GeoLocationSchema', () => {
  it('accepts valid locations', () => {
    expect(GeoLocationSchema.parse(location)).toEqual(location);
    ok(GeoLocationSchema, { lat: -90, lng: 180, tz: 'Etc/GMT+5' });
    ok(GeoLocationSchema, { lat: 0, lng: 0, tz: 'UTC' });
    ok(GeoLocationSchema, { lat: -34.6, lng: -58.4, tz: 'America/Argentina/Buenos_Aires' });
  });

  it('rejects out-of-range coordinates, bad time zones and unknown keys', () => {
    bad(GeoLocationSchema, { lat: 90.1, lng: 0, tz: 'UTC' });
    bad(GeoLocationSchema, { lat: 0, lng: -180.5, tz: 'UTC' });
    bad(GeoLocationSchema, { lat: 0, lng: 0, tz: 'Asia Kolkata' });
    bad(GeoLocationSchema, { lat: 0, lng: 0, tz: '' });
    bad(GeoLocationSchema, { lat: 0, lng: 0 });
    bad(GeoLocationSchema, { lat: 0, lng: 0, tz: 'UTC', elevation: Number.POSITIVE_INFINITY });
    bad(GeoLocationSchema, { lat: 0, lng: 0, tz: 'UTC', alt: 3 });
    bad(GeoLocationSchema, { lat: '18.5', lng: 0, tz: 'UTC' });
  });
});
