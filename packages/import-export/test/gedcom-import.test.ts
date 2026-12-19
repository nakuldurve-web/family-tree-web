import { describe, expect, it } from 'vitest';
import { validateState, type TreeState } from '@ft/core';
import { TreeStateSchema } from '@ft/api-contract';
import { ImportError, exportGedcom, importGedcom } from '../src';
import { NOW, OWNER, counterIds, richTree } from './helpers';

const opts = () => ({ owner: OWNER, now: NOW, treeName: 'Imported', newId: counterIds('x') });

const FOREIGN = `0 HEAD
1 SOUR OtherApp
2 VERS 3.2
1 GEDC
2 VERS 5.5.1
2 FORM LINEAGE-LINKED
1 CHAR UTF-8
0 @I1@ INDI
1 NAME John Quincy /Smith/ Sr.
1 SEX M
1 BIRT
2 DATE ABT 1850
2 PLAC Boston, Massachusetts, USA
1 DEAT
2 DATE 3 MAR 1910
2 CAUS Pneumonia
1 OCCU Blacksmith
1 FAMS @F1@
1 FAMS @F2@
1 NOTE @N1@
1 OBJE
2 FILE photos/john.jpg
3 FORM jpg
2 TITL Portrait
1 SOUR @S1@
2 PAGE p. 12
1 _CUSTOMTAG something
0 @I2@ INDI
1 NAME Mary /Jones/
2 GIVN Mary
2 SURN Jones
2 NICK Polly
1 NAME Mary /Smith/
2 TYPE married
1 SEX F
1 FAMS @F1@
0 @I3@ INDI
1 NAME Anne /Brown/
1 SEX F
1 FAMS @F2@
0 @I4@ INDI
1 NAME William /Smith/
1 SEX M
1 FAMC @F1@
1 ASSO @I5@
2 RELA Godfather
0 @I5@ INDI
1 NAME Peter /Godfrey/
1 SEX M
0 @I6@ INDI
1 NAME Adopted /Child/
1 FAMC @F1@
2 PEDI adopted
0 @I7@ INDI
1 NAME Half /Smith/
1 FAMC @F2@
0 @I8@ INDI
1 NAME Orphan /One/
1 FAMC @F3@
0 @I9@ INDI
1 NAME Orphan /Two/
1 FAMC @F3@
0 @I10@ INDI
1 NAME Third /Parent/
1 FAMC @F1@
1 FAMC @F4@
0 @I11@ INDI
1 NAME Other /Dad/
1 SEX M
1 FAMS @F4@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I4@
1 CHIL @I6@
1 CHIL @I10@
1 MARR
2 DATE 12 JUN 1875
2 PLAC Boston, Massachusetts, USA
0 @F2@ FAM
1 HUSB @I1@
1 WIFE @I3@
1 CHIL @I7@
2 _FREL Natural
2 _MREL Adopted
1 DIV Y
0 @F3@ FAM
1 CHIL @I8@
1 CHIL @I9@
0 @F4@ FAM
1 HUSB @I11@
1 CHIL @I10@
0 @N1@ NOTE A long note
1 CONC  that continues
1 CONT on a new line.
0 @N2@ NOTE Unreferenced shared note.
0 @S1@ SOUR
1 TITL Parish register
0 @R1@ REPO
1 NAME Archive
0 TRLR
`;

function byName(state: TreeState): Map<string, string> {
  const m = new Map<string, string>();
  for (const n of Object.values(state.names)) {
    if (!n.primary) continue;
    const given = n.parts.find((p) => p.type === 'given')?.value ?? '';
    const sur = n.parts.find((p) => p.type === 'surname')?.value ?? '';
    m.set(`${given} ${sur}`.trim(), n.personId);
  }
  return m;
}

describe('importGedcom of another tool’s file', () => {
  const { state, report } = importGedcom(FOREIGN, opts());
  const id = byName(state);
  const pid = (name: string): string => {
    const v = id.get(name);
    if (!v) throw new Error(`no person ${name}`);
    return v;
  };
  const links = Object.values(state.parentLinks);
  const linksOf = (child: string) => links.filter((l) => l.childId === pid(child)).map((l) => ({ parent: l.parentId, kind: l.kind, union: l.unionId }));

  it('produces a valid tree', () => {
    expect(validateState(state)).toEqual([]);
    expect(TreeStateSchema.safeParse(state).success).toBe(true);
    expect(state.settings.name).toBe('Imported');
    expect(state.members[OWNER]?.role).toBe('owner');
  });

  it('reads names from the NAME line or the pieces', () => {
    const john = Object.values(state.names).filter((n) => n.personId === pid('John Quincy Smith'));
    expect(john.map((n) => n.parts)).toEqual([
      [
        { type: 'given', value: 'John Quincy' },
        { type: 'surname', value: 'Smith' },
        { type: 'suffix', value: 'Sr.' },
      ],
    ]);
    const mary = Object.values(state.names).filter((n) => n.personId === pid('Mary Jones'));
    expect(mary.map((n) => [n.kind, n.primary])).toEqual([
      ['birth', true],
      ['married', false],
    ]);
    expect(mary[0]?.parts).toContainEqual({ type: 'nickname', value: 'Polly' });
  });

  it('reads sex, living status, events, places and causes', () => {
    const john = state.persons[pid('John Quincy Smith')];
    expect(john).toMatchObject({ sex: 'male', living: 'deceased' });
    expect(state.persons[pid('Adopted Child')]?.sex).toBe('unknown');
    const evs = Object.values(state.events).filter((e) => e.personId === pid('John Quincy Smith'));
    expect(evs.map((e) => e.type).sort()).toEqual(['birth', 'death', 'occupation']);
    const birth = evs.find((e) => e.type === 'birth');
    expect(birth?.date).toEqual({ parts: { calendar: 'gregorian', year: 1850 }, qualifier: 'about' });
    expect(state.places[birth?.placeId as string]?.name).toBe('Boston, Massachusetts, USA');
    expect(evs.find((e) => e.type === 'death')?.description).toBe('Cause: Pneumonia');
    expect(evs.find((e) => e.type === 'occupation')?.description).toBe('Blacksmith');
  });

  it('builds unions in FAMS order, with marriage and divorce events', () => {
    const unions = Object.values(state.unions);
    expect(unions).toHaveLength(2);
    const first = unions.find((u) => u.partners.includes(pid('Mary Jones')));
    const second = unions.find((u) => u.partners.includes(pid('Anne Brown')));
    expect(first).toMatchObject({ kind: 'marriage', status: 'current', order: { [pid('John Quincy Smith')]: 1 } });
    expect(second).toMatchObject({ kind: 'marriage', status: 'divorced', order: { [pid('John Quincy Smith')]: 2 } });
    const unionEvents = Object.values(state.events).filter((e) => e.unionId !== undefined).map((e) => [e.unionId, e.type]);
    expect(unionEvents).toEqual(expect.arrayContaining([[first?.id, 'marriage'], [second?.id, 'divorce']]));
  });

  it('links children with PEDI, _FREL and _MREL', () => {
    const f1 = Object.values(state.unions).find((u) => u.partners.includes(pid('Mary Jones')))?.id;
    expect(linksOf('William Smith')).toEqual(
      expect.arrayContaining([
        { parent: pid('John Quincy Smith'), kind: 'birth', union: f1 },
        { parent: pid('Mary Jones'), kind: 'birth', union: f1 },
      ]),
    );
    expect(linksOf('Adopted Child').map((l) => l.kind)).toEqual(['adoptive', 'adoptive']);
    expect(linksOf('Half Smith').map((l) => [l.parent, l.kind])).toEqual(
      expect.arrayContaining([
        [pid('John Quincy Smith'), 'birth'],
        [pid('Anne Brown'), 'adoptive'],
      ]),
    );
  });

  it('never gives a child a third birth parent', () => {
    const third = linksOf('Third Parent');
    expect(third.filter((l) => l.kind === 'birth')).toHaveLength(2);
    expect(third).toContainEqual({ parent: pid('Other Dad'), kind: 'unknown', union: undefined });
    expect(report.warnings.some((w) => w.includes('third birth parent'))).toBe(true);
  });

  it('keeps children of a parentless family siblings through a placeholder', () => {
    const one = linksOf('Orphan One');
    const two = linksOf('Orphan Two');
    expect(one).toHaveLength(1);
    expect(one[0]?.parent).toBe(two[0]?.parent);
    expect(state.persons[one[0]?.parent as string]?.placeholder).toBe(true);
  });

  it('turns ASSO godparents into ties', () => {
    expect(Object.values(state.ties)).toEqual([expect.objectContaining({ fromId: pid('Peter Godfrey'), toId: pid('William Smith'), kind: 'godparent' })]);
  });

  it('keeps notes, shared notes and media references as notes', () => {
    const notes = Object.values(state.notes).map((n) => [n.personId, n.body]);
    expect(notes).toContainEqual([pid('John Quincy Smith'), 'A long note that continues\non a new line.']);
    expect(notes).toContainEqual([pid('John Quincy Smith'), 'Media file: photos/john.jpg — Portrait (jpg)']);
    expect(notes).toContainEqual([undefined, 'Unreferenced shared note.']);
    expect(Object.keys(state.media)).toHaveLength(0);
  });

  it('reports what it could not import and accounts for every record', () => {
    expect(report.source).toBe('gedcom');
    expect(report.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/SOUR record\(s\) were not imported/),
        expect.stringMatching(/REPO record\(s\) were not imported/),
        expect.stringMatching(/INDI\.SOUR structure/),
        expect.stringMatching(/INDI\._CUSTOMTAG structure/),
        expect.stringMatching(/family @F3@ has children but no parents/),
      ]),
    );
    expect(report.counts.inputRows).toBe(20);
    expect(report.rows).toHaveLength(20);
    expect(report.counts.persons).toBe(Object.keys(state.persons).length);
    expect(report.counts.unions).toBe(2);
    expect(new Set(report.rows.map((r) => r.outcome))).toEqual(new Set(['record', 'person', 'union', 'family', 'tree-note']));
  });
});

describe('importGedcom edge cases', () => {
  it('reads GEDCOM 7 phrases, SNOTE, TRAN and NO structures', () => {
    const text = `0 HEAD
1 GEDC
2 VERS 7.0
0 @I1@ INDI
1 NAME Asha /Kulkarni/
2 TRAN आशा /कुलकर्णी/
3 LANG mr-Deva
1 SEX F
1 BIRT
2 DATE
3 PHRASE In the year of the great flood
1 SNOTE @N1@
0 @N1@ SNOTE Shared text
0 TRLR
`;
    const { state, report } = importGedcom(text, opts());
    expect(validateState(state)).toEqual([]);
    const names = Object.values(state.names);
    expect(names).toHaveLength(2);
    const deva = names.find((n) => n.script === 'Deva');
    expect(deva?.variantOf).toBe(names.find((n) => n.script === 'Latn')?.id);
    expect(deva?.primary).toBe(true);
    expect(Object.values(state.events)[0]?.date).toEqual({ parts: { calendar: 'gregorian' }, original: 'In the year of the great flood' });
    expect(Object.values(state.notes).map((n) => n.body)).toEqual(['Shared text']);
    expect(report.warnings).toEqual([]);
  });

  it('rejects text that is not GEDCOM', () => {
    expect(() => importGedcom('hello world', opts())).toThrow(ImportError);
    expect(() => importGedcom('', opts())).toThrow(ImportError);
  });

  it('checks its options', () => {
    expect(() => importGedcom('0 HEAD\n0 TRLR\n', { ...opts(), owner: '' })).toThrow(TypeError);
    expect(() => importGedcom('0 HEAD\n0 TRLR\n', { ...opts(), treeName: ' ' })).toThrow(TypeError);
    expect(() => importGedcom('0 HEAD\n0 TRLR\n', { ...opts(), now: 1.5 })).toThrow(TypeError);
  });

  it('survives dangling pointers, self-marriage and cycles', () => {
    const text = `0 HEAD
1 GEDC
2 VERS 5.5.1
0 @I1@ INDI
1 NAME A /B/
1 FAMS @F1@
1 FAMC @F2@
1 NOTE @N9@
0 @I2@ INDI
1 NAME C /D/
1 FAMC @F1@
1 FAMS @F2@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I1@
1 CHIL @I2@
1 CHIL @I99@
0 @F2@ FAM
1 HUSB @I2@
1 CHIL @I1@
0 TRLR
`;
    const { state, report } = importGedcom(text, opts());
    expect(validateState(state)).toEqual([]);
    expect(Object.keys(state.unions)).toHaveLength(0);
    expect(Object.keys(state.parentLinks)).toHaveLength(1);
    expect(report.warnings.length).toBeGreaterThanOrEqual(3);
    expect(report.warnings.some((w) => /own ancestor/.test(w))).toBe(true);
    expect(report.warnings.some((w) => /@I99@/.test(w))).toBe(true);
    expect(report.warnings.some((w) => /@N9@/.test(w))).toBe(true);
  });

  it('reuses ids from its own files but not invalid or duplicate UIDs', () => {
    const text = `0 HEAD
1 GEDC
2 VERS 7.0
0 @I1@ INDI
1 UID same
1 NAME A
0 @I2@ INDI
1 UID same
1 NAME B
0 @I3@ INDI
1 UID has space
1 NAME C
0 TRLR
`;
    const { state } = importGedcom(text, opts());
    const ids = Object.keys(state.persons).sort();
    expect(ids).toContain('same');
    expect(ids).toHaveLength(3);
    expect(ids).not.toContain('has space');
  });

  it('is deterministic with a deterministic id factory and does not depend on the clock', () => {
    const text = exportGedcom(richTree(), { version: '7.0', now: NOW });
    expect(importGedcom(text, opts())).toEqual(importGedcom(text, opts()));
  });

  it('exports deterministically and without mutating the state', () => {
    const state = richTree();
    const before = structuredClone(state);
    const a = exportGedcom(state, { version: '5.5.1', now: NOW });
    expect(exportGedcom(state, { version: '5.5.1', now: NOW })).toBe(a);
    expect(state).toEqual(before);
    expect(a.startsWith('0 HEAD\n1 GEDC\n2 VERS 5.5.1\n')).toBe(true);
    expect(a.endsWith('0 TRLR\n')).toBe(true);
    expect(() => exportGedcom(state, { version: '6.0' as never, now: NOW })).toThrow(TypeError);
  });
});
