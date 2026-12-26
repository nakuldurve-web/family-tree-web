import type { Id, Millis, Sex, TreeState, UserId } from '@ft/core';
import type { CulturePack } from '@ft/packs';

/** Envelope of a JSON backup ("download my tree"). Full and lossless. */
export interface TreeBackup {
  format: 'ft-tree';
  version: 1;
  /** ISO 8601 instant of the export. */
  exportedAt: string;
  state: TreeState;
}

/** Produces a fresh record id. Defaults to core's newId (random UUID); tests pass a deterministic one. */
export type IdFactory = () => string;

/** Thrown by the importers for input that cannot be imported; `issues` lists every problem found. */
export class ImportError extends Error {
  constructor(
    message: string,
    public readonly issues: string[] = [],
  ) {
    super(issues.length ? `${message}\n${issues.map((i) => `  - ${i}`).join('\n')}` : message);
    this.name = 'ImportError';
  }
}

// ───────────────────────────── Import report ─────────────────────────────

export interface ImportCounts {
  /** Data rows (legacy workbook) or level-0 records (GEDCOM) read from the input. */
  inputRows: number;
  persons: number;
  names: number;
  unions: number;
  parentLinks: number;
  events: number;
  places: number;
  attributes: number;
  ties: number;
  /** Duplicate people merged into one. */
  merges: number;
  media: number;
  notes: number;
  /** Middle names left out because the pack's naming rule computes the same value. */
  computedMiddleNames: number;
}

/** What became of one input row (or GEDCOM record). Every input row has at least one entry. */
export type RowOutcome =
  | 'person' // became a person (ids: the person, then any spouse or parent created from the same row)
  | 'merged' // a duplicate folded into another person (ids: the person kept)
  | 'duplicate-id' // a repeated person id; its data was added to the first row's person
  | 'placeholder-dropped' // a Generation_N placeholder row
  | 'skipped' // no usable key; any content was kept in a tree-level note (ids: that note)
  | 'empty' // nothing in the row
  | 'media' // became a media item
  | 'duplicate' // repeats an earlier row exactly; nothing new to store
  | 'note' // became a note on a person
  | 'tree-note' // became a tree-level note
  | 'union' // GEDCOM family that became a union
  | 'family' // GEDCOM family without a couple (parent links only)
  | 'record'; // other GEDCOM record (header data, shared note, media object, source …)

export interface RowAccount {
  /** Sheet name (legacy) or record tag (GEDCOM). */
  source: string;
  /** Spreadsheet row number (1-based, header is row 1) or GEDCOM line number. */
  row: number;
  /** The row's key: legacy person id, GEDCOM xref. */
  ref?: string;
  outcome: RowOutcome;
  ids: Id[];
  detail?: string;
}

export interface PersonRef {
  personId: Id;
  /** Human label (the imported name and the legacy key). Personal data: keep reports out of logs and repositories. */
  label: string;
}

export interface InferredSex extends PersonRef {
  sex: Exclude<Sex, 'unknown' | 'other'>;
  reasons: string[];
}

export interface UnknownSex extends PersonRef {
  reason: string;
}

export interface MergeRecord {
  keptId: Id;
  label: string;
  /** Input keys of the merged records (legacy person ids), kept first. */
  keys: string[];
  /** Input rows folded into the kept person. */
  rows: number[];
  reason: string;
}

export interface DroppedPlaceholder {
  source: string;
  row: number;
  key: string;
  /** Rows that named this placeholder as their parent; they became roots. */
  childRows: number[];
}

export interface StoredMiddleName extends PersonRef {
  nameId: Id;
  value: string;
  partType: 'father-name' | 'husband-name' | 'middle';
  reason: string;
}

export interface ImportReport {
  source: 'legacy-xlsx' | 'gedcom' | 'spreadsheet';
  counts: ImportCounts;
  inferredSexes: InferredSex[];
  unknownSexes: UnknownSex[];
  merges: MergeRecord[];
  droppedPlaceholders: DroppedPlaceholder[];
  storedMiddleNames: StoredMiddleName[];
  /** Judgement calls and problems for the family to review, one sentence each. */
  warnings: string[];
  /** Accounting of every input row. */
  rows: RowAccount[];
}

export interface ImportResult {
  state: TreeState;
  report: ImportReport;
}

export interface BaseImportOptions {
  /** The importing user; becomes the tree owner and the author of every record. */
  owner: UserId;
  now: Millis;
  treeName: string;
  /** Record id generator (default: random UUIDs). */
  newId?: IdFactory;
  /**
   * Culture packs whose fields imported attributes may name. An attribute whose
   * key is one of their fields ("india.gotra") is stored with that field's
   * privacy group (`Attribute.group`, as @ft/packs' groupForAttribute gives it),
   * whatever group the file names. Default: the packs that ship with the app
   * (India). Pass [] to derive no group from a pack.
   */
  packs?: CulturePack[];
}

// ───────────────────────────── Legacy workbook ─────────────────────────────

export interface LegacyMainRow {
  /** Spreadsheet row number (header = 1). */
  row: number;
  person: string;
  personFull: string;
  parent: string;
  tooltip: string;
  spouse: string;
  spouseFull: string;
  /** Values of columns the importer does not know, by header. */
  extra?: Record<string, string>;
}

export interface LegacyImageRow {
  row: number;
  person: string;
  image: string;
}

export interface LegacyLinkRow {
  row: number;
  person: string;
  link: string;
  /** "tooltip" in data.xlsx, "description" in the D1 export. */
  tooltip: string;
}

export interface LegacyGdriveRow {
  row: number;
  description: string;
  link: string;
}

export interface LegacyData {
  main: LegacyMainRow[];
  images: LegacyImageRow[];
  links: LegacyLinkRow[];
  gdrives: LegacyGdriveRow[];
  /** Problems found while reading the workbook (missing sheets or columns, error cells …). */
  warnings: string[];
}

export type LegacyVariant = 'india/mr';

export interface LegacyImportOptions extends BaseImportOptions {
  variant: LegacyVariant;
  /**
   * Infer the sex of a partner from the other partner's inferred sex (every
   * legacy union is a husband and a wife). Default true; reported per person.
   */
  inferPartnerSex?: boolean;
}

export interface GedcomImportOptions extends BaseImportOptions {}

export type GedcomVersion = '7.0' | '5.5.1';
