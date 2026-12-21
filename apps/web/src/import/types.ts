/**
 * Shared shapes of the import flow. The parsing itself (src/import/parse.ts)
 * is loaded on demand, so the main bundle carries only these types and the
 * dialog.
 */
import type { ImportRecords, ImportSource, ImportTreeCounts } from '@ft/api-contract';

/** A family file converted in the browser, ready to preview and send. */
export interface ParsedImport {
  source: ImportSource;
  fileName: string;
  records: ImportRecords;
  counts: ImportTreeCounts;
  skipped: {
    /** Photos and documents: not imported (the app has no photos yet). */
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
}

export type ImportProblemCode = 'unsupported' | 'xls' | 'unreadable' | 'empty' | 'file-too-large' | 'too-large' | 'no-people';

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
