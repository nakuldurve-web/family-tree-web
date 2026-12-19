import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseGedcomLines, writeGedcom, type GedcomVersion, type OutNode } from '../src';

const head = (version: string): string => `0 HEAD\n1 GEDC\n2 VERS ${version}\n`;

describe('parseGedcomLines', () => {
  it('builds the record tree and detects the version', () => {
    const p = parseGedcomLines(`${head('7.0.14')}0 @I1@ INDI\n1 NAME John /Doe/\n2 GIVN John\n1 SEX M\n0 TRLR\n`);
    expect(p.version).toBe('7.0');
    expect(p.versionText).toBe('7.0.14');
    const indi = p.records[1];
    expect(indi?.xref).toBe('@I1@');
    expect(indi?.tag).toBe('INDI');
    expect(indi?.children.map((c) => c.tag)).toEqual(['NAME', 'SEX']);
    expect(indi?.children[0]?.children[0]).toMatchObject({ tag: 'GIVN', value: 'John', level: 2 });
    expect(p.warnings).toEqual([]);
  });

  it('defaults to 5.5.1 without a version', () => {
    expect(parseGedcomLines('0 HEAD\n0 TRLR\n').version).toBe('5.5.1');
    expect(parseGedcomLines(`${head('5.5.1')}0 TRLR`).version).toBe('5.5.1');
  });

  it('joins CONT with newlines and CONC without', () => {
    const p = parseGedcomLines(`${head('5.5.1')}0 @N1@ NOTE First\n1 CONT second line\n1 CONC  continued\n1 CONT\n0 TRLR\n`);
    expect(p.records[1]?.value).toBe('First\nsecond line continued\n');
  });

  it('handles CRLF, a BOM and leading whitespace', () => {
    const p = parseGedcomLines(`\uFEFF0 HEAD\r\n  1 GEDC\r\n2 VERS 7.0\r\n0 TRLR\r\n`);
    expect(p.version).toBe('7.0');
    expect(p.records).toHaveLength(2);
  });

  it('unescapes @@ per version', () => {
    expect(parseGedcomLines(`${head('7.0')}0 @N1@ SNOTE @@home and a@@b\n`).records[1]?.value).toBe('@home and a@@b');
    expect(parseGedcomLines(`${head('5.5.1')}0 @N1@ NOTE @@home and a@@b\n`).records[1]?.value).toBe('@home and a@b');
  });

  it('warns about lines that are not GEDCOM and level jumps', () => {
    const p = parseGedcomLines(`${head('7.0')}garbage here\n0 @I1@ INDI\n3 NAME Deep\n`);
    expect(p.warnings.some((w) => w.includes('line 4 is not a GEDCOM line'))).toBe(true);
    expect(p.warnings.some((w) => w.includes('skipped a level'))).toBe(true);
    expect(p.records[1]?.children[0]?.tag).toBe('NAME');
  });

  it('caps the number of bad-line warnings', () => {
    const p = parseGedcomLines(`${head('7.0')}${'x\n'.repeat(25)}`);
    expect(p.warnings).toHaveLength(11);
    expect(p.warnings[10]).toContain('15 more lines');
  });
});

describe('writeGedcom', () => {
  it('writes levels, xrefs, pointers and CONT lines', () => {
    const nodes: OutNode[] = [
      { tag: 'INDI', xref: '@I1@', children: [{ tag: 'NOTE', value: 'a\nb' }, { tag: 'FAMS', value: '@F1@', pointer: true }] },
    ];
    expect(writeGedcom(nodes, '7.0')).toBe('0 @I1@ INDI\n1 NOTE a\n2 CONT b\n1 FAMS @F1@\n');
  });

  it('escapes @ for each version', () => {
    const nodes: OutNode[] = [{ tag: 'NOTE', xref: '@N1@', value: '@x a@b' }];
    expect(writeGedcom(nodes, '7.0')).toBe('0 @N1@ NOTE @@x a@b\n');
    expect(writeGedcom(nodes, '5.5.1')).toBe('0 @N1@ NOTE @@x a@@b\n');
  });

  it('splits long 5.5.1 values with CONC, never at a space', () => {
    const long = 'word '.repeat(100).trim();
    const text = writeGedcom([{ tag: 'NOTE', xref: '@N1@', value: long }], '5.5.1');
    const lines = text.trim().split('\n');
    expect(lines.length).toBeGreaterThan(2);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(255);
    for (const l of lines.slice(1)) expect(l).toMatch(/^1 CONC \S/);
    expect(parseGedcomLines(text).records[0]?.value).toBe(long);
  });

  it('round-trips arbitrary note text in both versions', () => {
    const versions: GedcomVersion[] = ['7.0', '5.5.1'];
    fc.assert(
      fc.property(
        fc.string({ unit: fc.constantFrom('a', 'b', ' ', '@', '\n', 'é', '😀', 'x', '(', ')', '/'), maxLength: 600 }),
        fc.constantFrom(...versions),
        (value, version) => {
          // A value of only whitespace on the first line still reads back; trailing-space-only CONT lines are fine.
          const text = `${head(version)}${writeGedcom([{ tag: 'NOTE', xref: '@N1@', value }], version)}`;
          const p = parseGedcomLines(text);
          expect(p.records[1]?.value).toBe(value);
        },
      ),
      { numRuns: 300 },
    );
  });
});
