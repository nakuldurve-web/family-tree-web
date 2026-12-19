import { describe, expect, it } from 'vitest';
import { ImportError, parseLegacyWorkbook } from '../src';
import { syntheticData, syntheticSheets, workbookBytes } from './legacy-fixture';

describe('parseLegacyWorkbook', () => {
  it('reads every sheet of a legacy workbook', async () => {
    const data = await parseLegacyWorkbook(await workbookBytes(syntheticSheets()));
    const expected = syntheticData();
    expect(data.warnings).toEqual([]);
    expect(data.main).toEqual(expected.main);
    expect(data.images).toEqual(expected.images);
    expect(data.links).toEqual(expected.links);
    expect(data.gdrives).toEqual(expected.gdrives);
  });

  it('reads cells of every kind', async () => {
    const bytes = await workbookBytes([
      {
        name: 'MAIN',
        header: ['Person', 'PERSON_FULL', 'parent', 'tooltip', 'spouse', 'spouse_full', 'born'],
        rows: [
          [' A1 ', { richText: [{ text: 'Asha ' }, { text: 'Joshi' }] }, null, { text: 'site', hyperlink: 'https://example.com/a' }, 42, { formula: 'A1', result: 'Ravi Joshi' }, new Date(Date.UTC(1950, 2, 12))],
          [null, null, null, null, null, null, null],
          ['A2', 'B\u00a0Joshi', 'A1', { error: '#N/A' }, '', '', true],
        ],
      },
      { name: 'Images', header: ['person', 'image', 'caption'], rows: [['A1', { text: 'photo', hyperlink: 'https://example.com/p.jpg' }, 'x']] },
      { name: 'links', header: ['person', 'link', 'description'], rows: [['A1', { text: 'Obituary', hyperlink: 'https://example.com/o' }, 'Obituary']] },
    ]);
    const data = await parseLegacyWorkbook(bytes);
    expect(data.main).toEqual([
      { row: 2, person: 'A1', personFull: 'Asha Joshi', parent: '', tooltip: 'site', spouse: '42', spouseFull: 'Ravi Joshi', extra: { born: '1950-03-12' } },
      { row: 4, person: 'A2', personFull: 'B Joshi', parent: 'A1', tooltip: '', spouse: '', spouseFull: '', extra: { born: 'true' } },
    ]);
    expect(data.images).toEqual([{ row: 2, person: 'A1', image: 'https://example.com/p.jpg' }]);
    expect(data.links).toEqual([{ row: 2, person: 'A1', link: 'https://example.com/o', tooltip: 'Obituary' }]);
    expect(data.warnings).toEqual([
      'sheet "MAIN" row 4: error value #N/A in a cell was read as empty',
      'sheet "Images": column "caption" is not imported',
      'the workbook has no "gdrives" sheet',
    ]);
  });

  it('warns about missing and duplicate columns', async () => {
    const data = await parseLegacyWorkbook(await workbookBytes([{ name: 'Main', header: ['person', 'person', 'person_full'], rows: [['A', 'B', 'C']] }]));
    expect(data.main[0]).toMatchObject({ person: 'A', personFull: 'C', parent: '' });
    expect(data.warnings).toEqual(
      expect.arrayContaining([
        'sheet "Main": duplicate column "person"; the first one was used',
        'sheet "Main": no "parent" column; read as empty',
        'the workbook has no "images" sheet',
        'the workbook has no "links" sheet',
      ]),
    );
  });

  it('refuses files it cannot use', async () => {
    await expect(parseLegacyWorkbook(new TextEncoder().encode('not a zip'))).rejects.toThrow(ImportError);
    await expect(parseLegacyWorkbook('x' as unknown as Uint8Array)).rejects.toThrow(/bytes/);
    await expect(parseLegacyWorkbook(await workbookBytes([{ name: 'Other', header: ['a'], rows: [] }]))).rejects.toThrow(/no "Main" sheet \(sheets: Other\)/);
    await expect(parseLegacyWorkbook(await workbookBytes([{ name: 'Main', header: ['name'], rows: [['x']] }]))).rejects.toThrow(/no "person" column/);
  });

  it('reads a byte view into a larger buffer', async () => {
    const bytes = await workbookBytes(syntheticSheets());
    const padded = new Uint8Array(bytes.length + 20);
    padded.set(bytes, 10);
    const data = await parseLegacyWorkbook(padded.subarray(10, 10 + bytes.length));
    expect(data.main).toHaveLength(syntheticData().main.length);
  });
});
