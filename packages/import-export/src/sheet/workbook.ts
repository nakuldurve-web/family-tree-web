/**
 * The family spreadsheet (./columns) as an .xlsx file: writing the template and a tree's copy,
 * and reading either back. Also tells it from the old family website's workbook.
 */
import ExcelJS from 'exceljs';
import { cellText, findSheet, loadWorkbook, readLegacyWorkbook } from '../legacy/workbook';
import { LEGACY_SHEETS } from '../legacy/sheets';
import { ImportError, type LegacyData } from '../types';
import {
  columnFor,
  COUPLE_COLUMNS,
  FULL_NAME,
  LINK_COLUMNS,
  NO,
  PEOPLE_COLUMNS,
  SEX_WORDS,
  SHEETS,
  STATUS_WORDS,
  WHO_WORDS,
  YES,
  type ColumnDef,
  type SheetData,
  type SheetRow,
} from './columns';

export type FamilyWorkbook = { kind: 'legacy'; data: LegacyData } | { kind: 'sheet'; data: SheetData };

// ───────────── reading ─────────────

function readRows<K extends string>(ws: ExcelJS.Worksheet, defs: ReadonlyArray<ColumnDef<K>>, warnings: string[]): { rows: Array<SheetRow<K>>; found: Set<K> } {
  const cols = new Map<number, K>();
  const found = new Set<K>();
  const unknown: Array<[number, string]> = [];
  ws.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => {
    const header = cellText(cell.value, false, () => undefined).trim();
    if (!header) return;
    const key = columnFor(defs, header);
    if (key === undefined) unknown.push([col, header]);
    else if (found.has(key)) warnings.push(`Sheet “${ws.name}”: “${header}” is there twice; the first one was used.`);
    else {
      cols.set(col, key);
      found.add(key);
    }
  });
  const rows: Array<SheetRow<K>> = [];
  const ignored = new Set<string>();
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const cells: Partial<Record<K, string>> = {};
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const key = cols.get(col);
      const text = cellText(cell.value, key === 'link', (e) => warnings.push(`Sheet “${ws.name}”, row ${n}: ${e} in a cell was read as empty.`))
        .replace(/\u00a0/g, ' ')
        .trim();
      if (!text) return;
      if (key !== undefined) cells[key] = text;
      else for (const [c, header] of unknown) if (c === col) ignored.add(header);
    });
    if (Object.keys(cells).length) rows.push({ row: n, cells });
  });
  for (const header of ignored) warnings.push(`Sheet “${ws.name}”: the column “${header}” is not part of the template and was not read.`);
  return { rows, found };
}

/** Throws ImportError when it is neither the family spreadsheet nor the old website's workbook. */
export async function readFamilyWorkbook(bytes: Uint8Array): Promise<FamilyWorkbook> {
  const wb = await loadWorkbook(bytes);
  if (!findSheet(wb, SHEETS.people) && findSheet(wb, LEGACY_SHEETS.main)) return { kind: 'legacy', data: readLegacyWorkbook(wb) };
  const warnings: string[] = [];
  const defs = [...PEOPLE_COLUMNS, FULL_NAME];
  // A family's own list may be on a sheet of any name: the first one with a column for names.
  const named = findSheet(wb, SHEETS.people);
  const others = wb.worksheets.filter((w) => ![SHEETS.help, SHEETS.example, SHEETS.couples, SHEETS.links].some((x) => x.toLowerCase() === w.name.trim().toLowerCase()));
  for (const ws of named ? [named] : others) {
    const w: string[] = [];
    const { rows, found } = readRows(ws, defs, w);
    if (!found.has('given') && !found.has('full')) continue;
    // A list of names without anyone's parents is not a family tree yet.
    if (!named && !found.has('father') && !found.has('mother') && !found.has('spouse')) continue;
    warnings.push(...w);
    const couples = findSheet(wb, SHEETS.couples);
    const links = findSheet(wb, SHEETS.links);
    return {
      kind: 'sheet',
      data: { people: rows, couples: couples ? readRows(couples, COUPLE_COLUMNS, warnings).rows : [], links: links ? readRows(links, LINK_COLUMNS, warnings).rows : [], warnings },
    };
  }
  throw new ImportError(`This spreadsheet is not laid out like the template: it needs a sheet “${SHEETS.people}” whose first row has “First name”, “Father” and “Mother”.`);
}

// ───────────── writing ─────────────

const DARK = 'FF7A4100';
const LIGHT = 'FFFFE4C9';
const PALE = 'FFF5EFE9';
const BOLD = { name: 'Calibri', size: 11, bold: true };
/** Rows of the template that come numbered and with lists to choose from. */
const TEMPLATE_ROWS = 300;

const HELP: ReadonlyArray<readonly [string, string?]> = [
  ['How to fill in this spreadsheet'],
  ['1. One row for each person', 'Use the sheet “People” (the tabs are at the bottom). Write everyone once, also those who have died and those who married into the family.'],
  ['2. Give everyone a number', 'The first column is for the numbers. Each person has a number of their own; someone added below gets the next free one.'],
  ['3. Father, Mother, Husband or wife', 'Write that person’s number, for example 1. The full name works too, if only one person has it. If someone has married twice, write both numbers with a semicolon between them: 4; 9'],
  ['4. Brothers and sisters', 'Write them one below the other, the eldest first.'],
  ['5. Male or female, Living', 'Choose from the list in the cell. Leave the cell empty if you do not know.'],
  ['6. Dates', 'Write 14 March 1950, 14/3/1950 (the day first), March 1950 or only 1950. “about 1950” is fine too.'],
  ['7. Names', '“First name” is what the tree shows largest. The middle name is usually the father’s or the husband’s first name. If nobody knows a name, write ?'],
  ['8. The lighter columns', 'You can leave them empty: they are for a name before marriage, a town, a phone number, notes and names in Marathi or Hindi letters.'],
  ['Couples (optional)', 'Only for wedding dates, and for couples who are divorced or separated.'],
  ['Links and notes (optional)', 'For photo albums on Google Drive and notes for the whole family.'],
  ['When it is ready', 'Save it as an Excel file (.xlsx). In Google Sheets: File, Download, Microsoft Excel. In the family tree website, create a family tree and tap “Import a family file”. The website tells you if something does not fit, before anything is saved.'],
  ['Please keep the first row', 'It has the names of the columns. The order of the columns does not matter.'],
];

/** A fictional family for the template. */
const EXAMPLE: ReadonlyArray<Record<string, string>> = [
  { no: '1', given: 'Govind', middle: 'Hari', surname: 'Kulkarni', sex: 'Male', spouse: '2', living: NO, born: 'about 1928', died: '12 June 1996' },
  { no: '2', given: 'Kamala', middle: 'Govind', surname: 'Kulkarni', sex: 'Female', spouse: '1', living: NO, born: '1934', died: '2011', maidenSurname: 'Joshi' },
  { no: '3', given: 'Suresh', middle: 'Govind', surname: 'Kulkarni', sex: 'Male', father: '1', mother: '2', spouse: '4', living: YES, born: '14 March 1955', livesIn: 'Pune' },
  { no: '4', given: 'Meera', middle: 'Suresh', surname: 'Kulkarni', sex: 'Female', spouse: '3', living: YES, born: '1960', livesIn: 'Pune', maidenSurname: 'Patil' },
  { no: '5', given: 'Sunita', middle: 'Anil', surname: 'Deshpande', sex: 'Female', father: '1', mother: '2', spouse: '6', living: YES, born: '3/11/1958', livesIn: 'Nashik', maidenSurname: 'Kulkarni' },
  { no: '6', given: 'Anil', middle: 'Ramesh', surname: 'Deshpande', sex: 'Male', spouse: '5', living: YES, livesIn: 'Nashik' },
  { no: '7', given: 'Rahul', middle: 'Suresh', surname: 'Kulkarni', sex: 'Male', father: '3', mother: '4', living: YES, born: '1986', nickname: 'Raju', livesIn: 'Bengaluru' },
  { no: '8', given: 'Neha', middle: 'Suresh', surname: 'Kulkarni', sex: 'Female', father: '3', mother: '4', living: YES, born: '1990' },
];

type Validations = { add(range: string, v: ExcelJS.DataValidation): void };

function addTable<K extends string>(wb: ExcelJS.Workbook, name: string, defs: ReadonlyArray<ColumnDef<K>>, rows: ReadonlyArray<Partial<Record<K, string>>>, lists: Partial<Record<K, readonly string[]>>, listRows: number, numbered: ReadonlySet<K>): void {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', xSplit: name === SHEETS.links || name === SHEETS.couples ? 0 : 2, ySplit: 1 }] });
  ws.columns = defs.map((d) => ({ key: d.key, header: d.header, width: d.width, style: { numFmt: '@', alignment: { vertical: 'top', wrapText: d.width > 30 } } }));
  const head = ws.getRow(1);
  head.height = 22;
  defs.forEach((d, i) => {
    const c = head.getCell(i + 1);
    c.font = { ...BOLD, color: { argb: d.main ? 'FFFFFFFF' : DARK } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: d.main ? DARK : LIGHT } };
    c.alignment = { vertical: 'middle' };
  });
  for (const cells of rows) {
    const row = ws.addRow(Object.fromEntries(defs.map((d) => [d.key, cells[d.key] === undefined ? null : numbered.has(d.key) ? Number(cells[d.key]) : cells[d.key]])));
    for (const d of defs) if (numbered.has(d.key)) {
      const c = row.getCell(d.key);
      c.numFmt = '0';
      c.alignment = { vertical: 'top', horizontal: 'center' };
    }
  }
  const validations = (ws as unknown as { dataValidations: Validations }).dataValidations;
  defs.forEach((d, i) => {
    const words = lists[d.key];
    if (!words) return;
    const col = ws.getColumn(i + 1).letter;
    validations.add(`${col}2:${col}${Math.max(2, listRows + 1)}`, { type: 'list', allowBlank: true, formulae: [`"${words.join(',')}"`], showErrorMessage: true, errorStyle: 'warning', errorTitle: d.header, error: `Please choose: ${words.join(', ')}` });
  });
}

/**
 * The .xlsx of a tree's copy, or with `null` the empty template (numbered rows, and a sheet
 * with an example family). `now` is the file's date.
 */
export async function writeFamilyWorkbook(data: SheetData | null, now: Date): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.created = now;
  wb.modified = now;
  const help = wb.addWorksheet(SHEETS.help);
  help.columns = [{ width: 34 }, { width: 100 }];
  const example: typeof HELP = data ? [] : [['Example', 'The last sheet shows a finished family. Nothing on it is imported.']];
  for (const [a, b] of [...HELP, ...example]) {
    const row = help.addRow(b === undefined ? [a] : [a, b]);
    row.getCell(1).font = b === undefined ? { ...BOLD, size: 16, color: { argb: DARK } } : BOLD;
    row.alignment = { vertical: 'top', wrapText: b !== undefined };
    if (b !== undefined) row.height = b.length > 260 ? 48 : b.length > 105 ? 32 : 18;
    if (b !== undefined) row.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALE } };
  }
  const lists = { sex: SEX_WORDS, living: [YES, NO] };
  const people = data ? data.people.map((r) => r.cells) : Array.from({ length: TEMPLATE_ROWS }, (_, i) => ({ no: String(i + 1) }));
  const no = new Set(['no'] as const);
  // Some room below for people added in the spreadsheet.
  addTable(wb, SHEETS.people, PEOPLE_COLUMNS, people, lists, people.length + (data ? 200 : 0), no);
  const couples = data?.couples.map((r) => r.cells) ?? [];
  addTable(wb, SHEETS.couples, COUPLE_COLUMNS, couples, { status: STATUS_WORDS }, couples.length + 100, new Set());
  const links = data?.links.map((r) => r.cells) ?? [];
  addTable(wb, SHEETS.links, LINK_COLUMNS, links, { who: WHO_WORDS }, links.length + 50, new Set());
  if (!data) addTable(wb, SHEETS.example, PEOPLE_COLUMNS, EXAMPLE, {}, 0, no);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
