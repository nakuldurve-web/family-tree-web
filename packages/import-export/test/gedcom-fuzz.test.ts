/**
 * Files from other tools are messy: pointers to the wrong records, people
 * listed in families they are not part of, odd values. Whatever the file,
 * the importer must not throw and must return a state the wire schema accepts
 * (so the server takes it and its JSON backup restores).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TreeStateSchema } from '@ft/api-contract';
import { validateState } from '@ft/core';
import { exportJson, importGedcom, importJson } from '../src';
import { NOW, OWNER, counterIds } from './helpers';

const N_INDI = 6;
const N_FAM = 4;
const indiRef = fc.integer({ min: 1, max: N_INDI + 1 }).map((i) => `@I${i}@`); // I7 does not exist
const famRef = fc.integer({ min: 1, max: N_FAM + 1 }).map((i) => `@F${i}@`); // F5 does not exist
const text = fc.oneof(
  { weight: 6, arbitrary: fc.string({ unit: fc.constantFrom('a', 'B', ' ', '/', '@', '(', ')', 'é', '1'), maxLength: 12 }) },
  { weight: 1, arbitrary: fc.integer({ min: 9990, max: 10020 }).map((n) => 'x'.repeat(n)) },
);
const number = fc.oneof(fc.constantFrom('0', '1', '2', '-3', '1e20', '100000000000000000000', 'abc', '4.5'), fc.nat().map(String));
const date = fc.oneof(
  fc.constantFrom('ABT 1850', 'BET 1900 AND 1910', 'FROM 1970 TO 1985', '@#DJULIAN@ 31 DEC 9999', '@#DHEBREW@ 1 ELL 5700', '32 JAN 1900', '(phrase)', 'INT 1890 (Diwali)', 'JULIAN 1 JAN 1700', '1749/50', '44 BC'),
  text,
);

const indiLine = fc.oneof(
  fc.tuple(text, text).map(([g, s]) => `1 NAME ${g} /${s}/\n2 GIVN ${g}\n2 TYPE married\n`),
  fc.constantFrom('M', 'F', 'U', 'X').map((s) => `1 SEX ${s}\n`),
  date.map((d) => `1 BIRT\n2 DATE ${d}\n2 PLAC Pune\n3 MAP\n4 LATI N18.5\n4 LONG E73.8\n`),
  fc.tuple(famRef, number).map(([f, o]) => `1 FAMS ${f}\n2 _ORDER ${o}\n`),
  fc.tuple(famRef, fc.constantFrom('birth', 'adopted', 'foster', 'weird', 'OTHER'), number).map(([f, p, r]) => `1 FAMC ${f}\n2 PEDI ${p}\n2 _SIBRANK ${r}\n`),
  fc.tuple(indiRef, text).map(([i, t]) => `1 ASSO ${i}\n2 RELA ${t}\n`),
  fc.tuple(indiRef, fc.constantFrom('godparent', 'milk', 'nonsense')).map(([i, t]) => `1 _TIE ${i}\n2 TYPE ${t}\n`),
  fc.tuple(text, text, text, number).map(([k, v, g, at]) => `1 _ATTR ${v}\n2 TYPE ${k}\n2 _CONSENT ${g}\n3 _AT ${at}\n`),
  text.map((t) => `1 NOTE ${t}\n`),
  fc.tuple(text, text).map(([t, d]) => `1 EVEN ${d}\n2 TYPE ${t}\n`),
  fc.constantFrom('1 DEAT Y\n', '1 _LIVING Y\n', '1 UID dup-uid\n', '1 _UID __proto__\n', '1 OBJE\n2 FILE photo.jpg\n'),
);
const famLine = fc.oneof(
  indiRef.map((i) => `1 HUSB ${i}\n`),
  indiRef.map((i) => `1 WIFE ${i}\n`),
  fc.tuple(indiRef, fc.constantFrom('Natural', 'Adopted', 'Step')).map(([i, r]) => `1 CHIL ${i}\n2 _FREL ${r}\n`),
  date.map((d) => `1 MARR\n2 DATE ${d}\n`),
  fc.constantFrom('1 DIV Y\n', '1 _SYNTH Y\n', '1 _KIND partnership\n', '1 UID dup-uid\n', '1 ENGA\n'),
);

const fileArb = fc
  .tuple(
    fc.constantFrom('5.5.1', '7.0'),
    fc.array(fc.array(indiLine, { maxLength: 6 }), { minLength: N_INDI, maxLength: N_INDI }),
    fc.array(fc.array(famLine, { maxLength: 6 }), { minLength: N_FAM, maxLength: N_FAM }),
    fc.boolean(),
  )
  .map(([vers, indis, fams, dupFam]) => {
    const out = [`0 HEAD\n1 SOUR Other\n1 GEDC\n2 VERS ${vers}\n1 CHAR UTF-8\n`];
    indis.forEach((lines, i) => out.push(`0 @I${i + 1}@ INDI\n${lines.join('')}`));
    fams.forEach((lines, i) => out.push(`0 @F${i + 1}@ FAM\n${lines.join('')}`));
    if (dupFam) out.push('0 @F1@ FAM\n1 HUSB @I1@\n1 CHIL @I2@\n');
    out.push('0 @N1@ NOTE shared\n0 @S1@ SOUR\n1 TITL Register\n0 TRLR\n');
    return out.join('');
  });

describe('importGedcom on messy files', () => {
  it('never throws and always returns a wire-valid tree', () => {
    fc.assert(
      fc.property(fileArb, (file) => {
        const { state, report } = importGedcom(file, { owner: OWNER, now: NOW, treeName: 'Fuzz', newId: counterIds('z') });
        // Messages are clipped: a counterexample may hold 10,000-character values.
        const clip = (xs: string[]): string[] => xs.map((x) => x.slice(0, 160));
        expect(clip(validateState(state).map((i) => `${i.code}: ${i.message}`))).toEqual([]);
        const parsed = TreeStateSchema.safeParse(state);
        expect(clip(parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`))).toEqual([]);
        expect(importJson(exportJson(state, NOW))).toEqual(state);
        // Every record is accounted for.
        expect(report.rows.length).toBe(report.counts.inputRows);
      }),
      { numRuns: 300 },
    );
  });
});
