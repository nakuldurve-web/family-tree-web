/** The tree as the family spreadsheet (.xlsx), from the server's export of it. */
import { importJson, toSheet, type SheetExport } from '@ft/import-export/portable';
import { api } from '../api/client';

export interface Spreadsheet {
  file: Blob;
  people: number;
  leftOut: SheetExport['leftOut'];
}

export async function makeSpreadsheet(treeId: string, signal: AbortSignal): Promise<Spreadsheet> {
  const res = await api.file('exportTree', { params: { id: treeId }, query: { format: 'json' }, signal });
  const { data, people, leftOut } = toSheet(importJson(await res.text()));
  const { writeFamilyWorkbook } = await import('../import/workbook');
  const bytes = await writeFamilyWorkbook(data, new Date());
  signal.throwIfAborted();
  return { file: new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), people, leftOut };
}
