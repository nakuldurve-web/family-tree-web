/**
 * Shared shapes of the import flow. The parsing itself (src/import/parse.ts)
 * is loaded on demand, so the main bundle carries only these types and the
 * dialog.
 */
import type { ImportRecords, ImportSource, ImportTreeCounts } from '@ft/api-contract';
import type { TermOverride } from '@ft/core';
import type { ExternalPhoto } from '@ft/import-export/portable';
import type { BackupPhoto } from '../backup/format';

/** A family file converted in the browser, ready to preview and send. */
export interface ParsedImport {
  source: ImportSource;
  fileName: string;
  records: ImportRecords;
  counts: ImportTreeCounts;
  skipped: {
    /** Photos and documents: not part of the import (the old site's photos are copied afterwards: `photos`). */
    media: number;
    /** Deleted records in a backup, and what only belonged to them. */
    deleted: number;
    /** Family words for relatives (term overrides) in a backup: not imported. */
    termOverrides: number;
  };
  /** Extra facts from the importer's report (legacy workbook and GEDCOM). */
  report: { merged: number; sexGuessed: number; sexUnknown: number };
  /** The importer's warnings, one sentence each. They may name people: show them, never log them. */
  warnings: string[];
  /** UTF-8 size of the request body that will carry the records. */
  bodyBytes: number;
  /** Photos inside a backup (.zip), added after the import (the import keeps person and photo ids). */
  backup: BackupPhoto[];
  /** The family's words for relatives, and the importing user's own, from a backup. */
  terms: TermOverride[];
  /** Photos still at the old family site's addresses, for "Copy photos from the old site" (person ids are kept by the import). */
  photos: ExternalPhoto[];
}

export type ImportProblemCode = 'unsupported' | 'xls' | 'unreadable' | 'empty' | 'file-too-large' | 'too-large' | 'no-people' | 'damaged-zip' | 'sheet';

/** Why a file cannot be imported. `issues` are the importer's own findings (ImportError). */
export class ImportProblem extends Error {
  constructor(
    readonly code: ImportProblemCode,
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
    this.name = 'ImportProblem';
  }
}
