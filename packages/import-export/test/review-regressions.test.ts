/**
 * Regression tests for defects found in review. Each block names the defect
 * it pins down.
 */
import { describe, expect, it } from 'vitest';
import { MAX_STRING, TreeStateSchema } from '@ft/api-contract';
import { validateState } from '@ft/core';
import { exportGedcom, exportJson, importGedcom, importJson, importLegacy, parseGedcomDate, type LegacyData } from '../src';
import { chunkText } from '../src/internal/util';
import { NOW, OWNER, counterIds, richTree } from './helpers';
import { syntheticData } from './legacy-fixture';

const gopts = () => ({ owner: OWNER, now: NOW, treeName: 'Imported', newId: counterIds('x') });
const lopts = () => ({ owner: OWNER, now: NOW, treeName: 'Legacy', variant: 'india/mr' as const, newId: counterIds('l') });
const ged = (body: string, vers = '5.5.1'): string => `0 HEAD\n1 SOUR OtherApp\n1 GEDC\n2 VERS ${vers}\n1 CHAR UTF-8\n${body}0 TRLR\n`;

/** The state is wire-valid: the server accepts it and a JSON backup of it restores. */
function expectWireValid(state: Parameters<typeof exportJson>[0]): void {
  expect(validateState(state)).toEqual([]);
  const parsed = TreeStateSchema.safeParse(state);
  expect(parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)).toEqual([]);
  expect(importJson(exportJson(state, NOW))).toEqual(state);
}

describe('GEDCOM: FAMS pointing at a family the person is not a partner of', () => {
  // Was: the person's id became a union order key, validateState failed and the import threw "a bug in the importer".
  const text = ged(
    [
      '0 @I1@ INDI\n1 NAME Ann /One/\n1 FAMS @F1@\n',
      '0 @I2@ INDI\n1 NAME Bob /Two/\n1 FAMS @F1@\n1 FAMS @F2@\n',
      '0 @I3@ INDI\n1 NAME Cat /Three/\n1 FAMS @F2@\n',
      '0 @I4@ INDI\n1 NAME Dan /Four/\n1 FAMS @F1@\n',
      '0 @F1@ FAM\n1 HUSB @I4@\n1 WIFE @I1@\n',
      '0 @F2@ FAM\n1 HUSB @I2@\n1 WIFE @I3@\n',
    ].join(''),
  );

  it('imports, keeps union orders to the partners and reports the bad pointer', () => {
    const { state, report } = importGedcom(text, gopts());
    expectWireValid(state);
    for (const u of Object.values(state.unions)) {
      for (const k of Object.keys(u.order ?? {})) expect(u.partners).toContain(k);
    }
    expect(report.warnings.some((w) => /line \d+: person is not a partner of family @F1@/.test(w))).toBe(true);
  });
});

describe('GEDCOM: an unknown pedigree is reported once', () => {
  // Was: kindFrom ran inside the sort comparator, so each FAMC's warning appeared several times.
  it('warns once per FAMC line', () => {
    const text = ged(
      '0 @I1@ INDI\n1 NAME Pa /X/\n1 FAMS @F1@\n0 @I2@ INDI\n1 NAME Kid /X/\n1 FAMC @F1@\n2 PEDI weird\n0 @I3@ INDI\n1 NAME Kid2 /X/\n1 FAMC @F1@\n2 PEDI weird\n0 @F1@ FAM\n1 HUSB @I1@\n1 CHIL @I2@\n1 CHIL @I3@\n',
    );
    const { report } = importGedcom(text, gopts());
    const pedi = report.warnings.filter((w) => w.includes('unknown pedigree'));
    expect(pedi).toEqual(['line 12: unknown pedigree "weird" read as unknown', 'line 16: unknown pedigree "weird" read as unknown']);
  });
});

describe('GEDCOM: text longer than the wire limit', () => {
  // Was: overlong descriptions, date phrases, event types, tie labels and attribute values were stored as is,
  // so the state failed TreeStateSchema (the server would reject it; its JSON backup could not be restored).
  const long = (c: string) => `${c.repeat(MAX_STRING - 5)} ${c.repeat(200)}`;
  const text = ged(
    `0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 NOTE ${long('n')}\n2 DATE\n3 PHRASE ${long('p')}\n1 _ATTR ${long('v')}\n2 TYPE custom.a\n1 EVEN\n2 TYPE ${long('t')}\n1 ASSO @I2@\n2 RELA ${long('r')}\n2 PLAC ${long('q')}\n0 @I2@ INDI\n1 NAME Q /R/\n`,
    '7.0',
  );

  it('shortens the field, keeps the full text in a note and reports it', () => {
    const { state, report } = importGedcom(text, gopts());
    expectWireValid(state);
    const notes = Object.values(state.notes).map((n) => n.body).join('');
    for (const c of ['n', 'p', 'v', 't', 'r']) expect(notes).toContain(long(c));
    const birth = Object.values(state.events).find((e) => e.type === 'birth');
    expect(birth?.description).toBe('n'.repeat(MAX_STRING - 5) + ' ');
    expect(report.warnings.filter((w) => /longer than 10000 characters were shortened/.test(w))).toHaveLength(5);
  });
});

describe('GEDCOM: consent, ranks and orders that the wire schema refuses', () => {
  it('keeps an unreadable consent as a note instead of an invalid record', () => {
    // Was: "_CONSENT some user" became consent.grantedBy "some user", which is not a user id.
    const text = ged('0 @I1@ INDI\n1 NAME A /B/\n1 _ATTR Kashyap\n2 TYPE india.gotra\n2 _SENS special\n2 _CONSENT some user\n3 _AT 5\n');
    const { state, report } = importGedcom(text, gopts());
    expectWireValid(state);
    const attr = Object.values(state.attributes)[0];
    expect(attr).toMatchObject({ key: 'india.gotra', value: 'Kashyap', sensitivity: 'special' });
    expect(attr?.consent).toBeUndefined();
    expect(Object.values(state.notes).map((n) => n.body)).toContain('Consent for "india.gotra": granted by some user at 5');
    expect(report.warnings).toContain('line 11: an unreadable consent record was kept as a note');
  });

  it('ignores sibling ranks and union orders beyond safe integers', () => {
    // Was: Number.isInteger(1e20) passed, and the record failed PositiveIntSchema.
    const big = '100000000000000000000';
    const text = ged(
      `0 @I1@ INDI\n1 NAME Pa /X/\n1 FAMS @F1@\n2 _ORDER ${big}\n0 @I2@ INDI\n1 NAME Ma /X/\n1 FAMS @F1@\n0 @I3@ INDI\n1 NAME Kid /X/\n1 FAMC @F1@\n2 _SIBRANK ${big}\n0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n`,
    );
    const { state } = importGedcom(text, gopts());
    expectWireValid(state);
    expect(Object.values(state.parentLinks).every((l) => l.siblingRank === undefined)).toBe(true);
  });

  it('keeps an attribute whose name is too long as a note', () => {
    const key = `custom.${'k'.repeat(300)}`;
    const { state, report } = importGedcom(ged(`0 @I1@ INDI\n1 NAME A /B/\n1 _ATTR value\n2 TYPE ${key}\n`), gopts());
    expectWireValid(state);
    expect(Object.keys(state.attributes)).toHaveLength(0);
    expect(Object.values(state.notes).map((n) => n.body)).toContain(`${key}: value`);
    expect(report.warnings.some((w) => w.includes('attribute name longer than 256'))).toBe(true);
  });
});

describe('GEDCOM: Julian dates at the end of year 9999', () => {
  // Was: converted to Gregorian year 10000, outside DatePartsSchema.
  it('does not produce a year the schema refuses', () => {
    const r = parseGedcomDate('@#DJULIAN@ 31 DEC 9999');
    const year = r?.date.parts.year;
    expect(year === undefined || year <= 9999).toBe(true);
    expect(r?.date.original).toBe('@#DJULIAN@ 31 DEC 9999');
    const { state } = importGedcom(ged('0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE @#DJULIAN@ 31 DEC 9999\n'), gopts());
    expectWireValid(state);
  });
});

describe('GEDCOM: repeated family xrefs and dropped substructures', () => {
  it('resolves pointers to the first record with a repeated xref, as the warning says', () => {
    // Was: the last FAM with the xref won, while the warning said "the first was used".
    const text = ged(
      '0 @I1@ INDI\n1 NAME Pa /X/\n1 FAMS @F1@\n0 @I2@ INDI\n1 NAME Ma /X/\n1 FAMS @F1@\n0 @I3@ INDI\n1 NAME Other /Y/\n0 @I4@ INDI\n1 NAME Kid /X/\n1 FAMC @F1@\n0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n0 @F1@ FAM\n1 HUSB @I3@\n',
    );
    const { state, report } = importGedcom(text, gopts());
    expectWireValid(state);
    expect(report.warnings).toContain('record @F1@ appears more than once; the first was used');
    const names = new Map(Object.values(state.names).map((n) => [n.personId, n.parts.find((p) => p.type === 'given')?.value]));
    const kid = [...names].find(([, v]) => v === 'Kid')?.[0];
    const parents = Object.values(state.parentLinks).filter((l) => l.childId === kid).map((l) => names.get(l.parentId));
    expect(parents.sort()).toEqual(['Ma', 'Pa']);
  });

  it('reports NAME and FAMC substructures it does not import', () => {
    // Was: a NAME.NOTE, NAME.SOUR or FAMC.NOTE vanished without a word.
    const text = ged(
      '0 @I1@ INDI\n1 NAME A /B/\n2 NOTE about the name\n2 SOUR @S1@\n1 FAMS @F1@\n0 @I2@ INDI\n1 NAME C /B/\n1 FAMC @F1@\n2 NOTE about the link\n0 @F1@ FAM\n1 HUSB @I1@\n1 CHIL @I2@\n',
    );
    const { report } = importGedcom(text, gopts());
    expect(report.warnings).toEqual(expect.arrayContaining(['1 INDI.NAME.NOTE structure(s) were not imported', '1 INDI.NAME.SOUR structure(s) were not imported', '1 INDI.FAMC.NOTE structure(s) were not imported']));
  });
});

describe('import options', () => {
  it('refuses an owner that cannot key a member record', () => {
    // Was: accepted; the tree then failed TreeStateSchema (members key "me@example.com") and its backup could not be restored.
    expect(() => importGedcom(ged('0 @I1@ INDI\n1 NAME A /B/\n'), { ...gopts(), owner: 'me@example.com' })).toThrow(/owner must be a user id/);
    expect(() => importLegacy({ main: [], images: [], links: [], gdrives: [], warnings: [] }, { ...lopts(), owner: 'has space' })).toThrow(TypeError);
  });

  it('refuses a time a Date cannot hold', () => {
    expect(() => importGedcom(ged(''), { ...gopts(), now: 8_640_000_000_000_001 })).toThrow(TypeError);
    expect(() => exportJson(importGedcom(ged('0 @I1@ INDI\n1 NAME A /B/\n'), gopts()).state, 9e15)).toThrow(TypeError);
  });
});

const row = (n: number, person: string, personFull: string, extra: Partial<LegacyData['main'][number]> = {}): LegacyData['main'][number] => ({
  row: n,
  person,
  personFull,
  parent: '',
  tooltip: '',
  spouse: '',
  spouseFull: '',
  ...extra,
});
const legacy = (main: LegacyData['main']): LegacyData => ({ main, images: [], links: [], gdrives: [], warnings: [] });

describe('legacy: text longer than the wire limit', () => {
  it('shortens an overlong name part and keeps the full name in a note', () => {
    const huge = `Ram${'a'.repeat(MAX_STRING + 50)}`;
    const { state, report } = importLegacy(legacy([row(2, 'Ram', `${huge} Joshi`)]), lopts());
    expectWireValid(state);
    // The note is itself split at the wire limit; its pieces join back to the full text.
    expect(Object.values(state.notes).map((n) => n.body).join('')).toContain(huge);
    expect(report.warnings.some((w) => /name part\(s\) longer than 10000/.test(w))).toBe(true);
  });
});

describe('legacy: placeholder rows', () => {
  it('keeps values in other columns of a dropped placeholder row', () => {
    // Was: a Generation_N row's extra columns were dropped without a note or warning.
    const { state, report } = importLegacy(legacy([row(2, 'Generation_1', 'Generation_1', { extra: { notes: 'Family came from Ratnagiri' } }), row(3, 'Ram', 'Ram Hari Joshi', { parent: 'Generation_1' })]), lopts());
    expectWireValid(state);
    const note = Object.values(state.notes).find((n) => n.body.includes('Family came from Ratnagiri'));
    expect(note?.personId).toBeUndefined();
    const acc = report.rows.find((r) => r.source === 'Main' && r.row === 2);
    expect(acc?.outcome).toBe('placeholder-dropped');
    expect(acc?.ids).toContain(note?.id);
  });
});

describe('legacy: a spouse id that names an existing person differently', () => {
  // Was: the other full name (usually her married name) only appeared in a report warning and was lost from the tree.
  it('keeps the other name, and its "Late" marker', () => {
    const data = legacy([
      row(2, 'Hari', 'Hari Govind Joshi', { spouse: 'Asha', spouseFull: 'Late Asha Hari Joshi' }),
      row(3, 'Asha', 'Asha Vinayak Kale'),
    ]);
    const { state, report } = importLegacy(data, lopts());
    expectWireValid(state);
    const asha = Object.values(state.names).find((n) => n.parts.some((p) => p.value === 'Kale'))?.personId as string;
    const records = Object.values(state.names).filter((n) => n.personId === asha);
    expect(records.map((n) => n.parts.map((p) => p.value).join(' ')).sort()).toEqual(['Asha Joshi', 'Asha Vinayak Kale']);
    expect(records.find((n) => n.parts.some((p) => p.value === 'Joshi'))?.kind).toBe('married');
    expect(state.persons[asha]).toMatchObject({ sex: 'female', living: 'deceased' });
    expect(report.warnings).toContain('Asha Vinayak Kale [Asha]: "Asha Hari Joshi" (spouse_full in row 2) was stored as her married name');
  });

  it('keeps a one-word other name as a note', () => {
    const data = legacy([row(2, 'Hari', 'Hari Govind Joshi', { spouse: 'Asha', spouseFull: 'Ashu' }), row(3, 'Asha', 'Asha Vinayak Kale')]);
    const { state } = importLegacy(data, lopts());
    expectWireValid(state);
    expect(Object.values(state.notes).map((n) => n.body)).toContain('spouse_full: Ashu');
  });
});

describe('chunkText: a break character exactly at the limit', () => {
  // Was: lastIndexOf(sep, max) found a separator at index max, so the piece kept max + 1 characters and the note failed the schema.
  it('never returns a piece longer than the limit', () => {
    for (const sep of ['\n', ' ']) {
      const text = 'a'.repeat(MAX_STRING) + sep + 'b'.repeat(20);
      const pieces = chunkText(text);
      expect(pieces.map((p) => p.length <= MAX_STRING)).toEqual(pieces.map(() => true));
      expect(pieces.join('')).toBe(text);
    }
  });

  it('keeps an imported note that long wire-valid', () => {
    const { state } = importGedcom(ged(`0 @I1@ INDI\n1 NAME Ann /One/\n1 NOTE ${'a'.repeat(MAX_STRING)} tail\n`), gopts());
    expectWireValid(state);
  });
});

describe('pure functions do not mutate their inputs', () => {
  const deepFreeze = <T>(x: T): T => {
    if (x && typeof x === 'object' && !Object.isFrozen(x)) {
      Object.freeze(x);
      for (const v of Object.values(x)) deepFreeze(v);
    }
    return x;
  };

  it('exportGedcom and exportJson accept a deeply frozen state', () => {
    const state = deepFreeze(richTree());
    expect(() => exportGedcom(state, { version: '7.0', now: NOW })).not.toThrow();
    expect(() => exportGedcom(state, { version: '5.5.1', now: NOW })).not.toThrow();
    expect(() => exportJson(state, NOW)).not.toThrow();
  });

  it('importLegacy accepts deeply frozen data', () => {
    const data = deepFreeze(syntheticData());
    expect(() => importLegacy(data, lopts())).not.toThrow();
  });
});
