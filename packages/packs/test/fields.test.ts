import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { EEA_COUNTRIES, fieldForKey, fieldKey, fieldsFor, groupForAttribute, isEEA, type CulturePack } from '../src/index';
import { testPack } from './fixtures';

const keys = (pack: CulturePack, region?: string) => fieldsFor(pack, region).map((f) => f.key);
const ALL = ['gotra', 'native-place', 'kuldevi', 'us-only-hidden', 'vow'];

describe('fieldKey', () => {
  it('prefixes the pack id', () => {
    const p = testPack();
    expect(fieldKey(p, p.fields[0]!)).toBe('testpack.gotra');
    expect(fieldKey(p, p.fields[1]!)).toBe('testpack.native-place');
  });
});

describe('EEA membership', () => {
  it('has the EU-27 plus Iceland, Liechtenstein and Norway', () => {
    expect(EEA_COUNTRIES.size).toBe(30);
    for (const c of ['DE', 'FR', 'IE', 'GR', 'HR', 'CY', 'MT', 'IS', 'LI', 'NO']) expect(isEEA(c)).toBe(true);
  });
  it('excludes non-members', () => {
    for (const c of ['GB', 'CH', 'US', 'IN', 'TR', 'UA', 'RS']) expect(isEEA(c)).toBe(false);
  });
  it('is case-insensitive, accepts "EL" for Greece and "EEA" itself', () => {
    expect(isEEA('de')).toBe(true);
    expect(isEEA(' no ')).toBe(true);
    expect(isEEA('EL')).toBe(true);
    expect(isEEA('EEA')).toBe(true);
  });
});

describe('fieldsFor', () => {
  const pack = testPack();

  it('offers every field without a region', () => {
    expect(keys(pack)).toEqual(ALL);
    expect(keys(pack, '')).toEqual(ALL);
  });

  it('drops fields disabled for the "EEA" group in EEA countries', () => {
    expect(keys(pack, 'DE')).toEqual(['native-place', 'kuldevi', 'us-only-hidden', 'vow']);
    expect(keys(pack, 'NO')).toEqual(['native-place', 'kuldevi', 'us-only-hidden', 'vow']);
    expect(keys(pack, 'EEA')).toEqual(['native-place', 'kuldevi', 'us-only-hidden', 'vow']);
  });

  it('keeps them outside the EEA', () => {
    expect(keys(pack, 'IN')).toEqual(ALL);
    expect(keys(pack, 'GB')).toEqual(ALL);
    expect(keys(pack, 'CH')).toEqual(ALL);
  });

  it('drops fields disabled for a specific country', () => {
    expect(keys(pack, 'US')).toEqual(['gotra', 'native-place', 'kuldevi', 'vow']);
    expect(keys(pack, 'ca')).toEqual(['gotra', 'native-place', 'kuldevi', 'vow']);
  });

  it('a country listed explicitly is dropped even inside the EEA', () => {
    const p = testPack();
    p.fields[1]!.disabledIn = ['FR'];
    expect(keys(p, 'FR')).toEqual(['kuldevi', 'us-only-hidden', 'vow']);
    expect(keys(p, 'DE')).toEqual(['native-place', 'kuldevi', 'us-only-hidden', 'vow']);
  });

  it('is pure', () => {
    const p = testPack();
    const before = JSON.stringify(p);
    const out = fieldsFor(p, 'DE');
    expect(out).not.toBe(p.fields);
    expect(JSON.stringify(p)).toBe(before);
  });

  it('never offers a field disabled for the region (property)', () => {
    const regions = fc.oneof(fc.constantFrom(...EEA_COUNTRIES, 'EEA', 'US', 'CA', 'IN', 'GB'), fc.stringMatching(/^[A-Z]{2}$/));
    fc.assert(
      fc.property(regions, (region) => {
        const out = fieldsFor(pack, region);
        for (const f of out) {
          expect(f.disabledIn ?? []).not.toContain(region);
          if (isEEA(region)) expect(f.disabledIn ?? []).not.toContain('EEA');
        }
        // Nothing else is dropped.
        const dropped = pack.fields.filter((f) => !out.includes(f));
        for (const f of dropped) expect((f.disabledIn ?? []).some((d) => d === region || (d === 'EEA' && isEEA(region)))).toBe(true);
      }),
    );
  });
});

describe('fieldForKey', () => {
  const india = testPack();
  const other: CulturePack = { ...testPack(), id: 'other', fields: [{ ...testPack().fields[1]!, key: 'clan' }] };

  it('finds a field across packs', () => {
    expect(fieldForKey([india, other], 'testpack.gotra')).toEqual({ pack: india, field: india.fields[0] });
    expect(fieldForKey([india, other], 'other.clan')?.pack).toBe(other);
  });

  it('returns undefined for unknown keys', () => {
    expect(fieldForKey([india, other], 'testpack.clan')).toBeUndefined();
    expect(fieldForKey([india], 'contact.email')).toBeUndefined();
    expect(fieldForKey([india], 'testpack')).toBeUndefined();
    expect(fieldForKey([india], 'testpackgotra')).toBeUndefined();
    expect(fieldForKey([], 'testpack.gotra')).toBeUndefined();
  });

  it('does not confuse packs whose ids share a prefix', () => {
    const tp2: CulturePack = { ...testPack(), id: 'testpack-2', fields: [{ ...testPack().fields[0]!, key: 'extra' }] };
    expect(fieldForKey([india, tp2], 'testpack-2.extra')?.pack).toBe(tp2);
    expect(fieldForKey([india, tp2], 'testpack.extra')).toBeUndefined();
  });

  it('round-trips with fieldKey for every field (property)', () => {
    fc.assert(
      fc.property(fc.constantFrom(...india.fields), (f) => {
        expect(fieldForKey([other, india], fieldKey(india, f))).toEqual({ pack: india, field: f });
      }),
    );
  });
});

describe('groupForAttribute', () => {
  const packs = [testPack()];

  it('contact.* is contact, whatever the sensitivity', () => {
    expect(groupForAttribute(packs, 'contact.email', 'normal')).toBe('contact');
    expect(groupForAttribute(packs, 'contact.phone', 'special')).toBe('contact');
  });

  it('special sensitivity is special', () => {
    expect(groupForAttribute(packs, 'custom.religion', 'special')).toBe('special');
    expect(groupForAttribute(packs, 'testpack.native-place', 'special')).toBe('special');
  });

  it('otherwise the field definition decides', () => {
    expect(groupForAttribute(packs, 'testpack.vow', 'normal')).toBe('notes');
    expect(groupForAttribute(packs, 'testpack.gotra', 'normal')).toBe('special');
    expect(groupForAttribute(packs, 'testpack.native-place', 'normal')).toBe('attributes');
  });

  it('a field defined as special is special even when its group says otherwise (schema-valid, checkPack would flag it)', () => {
    const p = testPack();
    p.fields[0]!.group = 'attributes';
    expect(groupForAttribute([p], 'testpack.gotra', 'normal')).toBe('special');
    expect(groupForAttribute([p], 'contact.email', 'normal')).toBe('contact');
  });

  it('unknown keys are plain attributes', () => {
    expect(groupForAttribute(packs, 'custom.favourite-food', 'normal')).toBe('attributes');
    expect(groupForAttribute([], 'testpack.vow', 'normal')).toBe('attributes');
  });

  it('an unexpected sensitivity value is treated as special', () => {
    expect(groupForAttribute(packs, 'custom.x', 'secret' as 'normal')).toBe('special');
  });
});
