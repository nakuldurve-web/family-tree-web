import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { writeFamilyWorkbook } from '@ft/import-export';
import { parseImportFile } from '../src/import/parse';

const file = readFileSync(new URL('../public/family-tree-template.xlsx', import.meta.url));
const ctx = { owner: 'u-new', now: Date.UTC(2026, 11, 1), treeName: 'New' };

async function cells(bytes: Uint8Array): Promise<unknown> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(new Uint8Array(bytes).buffer as ArrayBuffer);
  return wb.worksheets.map((ws) => [ws.name, ws.getSheetValues()]);
}

describe('the downloadable template', () => {
  it('is up to date (run `pnpm template` in apps/web)', async () => {
    expect(await cells(file)).toEqual(await cells(await writeFamilyWorkbook(null, new Date())));
  });

  it('says that nobody is in it when it is imported empty, and what to correct when it is filled in wrongly', async () => {
    await expect(parseImportFile({ name: 'family-tree-template.xlsx', data: new Blob([file]) }, ctx)).rejects.toMatchObject({ code: 'no-people' });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(new Uint8Array(file).buffer as ArrayBuffer);
    const people = wb.getWorksheet('People')!;
    people.getCell('B2').value = 'Asha';
    people.getCell('F2').value = '7';
    const save = async () => new Blob([(await wb.xlsx.writeBuffer()) as ArrayBuffer]);
    await expect(parseImportFile({ name: 'ours.xlsx', data: await save() }, ctx)).rejects.toMatchObject({ code: 'sheet', issues: ['Row 2: Father is No. 7, but row 8 with that number has no name.'] });
    people.getCell('B8').value = 'Govind';
    expect(await parseImportFile({ name: 'ours.xlsx', data: await save() }, ctx)).toMatchObject({ source: 'spreadsheet', counts: { persons: 2, parentLinks: 1 }, warnings: [] });
  });
});
