/**
 * The import flow's parse-and-prepare step (src/import/parse.ts), run on
 * fictional files: a generated legacy workbook, small GEDCOM files and a JSON
 * backup round trip. Also the eligibility rule and the user-facing problems.
 */
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { ImportTreeRequestSchema } from '@ft/api-contract';
import { emptyTree, type TreeState } from '@ft/core';
import { exportJson, importGedcom } from '@ft/import-export/portable';
import { decodeText, detectSource, parseImportFile } from '../src/import/parse';
import { importBlocker } from '../src/import/eligibility';
import { ImportProblem } from '../src/import/types';
import { problemOf } from '../src/import/ImportDialog';
import { ApiError } from '../src/api/client';

const OWNER = 'u-importer';
const NOW = Date.UTC(2026, 11, 1);
const ctx = { owner: OWNER, now: NOW, treeName: 'Fictional Joshi family' };
const enc = (s: string) => new TextEncoder().encode(s);

/** A workbook laid out like the old family site's (sheets Main, images, links, gdrives), fictional people. */
async function legacyWorkbook(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const main = wb.addWorksheet('Main');
  main.addRow(['person', 'person_full', 'parent', 'tooltip', 'spouse', 'spouse_full']);
  main.addRow(['Generation_1', 'Generation_1', '', 'Generation_1', '', '']);
  main.addRow(['Govind', 'Govind Hari Joshi', 'Generation_1', '', 'Gangubai', 'Gangubai Govind Joshi']);
  main.addRow(['Vinayak', 'Vinayak Govind Joshi', 'Govind', 'Pune', 'Kamala', 'Kamala Vinayak Joshi']);
  main.addRow(['Shobha', 'Shobha Govind Joshi', 'Govind', 'Mumbai', '', '']);
  main.addRow(['Suresh', 'Suresh Vinayak Joshi', 'Vinayak', '', 'Asha', 'Asha Suresh Joshi']);
  main.addRow(['Mahesh', 'Mahesh Vinayak Joshi', 'Vinayak', '', '', '']);
  const images = wb.addWorksheet('images');
  images.addRow(['person', 'image']);
  images.addRow(['Govind', 'https://images.example.com/govind.jpg']);
  images.addRow(['Suresh', 'https://images.example.com/suresh.png']);
  const links = wb.addWorksheet('links');
  links.addRow(['person', 'link', 'tooltip']);
  const gd = wb.addWorksheet('gdrives');
  gd.addRow(['description', 'link']);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

const GEDCOM = [
  '0 HEAD',
  '1 GEDC',
  '2 VERS 5.5.1',
  '1 CHAR UTF-8',
  '0 @I1@ INDI',
  '1 NAME Anil /Fictionalkar/',
  '1 SEX M',
  '1 BIRT',
  '2 DATE 12 MAR 1950',
  '2 PLAC Pune, Maharashtra, India',
  '1 OBJE',
  '2 FILE photos/anil.jpg',
  '0 @I2@ INDI',
  '1 NAME Meena /Fictionalkar/',
  '1 SEX F',
  '0 @I3@ INDI',
  '1 NAME Kiran /Fictionalkar/',
  '1 SEX M',
  '1 SOUR @S1@',
  '0 @F1@ FAM',
  '1 HUSB @I1@',
  '1 WIFE @I2@',
  '1 CHIL @I3@',
  '1 MARR',
  '2 DATE 1975',
  '0 @S1@ SOUR',
  '1 TITL A fictional register',
  '0 TRLR',
  '',
].join('\r\n');

function backupState(): TreeState {
  const { state } = importGedcom(GEDCOM, { owner: 'u-old-owner', now: NOW, treeName: 'Old' });
  const s = structuredClone(state);
  const pid = Object.keys(s.persons)[0] as string;
  s.media.m1 = { id: 'm1', kind: 'photo', storageKey: 'trees/t-old/media/m1', mime: 'image/jpeg', bytes: 100, personIds: [pid], uploadedBy: 'u-old-owner', createdAt: NOW };
  s.persons.gone = { id: 'gone', sex: 'male', living: 'deceased', createdBy: 'u-old-owner', createdAt: NOW, deletedAt: NOW };
  s.names.gonename = { id: 'gonename', personId: 'gone', kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: 'Gone' }], primary: true, deletedAt: NOW };
  s.notes.n1 = { id: 'n1', personId: pid, body: 'A fictional note.', authorUserId: 'u-someone', createdAt: NOW };
  return s;
}

function expectSendable(parsed: { source: string; records: unknown }) {
  const r = ImportTreeRequestSchema.safeParse({ source: parsed.source, records: parsed.records });
  expect(r.success, r.success ? '' : JSON.stringify(r.error.issues.slice(0, 3))).toBe(true);
}

describe('parseImportFile', () => {
  it('reads the old family website spreadsheet, drops its photos and makes the importer the author', async () => {
    const parsed = await parseImportFile({ name: 'data.xlsx', data: new Blob([await legacyWorkbook() as BlobPart]) }, ctx);
    expect(parsed.source).toBe('legacy-xlsx');
    // Govind, Gangubai, Vinayak, Kamala, Shobha, Suresh, Asha, Mahesh (the Generation_1 placeholder is dropped).
    expect(parsed.counts.persons).toBe(8);
    expect(parsed.counts.unions).toBe(3);
    expect(parsed.counts.parentLinks).toBeGreaterThanOrEqual(4);
    expect(parsed.skipped.media).toBe(2);
    expect(parsed.records).not.toHaveProperty('media');
    expect(parsed.records.persons.every((p) => p.createdBy === OWNER && p.claimedBy === undefined)).toBe(true);
    expect(parsed.records.notes.every((n) => n.authorUserId === OWNER)).toBe(true);
    expect(parsed.warnings.length).toBeGreaterThan(0);
    expect(parsed.report.sexGuessed).toBeGreaterThan(0);
    expect(parsed.bodyBytes).toBeGreaterThan(100);
    expectSendable(parsed);
  });

  it('reads a GEDCOM file (CRLF, a photo, a source) into sendable records', async () => {
    const parsed = await parseImportFile({ name: 'family.ged', data: new Blob([enc(GEDCOM) as BlobPart]) }, ctx);
    expect(parsed.source).toBe('gedcom');
    expect(parsed.counts).toMatchObject({ persons: 3, unions: 1, parentLinks: 2, places: 1 });
    expect(parsed.counts.events).toBeGreaterThanOrEqual(2);
    expect(parsed.skipped.media).toBe(0); // GEDCOM media objects become notes
    expect(parsed.warnings.some((w) => /SOUR|source/i.test(w))).toBe(true);
    expect(parsed.records.persons.every((p) => p.createdBy === OWNER)).toBe(true);
    expectSendable(parsed);
  });

  it('reads GEDCOM files in UTF-16 and in Windows-1252', async () => {
    const accented = GEDCOM.replace('Meena', 'Méena').replace('CHAR UTF-8', 'CHAR ANSI');
    const latin1 = Uint8Array.from([...accented].map((c) => c.charCodeAt(0)));
    const a = await parseImportFile({ name: 'old.GED', data: new Blob([latin1 as BlobPart]) }, ctx);
    expect(a.records.names.some((n) => n.parts.some((p) => p.value === 'Méena'))).toBe(true);
    const u16 = new Uint8Array(2 + accented.length * 2);
    u16.set([0xff, 0xfe]);
    for (let i = 0; i < accented.length; i++) {
      u16[2 + i * 2] = accented.charCodeAt(i) & 0xff;
      u16[3 + i * 2] = accented.charCodeAt(i) >> 8;
    }
    const b = await parseImportFile({ name: 'wide.ged', data: new Blob([u16 as BlobPart]) }, ctx);
    expect(b.counts.persons).toBe(3);
    expect(decodeText(enc('\uFEFFhello'))).toBe('hello'); // the UTF-8 byte-order mark is dropped
  });

  it('reads a JSON backup of this app: media, deleted records and old authors are left behind', async () => {
    const parsed = await parseImportFile({ name: 'Old-family.json', data: new Blob([enc(exportJson(backupState(), NOW)) as BlobPart]) }, ctx);
    expect(parsed.source).toBe('ft-json');
    expect(parsed.counts.persons).toBe(3);
    expect(parsed.skipped.media).toBe(1);
    expect(parsed.skipped.deleted).toBe(2);
    expect(parsed.records.persons.find((p) => p.id === 'gone')).toBeUndefined();
    expect(parsed.records.persons.every((p) => p.createdBy === OWNER)).toBe(true);
    expect(parsed.records.notes.find((n) => n.id === 'n1')?.authorUserId).toBe(OWNER);
    expect(parsed.warnings).toEqual([]);
    expectSendable(parsed);
  });

  it('recognises files by their content when the name says nothing', () => {
    expect(detectSource('download', enc('0 HEAD\n1 GEDC'))).toBe('gedcom');
    expect(detectSource('download', enc('  {"format":"ft-tree"}'))).toBe('ft-json');
    expect(detectSource('download', Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2]))).toBe('xlsx');
    expect(detectSource('family.xls', Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0]))).toBe('xls');
    expect(detectSource('notes.txt', enc('hello'))).toBeNull();
  });

  it('explains files it cannot import', async () => {
    const fail = async (name: string, bytes: Uint8Array) => {
      try {
        await parseImportFile({ name, data: new Blob([bytes as BlobPart]) }, ctx);
      } catch (err) {
        expect(err).toBeInstanceOf(ImportProblem);
        return err as ImportProblem;
      }
      throw new Error('expected a problem');
    };
    expect((await fail('notes.txt', enc('hello'))).code).toBe('unsupported');
    expect((await fail('family.xls', Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).code).toBe('xls');
    expect((await fail('family.ged', new Uint8Array())).code).toBe('empty');
    expect((await fail('broken.xlsx', Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 9, 9, 9, 9]))).code).toBe('unreadable');
    const notOurs = await fail('other.json', enc('{"format":"something-else"}'));
    expect(notOurs.code).toBe('unreadable');
    expect(notOurs.message).toMatch(/not a family-tree backup/);
    expect((await fail('empty.ged', enc('0 HEAD\n1 GEDC\n2 VERS 5.5.1\n0 TRLR\n'))).code).toBe('no-people');
    // A workbook that is neither the template nor the old site's.
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Sheet1').addRow(['a', 'b']);
    const other = await fail('budget.xlsx', new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer));
    expect(other.code).toBe('unreadable');
    expect(other.message).toMatch(/not laid out like the template/);
  });
});

describe('import eligibility and messages', () => {
  it('is offered to the owner of an empty tree only', () => {
    const s = emptyTree({ name: 'x', packs: ['india'], defaultVariant: 'india/mr' }, OWNER, NOW, 'Asha');
    expect(importBlocker(s, 'owner')).toBeNull();
    expect(importBlocker(s, 'admin')).toBe('not-owner');
    expect(importBlocker(s, null)).toBe('not-owner');
    const withDeleted = { ...s, persons: { p: { id: 'p', sex: 'male' as const, living: 'living' as const, createdBy: OWNER, createdAt: NOW, deletedAt: NOW } } };
    expect(importBlocker(withDeleted, 'owner')).toBe('not-empty');
    expect(importBlocker({ ...s, places: { pl: { id: 'pl', name: 'Somewhere' } } }, 'owner')).toBe('not-empty');
  });

  it('turns problems and server refusals into messages', () => {
    expect(problemOf(new ImportProblem('xls', 'x')).message).toMatch(/save it as \.xlsx/);
    expect(problemOf(new ImportProblem('too-large', '20000000 bytes')).message).toMatch(/20 MB of records; the limit is 16 MB/);
    const issues = problemOf(new ImportProblem('unreadable', 'The file is not valid JSON', ['a', 'b']));
    expect(issues).toMatchObject({ issues: ['a', 'b'] });
    expect(problemOf(new ApiError('conflict', 'x', 409)).message).toMatch(/already has people/);
    const v = problemOf(new ApiError('validation-failed', 'x', 422, undefined, [{ path: ['records'], message: 'missing-ref: parentLink l1 …' }]));
    expect(v.issues).toEqual(['missing-ref: parentLink l1 …']);
  });
});
