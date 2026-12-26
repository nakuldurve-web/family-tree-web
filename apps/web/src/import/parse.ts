/**
 * Converts a family file into the records of an import, in the browser (the
 * server never sees the file). Loaded on demand (`import('./parse')`) so the
 * importers stay out of the main bundle; the Excel reader (exceljs, about a
 * megabyte) is a further chunk, loaded only for a spreadsheet.
 *
 * Supported:
 * - the family spreadsheet (.xlsx; the template, a tree saved as a spreadsheet, or a family's
 *   own list with the same columns: importSheet);
 * - the old family website's spreadsheet (.xlsx; parseLegacyWorkbook and
 *   importLegacy, Marathi naming rules: that site was one Marathi family's);
 * - GEDCOM 5.5.1 and 7 (.ged / .gedcom), as Ancestry, MyHeritage,
 *   FamilySearch and other family tree programs export it;
 * - this app's own backup (backup/format.ts): the .zip with its photos, or the .json alone.
 *
 * Nothing here logs: the file holds personal data.
 */
import { MAX_IMPORT_BODY_BYTES, type ImportSource } from '@ft/api-contract';
import type { TreeState, UserId } from '@ft/core';
import { externalPhotos, ImportError, importGedcom, importJson, importLegacy, importSheet, SheetError, toImportRecords, type ExternalPhoto, type ImportReport } from '@ft/import-export/portable';
import { backupPhotos, openBackup, ownTerms, storedMedia, type BackupPhoto } from '../backup/format';
import { readZip, ZipError } from '../backup/zip';
import { ImportProblem, type ParsedImport } from './types';

/** Files larger than this are refused before they are read (a family file is far smaller). */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;

/** A picked file (a File is one with its name). */
export interface ImportFile {
  name: string;
  data: Blob;
}

export interface ParseContext {
  /** The importing user: the author of every record. */
  owner: UserId;
  now: number;
  /** The tree's name (the importers want one; the tree keeps its own anyway). */
  treeName: string;
}

const lower = (s: string): string => s.toLowerCase();

/** The kind of file, from its name and first bytes; null when it is none of the supported ones. */
export function detectSource(name: string, bytes: Uint8Array): 'xlsx' | 'xls' | 'zip' | 'gedcom' | 'ft-json' | null {
  const n = lower(name);
  const zip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  const ole = bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  if (zip && n.endsWith('.zip')) return 'zip';
  if (zip && (n.endsWith('.xlsx') || !/\.(ged|gedcom|json)$/.test(n))) return 'xlsx';
  if (ole || n.endsWith('.xls')) return 'xls';
  if (n.endsWith('.ged') || n.endsWith('.gedcom')) return 'gedcom';
  if (n.endsWith('.json')) return 'ft-json';
  const head = decodeText(bytes.subarray(0, 512)).replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('{')) return 'ft-json';
  if (/^0\s+HEAD\b/.test(head)) return 'gedcom';
  return null;
}

/**
 * Text of a file: UTF-8 or UTF-16 by byte-order mark, otherwise UTF-8 when it
 * decodes cleanly, otherwise Windows-1252 (older GEDCOM files; the GEDCOM
 * importer warns when the file declares another character set).
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function reportFacts(report: ImportReport | null): ParsedImport['report'] {
  if (!report) return { merged: 0, sexGuessed: 0, sexUnknown: 0 };
  return { merged: report.merges.length, sexGuessed: report.inferredSexes.length, sexUnknown: report.unknownSexes.length };
}

function rethrow(err: unknown): never {
  if (err instanceof ImportProblem) throw err;
  if (err instanceof SheetError) throw new ImportProblem('sheet', err.message, err.issues);
  if (err instanceof ImportError) {
    // The first line is the summary; the issues follow in `issues`.
    throw new ImportProblem('unreadable', err.message.split('\n')[0] ?? err.message, err.issues);
  }
  if (err instanceof ZipError) throw new ImportProblem('damaged-zip', err.message);
  throw new ImportProblem('unreadable', err instanceof Error ? err.message : String(err));
}

/** Reads and converts a family file into a tree state (no limits on what it holds). Throws ImportProblem. */
async function readState(file: ImportFile, ctx: ParseContext): Promise<{ source: ImportSource; state: TreeState; report: ImportReport | null; backup: BackupPhoto[] }> {
  if (file.data.size === 0) throw new ImportProblem('empty', 'empty file');
  const head = new Uint8Array(await file.data.slice(0, 512).arrayBuffer());
  const source = detectSource(file.name, head);
  if (source === 'zip') {
    // Only the family is read now; the photos stay in the file until they are added.
    try {
      const { json, files } = await openBackup(await readZip(file.data));
      const state = importJson(decodeText(json));
      return { source: 'ft-json', state, report: null, backup: backupPhotos(state, files) };
    } catch (err) {
      rethrow(err);
    }
  }
  if (file.data.size > MAX_FILE_BYTES) throw new ImportProblem('file-too-large', 'file too large');
  if (source === 'xls') throw new ImportProblem('xls', 'old Excel format');
  if (source === null) throw new ImportProblem('unsupported', 'unsupported file');

  const bytes = new Uint8Array(await file.data.arrayBuffer());
  try {
    const base = { owner: ctx.owner, now: ctx.now, treeName: ctx.treeName || 'Family tree' };
    if (source === 'xlsx') {
      const { readFamilyWorkbook } = await import('./workbook');
      const wb = await readFamilyWorkbook(bytes);
      if (wb.kind === 'sheet') {
        const r = importSheet(wb.data, base);
        return { source: 'spreadsheet', state: r.state, report: r.report, backup: [] };
      }
      const r = importLegacy(wb.data, { ...base, variant: 'india/mr' });
      return { source: 'legacy-xlsx', state: r.state, report: r.report, backup: [] };
    }
    if (source === 'gedcom') {
      const r = importGedcom(decodeText(bytes), base);
      return { source, state: r.state, report: r.report, backup: [] };
    }
    return { source, state: importJson(decodeText(bytes)), report: null, backup: [] };
  } catch (err) {
    rethrow(err);
  }
}

/** Reads, converts and prepares a family file (see the module doc). Throws ImportProblem. */
export async function parseImportFile(file: ImportFile, ctx: ParseContext): Promise<ParsedImport> {
  const { source, state, report, backup } = await readState(file, ctx);
  const prepared = toImportRecords(state, ctx.owner);
  if (prepared.counts.persons === 0) throw new ImportProblem('no-people', 'no people');
  const bodyBytes = new TextEncoder().encode(JSON.stringify({ source, records: prepared.records })).length;
  // A backup's photos and family words follow once the people are in the tree.
  const terms = source === 'ft-json' ? ownTerms(state, ctx.owner) : [];
  const left = Object.values(state.termOverrides).filter((o) => o.deletedAt === undefined).length - terms.length;
  const media = source === 'ft-json' ? storedMedia(state).length - backup.length : prepared.skipped.media;
  const parsed: ParsedImport = {
    source,
    fileName: file.name,
    records: prepared.records,
    counts: prepared.counts,
    skipped: { ...prepared.skipped, media, termOverrides: left },
    backup,
    terms,
    report: reportFacts(report),
    warnings: report?.warnings ?? [],
    bodyBytes,
    photos: externalPhotos(state),
  };
  if (bodyBytes > MAX_IMPORT_BODY_BYTES) throw new ImportProblem('too-large', `${bodyBytes} bytes`);
  return parsed;
}

/**
 * The old site's photos in a family file, with the converted tree they refer
 * to (its own ids: match them to an existing tree with media/matcher.ts).
 * Throws ImportProblem.
 */
export async function readLegacyPhotos(file: ImportFile, ctx: ParseContext): Promise<{ state: TreeState; photos: ExternalPhoto[]; backup: BackupPhoto[] }> {
  const { state, backup } = await readState(file, ctx);
  return { state, photos: externalPhotos(state), backup };
}
