import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DateParts, FamilyDate } from '@ft/dates';
import { decodeParts, encodeParts, formatGedcomDate, parseGedcomDate, parseGedcomLines, writeGedcom, type GedcomVersion } from '../src';
import { readGedcomDate } from '../src/gedcom/dates';
import { node } from '../src/gedcom/lines';

const ok = (v: string): FamilyDate => {
  const r = parseGedcomDate(v);
  if (!r || !r.ok) throw new Error(`not parsed: ${v}`);
  return r.date;
};
const greg = (year?: number, month?: number, day?: number): DateParts => ({
  calendar: 'gregorian',
  ...(year !== undefined ? { year } : {}),
  ...(month !== undefined ? { month } : {}),
  ...(day !== undefined ? { day } : {}),
});

describe('parseGedcomDate', () => {
  it('reads exact and partial dates', () => {
    expect(ok('12 MAR 1890')).toEqual({ parts: greg(1890, 3, 12) });
    expect(ok('MAR 1890')).toEqual({ parts: greg(1890, 3) });
    expect(ok('1890')).toEqual({ parts: greg(1890) });
    expect(ok('12 March 1890')).toEqual({ parts: greg(1890, 3, 12) });
    expect(ok('12 mar 1890')).toEqual({ parts: greg(1890, 3, 12) });
  });

  it.each([
    ['ABT 1890', 'about'],
    ['abt. 1890', 'about'],
    ['CAL 1890', 'calculated'],
    ['EST 1890', 'estimated'],
    ['BEF 1890', 'before'],
    ['AFT 1890', 'after'],
  ] as const)('reads the qualifier in %s', (text, qualifier) => {
    expect(ok(text)).toEqual({ parts: greg(1890), qualifier });
  });

  it('reads ranges and periods', () => {
    expect(ok('BET 1890 AND MAR 1895')).toEqual({ parts: greg(1890), rangeEnd: greg(1895, 3) });
    expect(ok('BETWEEN 1890 AND 1895')).toEqual({ parts: greg(1890), rangeEnd: greg(1895) });
    expect(ok('FROM 1890 TO 1895')).toEqual({ parts: greg(1890), rangeEnd: greg(1895), original: 'FROM 1890 TO 1895' });
    expect(ok('FROM 1890')).toEqual({ parts: greg(1890), qualifier: 'after', original: 'FROM 1890' });
    expect(ok('TO 1895')).toEqual({ parts: greg(1895), qualifier: 'before', original: 'TO 1895' });
  });

  it('keeps phrases as the original text', () => {
    expect(ok('INT 1890 (about Diwali)')).toEqual({ parts: greg(1890), original: 'about Diwali' });
    expect(ok('(during the war)')).toEqual({ parts: greg(), original: 'during the war' });
    expect(ok('1890 (bapt.)')).toEqual({ parts: greg(1890), original: 'bapt.' });
    expect(ok('ABT 1890 (circa)')).toEqual({ parts: greg(1890), qualifier: 'about', original: 'circa' });
  });

  it('converts Julian dates and keeps the text', () => {
    expect(ok('@#DJULIAN@ 1 JAN 1700')).toEqual({ parts: greg(1700, 1, 11), original: '@#DJULIAN@ 1 JAN 1700' });
    expect(ok('JULIAN 1 JAN 1700')).toEqual({ parts: greg(1700, 1, 11), original: 'JULIAN 1 JAN 1700' });
  });

  it('reads dual years, epochs and Hebrew dates', () => {
    expect(ok('1749/50')).toEqual({ parts: greg(1750), original: '1749/50' });
    expect(ok('44 BC')).toEqual({ parts: greg(-43) });
    expect(ok('@#DHEBREW@ 1 TSH 5700')).toEqual({ parts: { calendar: 'hebrew', year: 5700, month: 1, day: 1 } });
  });

  it('falls back to free text, then keeps unparseable text', () => {
    const loose = parseGedcomDate('March 12, 1890');
    expect(loose?.ok).toBe(true);
    expect(loose?.date.parts).toEqual(greg(1890, 3, 12));
    expect(loose?.warning).toMatch(/not GEDCOM syntax/);
    for (const text of ['gibberish text', '32 JAN 1900', '29 FEB 1900', '@#DFRENCH R@ 1 VEND 10', 'BET 1890 AND later']) {
      const r = parseGedcomDate(text);
      expect(r?.ok).toBe(false);
      expect(r?.date).toEqual({ parts: greg(), original: text });
      expect(r?.warning).toMatch(/could not be understood/);
    }
    expect(parseGedcomDate('   ')).toBeNull();
  });
});

describe('encodeParts / decodeParts', () => {
  it('round-trips Hindu parts and rejects junk', () => {
    const p: DateParts = { calendar: 'hindu-amanta', year: 2080, masa: 'bhadrapada', adhik: true, paksha: 'shukla', tithi: 4 };
    expect(encodeParts(p)).toBe('calendar=hindu-amanta year=2080 masa=bhadrapada adhik=true paksha=shukla tithi=4');
    expect(decodeParts(encodeParts(p))).toEqual(p);
    expect(decodeParts('calendar=martian year=1')).toBeNull();
    expect(decodeParts('nonsense')).toBeNull();
    expect(decodeParts('calendar=gregorian month=13')).toBeNull();
  });
});

describe('formatGedcomDate', () => {
  const both = (d: FamilyDate): Record<GedcomVersion, ReturnType<typeof formatGedcomDate>> => ({
    '7.0': formatGedcomDate(d, '7.0'),
    '5.5.1': formatGedcomDate(d, '5.5.1'),
  });

  it('writes standard dates', () => {
    expect(formatGedcomDate({ parts: greg(1890, 3, 12) }, '7.0')).toEqual({ value: '12 MAR 1890', children: [] });
    expect(formatGedcomDate({ parts: greg(1890), qualifier: 'about' }, '7.0').value).toBe('ABT 1890');
    expect(formatGedcomDate({ parts: greg(1890), rangeEnd: greg(1895) }, '5.5.1').value).toBe('BET 1890 AND 1895');
    expect(formatGedcomDate({ parts: greg(-50) }, '7.0').value).toBe('51 BCE');
    expect(formatGedcomDate({ parts: greg(-50) }, '5.5.1').value).toBe('51 B.C.');
  });

  it('writes the original text as a phrase', () => {
    const d: FamilyDate = { parts: greg(1890), original: 'the year of the flood' };
    const f = both(d);
    expect(f['7.0']).toEqual({ value: '1890', children: [{ tag: 'PHRASE', value: 'the year of the flood' }] });
    expect(f['5.5.1']).toEqual({ value: 'INT 1890 (the year of the flood)', children: [] });
    const text = both({ parts: greg(), original: 'during the war' });
    expect(text['7.0']).toEqual({ value: '', children: [{ tag: 'PHRASE', value: 'during the war' }] });
    expect(text['5.5.1']).toEqual({ value: '(during the war)', children: [] });
  });

  it('writes FROM/TO periods back as periods', () => {
    expect(formatGedcomDate({ parts: greg(1890), rangeEnd: greg(1895), original: 'FROM 1890 TO 1895' }, '7.0')).toEqual({ value: 'FROM 1890 TO 1895', children: [] });
    expect(formatGedcomDate({ parts: greg(1890), qualifier: 'after', original: 'FROM 1890' }, '5.5.1')).toEqual({ value: 'FROM 1890', children: [] });
  });

  it('writes tithi dates as an approximation plus _TITHI', () => {
    const d: FamilyDate = { parts: { calendar: 'hindu-amanta', year: 2080, masa: 'phalguna', paksha: 'krishna', tithi: 11 } };
    const f = formatGedcomDate(d, '7.0');
    expect(f.value).toMatch(/^\d{1,2} [A-Z]{3} 202\d$/);
    expect(f.children).toEqual([{ tag: '_TITHI', value: 'calendar=hindu-amanta year=2080 masa=phalguna paksha=krishna tithi=11' }]);
    const noYear = formatGedcomDate({ parts: { calendar: 'hindu-purnimanta', masa: 'shravana', paksha: 'shukla', tithi: 15 } }, '5.5.1');
    expect(noYear.value).toMatch(/^\(.+\)$/);
    expect(noYear.children[0]?.tag).toBe('_TITHI');
  });

  it('writes what GEDCOM cannot say in _CALDATE', () => {
    const f = formatGedcomDate({ parts: greg(1890), qualifier: 'about', rangeEnd: greg(1895) }, '7.0');
    expect(f.value).toBe('BET 1890 AND 1895');
    expect(f.children).toEqual([
      { tag: '_CALDATE', value: 'calendar=gregorian year=1890', children: [{ tag: '_END', value: 'calendar=gregorian year=1895' }, { tag: '_QUAL', value: 'about' }] },
    ]);
    expect(formatGedcomDate({ parts: greg(undefined, 3, 12) }, '7.0').children.some((c) => c.tag === '_CALDATE')).toBe(true);
  });
});

/** Writes a DATE inside a record, parses the text and reads it back. */
function throughFile(d: FamilyDate, version: GedcomVersion): FamilyDate | undefined {
  const f = formatGedcomDate(d, version);
  const text = writeGedcom(
    [
      node('HEAD', undefined, [node('GEDC', undefined, [node('VERS', version)])]),
      { ...node('INDI', undefined, [node('BIRT', undefined, [{ ...node('DATE', f.value), children: f.children }])]), xref: '@I1@' },
    ],
    version,
  );
  const p = parseGedcomLines(text);
  const date = p.records[1]?.children[0]?.children[0];
  return date ? readGedcomDate(date).date : undefined;
}

const normal = (d: FamilyDate | undefined): unknown => {
  if (!d) return d;
  const { approx: _a, ...rest } = d;
  if (rest.qualifier === 'exact') delete rest.qualifier;
  return JSON.parse(JSON.stringify(rest));
};

const yearArb = fc.integer({ min: -500, max: 9999 });
const gregArb: fc.Arbitrary<DateParts> = fc
  .record({ year: fc.option(yearArb, { nil: undefined }), month: fc.option(fc.integer({ min: 1, max: 12 }), { nil: undefined }), day: fc.option(fc.integer({ min: 1, max: 28 }), { nil: undefined }) })
  .map(({ year, month, day }) => greg(year, month, month === undefined ? undefined : day));
const hinduArb: fc.Arbitrary<DateParts> = fc.record(
  {
    calendar: fc.constantFrom('hindu-amanta' as const, 'hindu-purnimanta' as const),
    year: fc.integer({ min: 1900, max: 2150 }),
    masa: fc.constantFrom('chaitra' as const, 'vaishakha' as const, 'shravana' as const, 'phalguna' as const),
    paksha: fc.constantFrom('shukla' as const, 'krishna' as const),
    tithi: fc.integer({ min: 1, max: 15 }),
  },
  { requiredKeys: ['calendar'] },
);
const textArb = fc.string({ unit: fc.constantFrom('a', 'b', ' ', '(', ')', 'ä', '@', '/', '-'), minLength: 1, maxLength: 30 });
const dateArb: fc.Arbitrary<FamilyDate> = fc
  .record(
    {
      parts: fc.oneof(gregArb, hinduArb),
      qualifier: fc.constantFrom('exact' as const, 'about' as const, 'before' as const, 'after' as const, 'calculated' as const, 'estimated' as const),
      rangeEnd: fc.oneof(gregArb, hinduArb),
      original: textArb,
    },
    { requiredKeys: ['parts'] },
  )
  .map((d) => d as FamilyDate);

describe('date round trip through a GEDCOM file', () => {
  it.each(['7.0', '5.5.1'] as const)('preserves every FamilyDate (%s)', (version) => {
    fc.assert(
      fc.property(dateArb, (d) => {
        expect(normal(throughFile(d, version))).toEqual(normal(d));
      }),
      { numRuns: 500 },
    );
  });
});
