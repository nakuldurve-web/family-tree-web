/**
 * Reads the legacy family site's workbook (data.xlsx, or the D1 export
 * data_export.xlsx, same layout):
 *   Main    person, person_full, parent, tooltip, spouse, spouse_full
 *   images  person, image
 *   links   person, link, tooltip (the D1 export calls it "description")
 *   gdrives description, link
 * Headers are matched case-insensitively; columns the importer does not know
 * are kept (LegacyMainRow.extra) so nothing is lost. Only Main is required.
 */
import ExcelJS from 'exceljs';
import { ImportError, type LegacyData, type LegacyGdriveRow, type LegacyImageRow, type LegacyLinkRow, type LegacyMainRow } from '../types';

import { LEGACY_SHEETS } from './sheets';

export { LEGACY_SHEETS };

const MAIN_COLUMNS = ['person', 'person_full', 'parent', 'tooltip', 'spouse', 'spouse_full'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Text of a cell value of any exceljs type; for hyperlinks, the link target when `preferLink`. */
export function cellText(v: ExcelJS.CellValue, preferLink: boolean, onError: (e: string) => void): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  if (isObj(v)) {
    if ('richText' in v && Array.isArray(v.richText)) return v.richText.map((r: { text?: unknown }) => (typeof r.text === 'string' ? r.text : '')).join('');
    if ('hyperlink' in v) {
      const link = typeof v.hyperlink === 'string' ? v.hyperlink : '';
      const text = 'text' in v ? cellText(v.text as ExcelJS.CellValue, false, onError) : '';
      return preferLink ? link || text : text || link;
    }
    if ('error' in v) {
      onError(String(v.error));
      return '';
    }
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue, preferLink, onError);
    if ('formula' in v || 'sharedFormula' in v) return '';
  }
  return String(v);
}

interface SheetRows {
  header: Map<string, number>;
  rows: Array<{ row: number; get(col: string): string; extra(): Record<string, string> }>;
}

function readSheet(ws: ExcelJS.Worksheet, linkColumns: readonly string[], warnings: string[], known?: readonly string[]): SheetRows {
  const header = new Map<string, number>();
  const headerNames = new Map<number, string>();
  ws.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => {
    const name = cellText(cell.value, false, () => undefined).trim();
    if (!name) return;
    const key = name.toLowerCase();
    if (header.has(key)) warnings.push(`sheet "${ws.name}": duplicate column "${name}"; the first one was used`);
    else header.set(key, col);
    headerNames.set(col, name);
    if (known && !known.includes(key)) warnings.push(`sheet "${ws.name}": column "${name}" is not imported`);
  });
  const rows: SheetRows['rows'] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const values = new Map<number, string>();
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const name = headerNames.get(col)?.toLowerCase() ?? '';
      const text = cellText(cell.value, linkColumns.includes(name), (e) => warnings.push(`sheet "${ws.name}" row ${rowNumber}: error value ${e} in a cell was read as empty`));
      values.set(col, text.replace(/\u00a0/g, ' ').trim());
    });
    if ([...values.values()].every((v) => v === '')) return;
    rows.push({
      row: rowNumber,
      get: (col) => {
        const c = header.get(col);
        return c === undefined ? '' : (values.get(c) ?? '');
      },
      extra: () => {
        const out: Record<string, string> = {};
        for (const [c, v] of values) {
          const name = headerNames.get(c);
          if (v === '') continue;
          if (name === undefined) out[`column ${c}`] = v;
          else if (!(MAIN_COLUMNS as readonly string[]).includes(name.toLowerCase())) out[name] = v;
        }
        return out;
      },
    });
  });
  return { header, rows };
}

export function findSheet(wb: ExcelJS.Workbook, name: string): ExcelJS.Worksheet | undefined {
  return wb.worksheets.find((w) => w.name.trim().toLowerCase() === name.toLowerCase());
}

export async function loadWorkbook(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  if (!(bytes instanceof Uint8Array)) throw new ImportError('The workbook must be given as bytes (Uint8Array).');
  const wb = new ExcelJS.Workbook();
  try {
    // exceljs types its input as its own Buffer interface (an ArrayBuffer); pass an exact copy of the bytes.
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await wb.xlsx.load(buf);
  } catch (e) {
    throw new ImportError(`The file is not a readable .xlsx workbook: ${e instanceof Error ? e.message : String(e)}`);
  }
  return wb;
}

export async function parseLegacyWorkbook(bytes: Uint8Array): Promise<LegacyData> {
  return readLegacyWorkbook(await loadWorkbook(bytes));
}

export function readLegacyWorkbook(wb: ExcelJS.Workbook): LegacyData {
  const warnings: string[] = [];
  const data: LegacyData = { main: [], images: [], links: [], gdrives: [], warnings };

  const main = findSheet(wb, LEGACY_SHEETS.main);
  if (!main) throw new ImportError(`The workbook has no "${LEGACY_SHEETS.main}" sheet (sheets: ${wb.worksheets.map((w) => w.name).join(', ') || 'none'}).`);
  const m = readSheet(main, [], warnings);
  if (!m.header.has('person')) throw new ImportError(`The "${LEGACY_SHEETS.main}" sheet has no "person" column.`);
  for (const col of MAIN_COLUMNS) if (!m.header.has(col)) warnings.push(`sheet "${main.name}": no "${col}" column; read as empty`);
  for (const r of m.rows) {
    const row: LegacyMainRow = {
      row: r.row,
      person: r.get('person'),
      personFull: r.get('person_full'),
      parent: r.get('parent'),
      tooltip: r.get('tooltip'),
      spouse: r.get('spouse'),
      spouseFull: r.get('spouse_full'),
    };
    const extra = r.extra();
    if (Object.keys(extra).length) row.extra = extra;
    data.main.push(row);
  }

  const images = findSheet(wb, LEGACY_SHEETS.images);
  if (!images) warnings.push(`the workbook has no "${LEGACY_SHEETS.images}" sheet`);
  else {
    const s = readSheet(images, ['image'], warnings, ['person', 'image']);
    for (const r of s.rows) {
      const row: LegacyImageRow = { row: r.row, person: r.get('person'), image: r.get('image') };
      data.images.push(row);
    }
  }

  const links = findSheet(wb, LEGACY_SHEETS.links);
  if (!links) warnings.push(`the workbook has no "${LEGACY_SHEETS.links}" sheet`);
  else {
    const s = readSheet(links, ['link'], warnings, ['person', 'link', 'tooltip', 'description']);
    const textCol = s.header.has('tooltip') ? 'tooltip' : 'description';
    for (const r of s.rows) {
      const row: LegacyLinkRow = { row: r.row, person: r.get('person'), link: r.get('link'), tooltip: r.get(textCol) };
      data.links.push(row);
    }
  }

  const gdrives = findSheet(wb, LEGACY_SHEETS.gdrives);
  if (!gdrives) warnings.push(`the workbook has no "${LEGACY_SHEETS.gdrives}" sheet`);
  else {
    const s = readSheet(gdrives, ['link'], warnings, ['description', 'link']);
    for (const r of s.rows) {
      const row: LegacyGdriveRow = { row: r.row, description: r.get('description'), link: r.get('link') };
      data.gdrives.push(row);
    }
  }
  return data;
}
