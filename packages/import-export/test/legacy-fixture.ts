/**
 * Synthetic legacy workbooks (fictional people), built with exceljs the way
 * the legacy site's sheets were laid out.
 */
import ExcelJS from 'exceljs';
import type { LegacyData } from '../src';
import { TOOLTIP_PLACEHOLDER } from './helpers';

export type SheetSpec = { name: string; header: string[]; rows: Array<Array<ExcelJS.CellValue>> };

export async function workbookBytes(sheets: SheetSpec[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    ws.addRow(s.header);
    for (const r of s.rows) ws.addRow(r);
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

export const MAIN_HEADER = ['person', 'person_full', 'parent', 'tooltip', 'spouse', 'spouse_full', 'notes'];

/** Main sheet rows; spreadsheet row = index + 2. */
export const MAIN: string[][] = [
  /* 2 */ ['Generation_1', 'Generation_1', '', 'Generation_1', '', '', ''],
  /* 3 */ ['Generation_2', 'Generation_2', 'Generation_1', '2', '', '', ''],
  /* 4 */ ['Govind', 'Govind Hari Joshi', 'Generation_2', TOOLTIP_PLACEHOLDER, 'Gangubai', 'Gangubai Govind Joshi', ''],
  /* 5 */ ['Vinayak', 'Vinayak Govind Joshi', 'Govind', 'vinayak@example.org, +91 98220 12345, Pune', 'Kamala', 'Kamala Vinayak Joshi (Kamala Shankar Kale)', ''],
  /* 6 */ ['Shobha', 'Shobha Govind Joshi (Shobha Anil Patil)', 'Govind', 'Mumbai', 'Anil', 'Anil Ramesh Patil', ''],
  /* 7 */ ['Suresh', 'Suresh Vinayak Joshi', 'Vinayak', TOOLTIP_PLACEHOLDER, 'Asha', 'Asha Suresh Joshi', 'Retired teacher'],
  /* 8 */ ['Mahesh', 'Mahesh Vinayak Joshi', 'Vinayak', '', '', '', ''],
  /* 9 */ ['Rahul', 'Rahul Suresh Joshi', 'Suresh', '', '', '', ''],
  /* 10 */ ['Rahul2', 'Rahul Suresh Joshi', 'Asha', 'Bengaluru', '', '', ''],
  /* 11 */ ['Priya', 'Priya Ramesh Kulkarni', '', '', '', '', ''],
  /* 12 */ ['Dilip', 'Dilip Vinu Joshi', 'Vinayak', '3', '', '', ''],
  /* 13 */ ['Ravi', 'Ravi Mohan Kale', 'Hari Kale', '', '', '', ''],
  /* 14 */ ['HariG', 'Late Shri Hari Govind Joshi', 'Govind', '', '', '', ''],
  /* 15 */ ['Neha', 'Neha Suresh Joshi', 'Suresh', '', 'Amit', 'Amit Anil Patil', ''],
  /* 16 */ ['Amit', 'Amit Anil Patil', 'Anil', '', 'Neha', 'Neha Amit Patil', ''],
  /* 17 */ ['', 'Unattached Person', '', 'some text', '', '', ''],
  /* 18 */ ['Mahesh', 'Mahesh Vinayak Joshi', '', 'Nashik', '', '', ''],
];

export const IMAGES: string[][] = [
  /* 2 */ ['Rahul', 'https://images.example.com/rahul.png'],
  /* 3 */ ['Asha', 'https://images.example.com/asha.jpeg'],
  /* 4 */ ['Govind', 'https://images.example.com/govind.jpg?size=large'],
  /* 5 */ ['Govind', 'https://images.example.com/govind.jpg?size=large'],
  /* 6 */ ['Nobody', 'https://images.example.com/nobody.jpg'],
  /* 7 */ ['Kamala', 'https://images.example.com/kamala'],
];

export const LINKS: string[][] = [
  /* 2 */ ['Vinayak', 'https://news.example.com/obituary', 'Obituary in the local paper'],
  /* 3 */ ['Ghost', 'https://example.com/ghost', 'Not a person'],
];

export const GDRIVES: string[][] = [/* 2 */ ['Wedding album 1975', 'https://drive.example.com/folders/abc']];

export function syntheticSheets(): SheetSpec[] {
  return [
    { name: 'Main', header: MAIN_HEADER, rows: MAIN },
    { name: 'images', header: ['person', 'image'], rows: IMAGES },
    { name: 'links', header: ['person', 'link', 'tooltip'], rows: LINKS },
    { name: 'gdrives', header: ['description', 'link'], rows: GDRIVES },
  ];
}

/** The same data without a workbook (rows parsed as parseLegacyWorkbook would). */
export function syntheticData(): LegacyData {
  return {
    main: MAIN.map((r, i) => ({
      row: i + 2,
      person: r[0] as string,
      personFull: r[1] as string,
      parent: r[2] as string,
      tooltip: r[3] as string,
      spouse: r[4] as string,
      spouseFull: r[5] as string,
      ...(r[6] ? { extra: { notes: r[6] } } : {}),
    })),
    images: IMAGES.map((r, i) => ({ row: i + 2, person: r[0] as string, image: r[1] as string })),
    links: LINKS.map((r, i) => ({ row: i + 2, person: r[0] as string, link: r[1] as string, tooltip: r[2] as string })),
    gdrives: GDRIVES.map((r, i) => ({ row: i + 2, description: r[0] as string, link: r[1] as string })),
    warnings: [],
  };
}
