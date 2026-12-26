import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { createGraph, type TreeState } from '@ft/core';
import { ImportTreeRequestSchema } from '@ft/api-contract';
import { importSheet, readFamilyWorkbook, SheetError, SHEETS, toImportRecords, toSheet, writeFamilyWorkbook, type SheetData } from '../src';
import { counterIds, NOW, OWNER, richTree } from './helpers';
import { MAIN, MAIN_HEADER, workbookBytes } from './legacy-fixture';

const opts = () => ({ owner: OWNER, now: NOW, treeName: 'Test', newId: counterIds() });
const read = async (bytes: Uint8Array): Promise<SheetData> => {
  const wb = await readFamilyWorkbook(bytes);
  if (wb.kind !== 'sheet') throw new Error('expected the family spreadsheet');
  return wb.data;
};
const H = ['No.', 'First name', 'Surname', 'Male or female', 'Father', 'Mother', 'Husband or wife', 'Living? (Yes or No)', 'Born'];
const from = async (rows: ExcelJS.CellValue[][], header = H) => importSheet(await read(await workbookBytes([{ name: 'People', header, rows }])), opts());
const issuesOf = async (rows: ExcelJS.CellValue[][], header = H): Promise<string[]> => {
  try {
    await from(rows, header);
  } catch (e) {
    expect(e).toBeInstanceOf(SheetError);
    return (e as SheetError).issues;
  }
  throw new Error('expected issues');
};
const named = (s: TreeState, given: string) => {
  const ids = [...new Set(Object.values(s.names).filter((n) => n.parts.some((p) => p.type === 'given' && p.value === given)).map((n) => n.personId))];
  expect(ids, given).toHaveLength(1);
  return s.persons[ids[0] as string]!;
};
const givenOf = (s: TreeState, id: string) => Object.values(s.names).find((n) => n.personId === id)?.parts.find((p) => p.type === 'given')?.value;

describe('the template', () => {
  it('is empty but for numbers, and its example family imports without a remark', async () => {
    const bytes = await writeFamilyWorkbook(null, new Date(NOW));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes.buffer as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual([SHEETS.help, SHEETS.people, SHEETS.couples, SHEETS.links, SHEETS.example]);
    const empty = importSheet(await read(bytes), opts());
    expect(empty.report.counts).toMatchObject({ persons: 0, notes: 0 });
    expect(empty.report.warnings).toEqual([]);

    wb.removeWorksheet(wb.getWorksheet(SHEETS.people)!.id);
    wb.getWorksheet(SHEETS.example)!.name = SHEETS.people;
    const { state: s, report } = importSheet(await read(new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer)), opts());
    expect(report.warnings).toEqual([]);
    expect(report.counts).toMatchObject({ persons: 8, unions: 3, parentLinks: 8 });
    expect(report.unknownSexes).toEqual([]);
    const g = createGraph(s);
    // Suresh (1955) before Sunita (1958), with a birth date written day first.
    expect(g.childrenOf(named(s, 'Govind').id).map((c) => givenOf(s, c.personId))).toEqual(['Suresh', 'Sunita']);
    const sunita = named(s, 'Sunita');
    expect(Object.values(s.events).find((e) => e.personId === sunita.id && e.type === 'birth')?.date?.parts).toEqual({ calendar: 'gregorian', year: 1958, month: 11, day: 3 });
    const names = Object.values(s.names).filter((n) => n.personId === sunita.id);
    expect(names.map((n) => [n.kind, n.primary, n.parts.map((p) => `${p.type}:${p.value}`).join(' ')])).toEqual([
      ['married', true, 'given:Sunita husband-name:Anil surname:Deshpande'],
      ['birth', false, 'given:Sunita surname:Kulkarni'],
    ]);
    expect(Object.values(s.unions).find((u) => u.partners.includes(named(s, 'Govind').id))?.status).toBe('widowed');
  });
});

describe('reading a family’s spreadsheet', () => {
  it('takes numbers, names, Excel dates and other headers; unnumbered rows too', async () => {
    const { state: s, report } = await from(
      [
        ['Ramesh Hari Joshi', 'M', '', '', 'Usha Joshi', 'Late', 1931],
        ['Usha Joshi', 'F', '', '', '', 'yes', new Date(Date.UTC(1935, 1, 7))],
        ['Anil Joshi', 'male', 'Ramesh Joshi', 'Usha', '', '', '2/3/1960'],
      ],
      ['Name', 'Gender', "Father's name", 'Mother name', 'Spouse', 'Alive?', 'Date of Birth'],
    );
    expect(report.warnings).toEqual([]);
    expect(report.counts).toMatchObject({ persons: 3, unions: 1, parentLinks: 2 });
    const born = (n: string) => Object.values(s.events).find((e) => e.personId === named(s, n).id && e.type === 'birth')?.date?.parts;
    expect(born('Ramesh')).toEqual({ calendar: 'gregorian', year: 1931 });
    expect(born('Usha')).toEqual({ calendar: 'gregorian', year: 1935, month: 2, day: 7 });
    expect(born('Anil')).toEqual({ calendar: 'gregorian', year: 1960, month: 3, day: 2 });
    expect(named(s, 'Ramesh').living).toBe('deceased');
    expect(ImportTreeRequestSchema.safeParse({ source: 'spreadsheet', records: toImportRecords(s, OWNER).records }).success).toBe(true);
  });

  it('adds a mother who is only written in her children’s rows, once, and says so', async () => {
    const { state: s, report } = await from([
      [1, 'Hari', 'Joshi', 'Male'],
      [2, 'Asha', 'Joshi', 'Female', 1, 'Kamala'],
      [3, 'Ravi', 'Joshi', 'Male', 1, 'Kamala'],
      [4, 'Mohan', 'Patil', 'Male'],
      [5, 'Nitin', 'Patil', 'Male', 4, 'Kamala'],
    ]);
    // Hari's Kamala and Mohan's Kamala are two people.
    expect(report.counts).toMatchObject({ persons: 7, unions: 2, parentLinks: 6 });
    expect(report.warnings).toHaveLength(2);
    expect(report.warnings[0]).toContain('“Kamala” (Mother, row 3) has no row');
    const g = createGraph(s);
    expect(g.childrenOf(named(s, 'Hari').id).map((c) => givenOf(s, c.personId))).toEqual(['Asha', 'Ravi']);
  });

  it('orders brothers and sisters by birth when all dates are known, otherwise by row', async () => {
    const kids = async (births: string[]) => {
      const { state: s } = await from([[1, 'Hari', 'Joshi'], ...births.map((b, i) => [i + 2, `Child${i}`, 'Joshi', '', 1, '', '', '', b])]);
      return createGraph(s).childrenOf(named(s, 'Hari').id).map((c) => givenOf(s, c.personId));
    };
    expect(await kids(['1970', '1965', 'about 1960'])).toEqual(['Child2', 'Child1', 'Child0']);
    expect(await kids(['1970', '', '1960'])).toEqual(['Child0', 'Child1', 'Child2']);
  });

  it('infers father and mother only from the columns that say it, and leaves other blanks open', async () => {
    const { state: s, report } = await from([[1, 'Hari', 'Joshi', '', '', '', 2], [2, 'Uma', 'Joshi'], [3, 'Asha', 'Joshi', '', 1]]);
    expect(named(s, 'Hari').sex).toBe('male');
    expect(named(s, 'Uma').sex).toBe('unknown');
    expect(report.inferredSexes).toHaveLength(1);
    expect(report.unknownSexes).toHaveLength(2);
  });

  it('keeps what it cannot read as notes', async () => {
    const { state: s, report } = await from([[1, 'Hari', 'Joshi', 'Male', '', '', '', 'maybe', 'the year of the flood'], [2, 'Uma', 'Joshi', 'she', '', '', '', '', '3/4/62']]);
    expect(report.warnings).toHaveLength(4);
    expect(Object.values(s.notes).map((n) => n.body).sort()).toEqual(['Born: 3/4/62', 'Born: the year of the flood']);
    expect(Object.keys(s.events)).toHaveLength(0);
  });

  it('two marriages keep their order; “?” stands for someone unknown', async () => {
    const { state: s } = await from([[1, 'Hari', 'Joshi', 'Male', '', '', '3; 2'], [2, 'Uma', 'Joshi', 'Female'], [3, 'Rama', 'Joshi', 'Female'], [4, '?', '', 'Male'], [5, 'Ravi', 'Joshi', 'Male', 4]]);
    const hari = named(s, 'Hari').id;
    const first = Object.values(s.unions).find((u) => u.partners.includes(named(s, 'Rama').id));
    expect(first?.order).toEqual({ [hari]: 1 });
    expect(Object.values(s.persons).filter((p) => p.placeholder)).toHaveLength(1);
  });

  it('says what to correct, cell by cell, and imports nothing', async () => {
    expect(
      await issuesOf([
        [1, 'Hari', 'Joshi', 'Male', 9],
        [1, 'Ravi', 'Joshi', 'Male', 8],
        [3, 'Uma', 'Joshi', 'Female', 'Mina Patil'],
        [4, 'Mina', 'Patil', 'Female'],
        [5, 'Mina', 'Patil', 'Female', '', 'Mina Patil', 5],
        [6, '', '', 'Male'],
        [7, 'Asha', 'Joshi', 'Female', 3],
        [8, 'Gita', 'Joshi', 'Female', '', 'Mina Patil'],
        [9],
      ]),
    ).toEqual([
      'Rows 2 and 3 both have No. 1. Give each person a number of their own.',
      'Row 7: the first name is missing. If nobody knows it, write ?',
      'Row 6: Mina Patil is written as their own husband or wife.',
      'Row 2: Father is No. 9, but row 10 with that number has no name.',
      'Row 3: Father is Gita Joshi (row 9), who is marked Female.',
      'Row 8: Father is Uma Joshi (row 4), who is marked Female.',
      'Row 9: Mother “Mina Patil” could be row 5 or row 6. Write the number from the No. column instead.',
    ]);
    expect(await issuesOf([[1, 'Hari', 'Joshi', 'Male', 2], [2, 'Ravi', 'Joshi', 'Male', 1], [3, 'Asha', 'Joshi', 'Female', 77]])).toEqual([
      'Row 3: the father of Ravi Joshi cannot be right: it would make the person their own ancestor.',
      'Row 4: Father is No. 77, but nobody has that number.',
    ]);
  });

  it('tells the old website’s workbook apart, and refuses other lists', async () => {
    expect((await readFamilyWorkbook(await workbookBytes([{ name: 'Main', header: MAIN_HEADER, rows: MAIN }]))).kind).toBe('legacy');
    // Any sheet name does, when the columns fit.
    expect((await read(await workbookBytes([{ name: 'Sheet1', header: ['Name', 'Father', 'Age'], rows: [['Asha', 'Hari', 40]] }]))).warnings).toEqual(['Sheet “Sheet1”: the column “Age” is not part of the template and was not read.']);
    for (const header of [['Item', 'Price'], ['Name', 'Phone']]) await expect(readFamilyWorkbook(await workbookBytes([{ name: 'Sheet1', header, rows: [['a', 'b']] }]))).rejects.toThrow(/not laid out like the template/);
  });
});

describe('a tree saved as a spreadsheet', () => {
  it('comes back as the same spreadsheet', async () => {
    const tree = richTree();
    // A date in words only comes back as a note (see the test above).
    for (const e of Object.values(tree.events)) if (e.date?.original?.includes('monsoon')) delete e.date;
    const out = toSheet(tree);
    expect(out.leftOut.photos).toBeGreaterThan(0);
    const bytes = await writeFamilyWorkbook(out.data, new Date(NOW));
    const back = await read(bytes);
    expect(back).toEqual(out.data);
    const { state, report } = importSheet(back, opts());
    expect(report.warnings).toEqual([]);
    const again = toSheet(state);
    expect(again.people).toBe(out.people);
    // The rows can move (the order of branches is that of the records); what each says cannot.
    const flat = (d: SheetData) => d.people.map(({ cells: { no: _no, father, mother, spouse, adoptive, ...c } }) => ({ ...c, rel: [father, mother, spouse, adoptive].map((x) => (x ?? '').split('; ').map((y) => y.replace(/^\d+ ?/, '')).sort()) })).map((x) => JSON.stringify(x)).sort();
    expect(flat(again.data)).toEqual(flat(out.data));
    expect(again.data.links).toEqual(out.data.links);
  });

  it('keeps brothers and sisters in order also when one married within the family', async () => {
    const { state } = await from([
      [1, 'Hari', 'Joshi', 'Male'],
      [2, 'Ravi', 'Joshi', 'Male', 1],
      [3, 'Uma', 'Joshi', 'Female', 1],
      [4, 'Anil', 'Joshi', 'Male', 2, '', 6],
      [5, 'Asha', 'Patil', 'Female', '', 3],
      [6, 'Gita', 'Patil', 'Female', '', 3],
    ]);
    const { data } = toSheet(state);
    const at = (n: string) => data.people.findIndex((r) => r.cells.given === n);
    expect(at('Asha')).toBeLessThan(at('Gita'));
    expect(at('Ravi')).toBeLessThan(at('Uma'));
    expect(data.people.map((r) => r.cells.no)).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('leaves out notes that not everyone may see, and says how much is missing', async () => {
    const { state: s } = await from([[1, 'Hari', 'Joshi', 'Male']]);
    const p = named(s, 'Hari').id;
    s.notes.a = { id: 'a', personId: p, body: 'For everyone', authorUserId: OWNER, createdAt: NOW };
    s.notes.b = { id: 'b', personId: p, body: 'Private', authorUserId: OWNER, createdAt: NOW, audience: 'admins' };
    s.notes.c = { id: 'c', body: 'Wedding\nhttps://drive.google.com/x', authorUserId: OWNER, createdAt: NOW, audience: 'admins' };
    const out = toSheet(s);
    expect(JSON.stringify(out.data.people)).not.toContain('Private');
    expect(out.leftOut).toEqual({ photos: 0, other: 1 });
    expect(out.data.links[0]?.cells).toEqual({ text: 'Wedding', link: 'https://drive.google.com/x', who: 'Only the owner and admins' });
    expect(Object.values(importSheet(out.data, opts()).state.notes).find((n) => !n.personId)).toMatchObject({ body: s.notes.c.body, audience: 'admins' });
  });
});
