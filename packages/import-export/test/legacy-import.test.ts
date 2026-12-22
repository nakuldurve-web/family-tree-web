import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TreeStateSchema } from '@ft/api-contract';
import { validateState, type Id, type TreeState } from '@ft/core';
import { ImportError, formatImportReport, importLegacy, parseLegacyWorkbook, type LegacyData, type LegacyMainRow } from '../src';
import { NOW, OWNER, TOOLTIP_PLACEHOLDER, counterIds } from './helpers';
import { syntheticData, syntheticSheets, workbookBytes } from './legacy-fixture';

const opts = () => ({ owner: OWNER, now: NOW, treeName: 'Joshi family', variant: 'india/mr' as const, newId: counterIds('lg') });

function lookup(state: TreeState) {
  const byText = new Map<string, Id>();
  for (const n of Object.values(state.names)) {
    if (!n.primary) continue;
    byText.set(n.parts.filter((p) => p.type !== 'honorific' && p.type !== 'nickname').map((p) => p.value).join(' '), n.personId);
  }
  const id = (text: string): Id => {
    const v = byText.get(text);
    if (!v) throw new Error(`no person named ${text}; have ${[...byText.keys()].join(', ')}`);
    return v;
  };
  const names = (pid: Id) => Object.values(state.names).filter((n) => n.personId === pid);
  const links = (pid: Id) => Object.values(state.parentLinks).filter((l) => l.childId === pid);
  const parents = (pid: Id) => links(pid).map((l) => l.parentId).sort();
  const unionOf = (a: Id, b: Id) => Object.values(state.unions).find((u) => u.partners.includes(a) && u.partners.includes(b));
  return { id, names, links, parents, unionOf };
}

describe('importLegacy (synthetic workbook)', () => {
  const data = syntheticData();
  const { state, report } = importLegacy(data, opts());
  const { id, names, links, parents, unionOf } = lookup(state);

  it('produces a valid tree with the Marathi settings', () => {
    expect(validateState(state)).toEqual([]);
    expect(TreeStateSchema.safeParse(state).success).toBe(true);
    expect(state.settings).toMatchObject({ name: 'Joshi family', packs: ['india'], defaultVariant: 'india/mr' });
    expect(state.members[OWNER]?.role).toBe('owner');
  });

  it('accounts for every input row', () => {
    const accounted = (source: string, n: number) => {
      const rows = new Set(report.rows.filter((r) => r.source === source).map((r) => r.row));
      expect([...rows].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i + 2));
    };
    accounted('Main', data.main.length);
    accounted('images', data.images.length);
    accounted('links', data.links.length);
    accounted('gdrives', data.gdrives.length);
    expect(report.counts.inputRows).toBe(data.main.length + data.images.length + data.links.length + data.gdrives.length);
    const ids = new Set([...Object.keys(state.persons), ...Object.keys(state.notes), ...Object.keys(state.media)]);
    for (const r of report.rows) for (const i of r.ids) expect(ids.has(i)).toBe(true);
    expect(report.rows.find((r) => r.source === 'Main' && r.row === 17)).toMatchObject({ outcome: 'skipped' });
    expect(report.rows.find((r) => r.source === 'Main' && r.row === 18)).toMatchObject({ outcome: 'duplicate-id', ids: [id('Mahesh Joshi')] });
  });

  it('ranks brothers and sisters in the order of the rows, also a child listed under each parent', () => {
    const order = (parent: string) =>
      Object.values(state.parentLinks)
        .filter((l) => l.parentId === id(parent) && l.siblingRank !== undefined)
        .sort((a, b) => (a.siblingRank as number) - (b.siblingRank as number))
        .map((l) => l.childId);
    const kids = (parent: string) => Object.values(state.parentLinks).filter((l) => l.parentId === id(parent)).length;
    expect(order('Vinayak Joshi')).toEqual([id('Suresh Joshi'), id('Mahesh Joshi'), id('Dilip Vinu Joshi')]);
    for (const p of ['Govind Hari Joshi', 'Suresh Joshi']) expect(order(p)).toHaveLength(kids(p));
    // A merged child counts from the row that listed them under that parent.
    const row = (n: number, person: string, parent: string, spouse = ''): LegacyMainRow => ({ row: n, person, personFull: `${person.replace(/\d/, '')} Testkar`, parent, tooltip: '', spouse, spouseFull: spouse ? `${spouse} Testkar` : '' });
    const m = importLegacy(
      { main: [row(2, 'Pa', '', 'Ma'), row(3, 'Ma', '', 'Pa'), row(4, 'Kid2', 'Ma'), row(5, 'Eldest', 'Pa'), row(6, 'Kid', 'Pa')], images: [], links: [], gdrives: [], warnings: [] },
      opts(),
    ).state;
    const l = lookup(m);
    const rank = (child: string, parent: string) => Object.values(m.parentLinks).find((x) => x.childId === l.id(`${child} Testkar`) && x.parentId === l.id(`${parent} Testkar`))?.siblingRank;
    expect(Object.keys(m.persons)).toHaveLength(4);
    expect([rank('Eldest', 'Pa'), rank('Kid', 'Pa')]).toEqual([1, 2]);
    expect([rank('Kid', 'Ma'), rank('Eldest', 'Ma')]).toEqual([1, 2]);
  });

  it('drops Generation_N placeholders and makes their children roots', () => {
    const all = JSON.stringify(state);
    expect(all).not.toMatch(/Generation/);
    expect(report.droppedPlaceholders).toEqual([
      { source: 'Main', row: 2, key: 'Generation_1', childRows: [] },
      { source: 'Main', row: 3, key: 'Generation_2', childRows: [4] },
    ]);
    expect(parents(id('Govind Hari Joshi'))).toEqual([]);
  });

  it('turns spouses into unions and gives children both parents', () => {
    const govind = id('Govind Hari Joshi');
    const gangubai = id('Gangubai Joshi');
    const u = unionOf(govind, gangubai);
    expect(u).toMatchObject({ kind: 'marriage', status: 'current' });
    for (const child of ['Vinayak Joshi', 'Shobha Joshi']) {
      expect(links(id(child)).map((l) => [l.parentId, l.kind, l.unionId]).sort()).toEqual(
        [
          [govind, 'birth', u?.id],
          [gangubai, 'birth', u?.id],
        ].sort(),
      );
    }
    expect(Object.keys(state.unions)).toHaveLength(5);
  });

  it('links a spouse id that is already a person instead of duplicating it', () => {
    // Row 16 names Neha by id with her married name, so her middle name and Amit's are now computed.
    const neha = id('Neha Joshi');
    const amit = id('Amit Patil');
    expect(Object.values(state.unions).filter((u) => u.partners.includes(neha))).toHaveLength(1);
    expect(unionOf(neha, amit)).toBeDefined();
    expect(report.warnings).toContain('row 16: spouse id "Neha" is a person in the tree whose full name differs from "Neha Amit Patil"; they were linked, not duplicated');
    // The other full name is kept as her married name, not only mentioned in the report.
    expect(names(neha).map((n) => [n.kind, n.primary, n.parts])).toEqual([
      ['birth', true, [{ type: 'given', value: 'Neha' }, { type: 'surname', value: 'Joshi' }]],
      ['married', false, [{ type: 'given', value: 'Neha' }, { type: 'surname', value: 'Patil' }]],
    ]);
    expect(report.warnings).toContain('Neha Suresh Joshi [Neha]: "Neha Amit Patil" (spouse_full in row 16) was stored as her married name');
    // Amit's parent column names Anil, a spouse; his mother is Anil's only wife.
    expect(parents(amit)).toEqual([id('Anil Ramesh Patil'), id('Shobha Joshi')].sort());
  });

  it('merges a child entered under each parent', () => {
    expect(report.merges).toHaveLength(1);
    const m = report.merges[0];
    expect(m?.keys).toEqual(['Rahul', 'Rahul2']);
    expect(m?.rows).toEqual([9, 10]);
    expect(m?.reason).toMatch(/it has a photo/);
    const rahul = id('Rahul Joshi');
    expect(m?.keptId).toBe(rahul);
    const ls = links(rahul);
    expect(ls).toHaveLength(2);
    expect(ls.every((l) => l.kind === 'birth' && l.unionId === unionOf(id('Suresh Joshi'), id('Asha Joshi'))?.id)).toBe(true);
    expect(report.rows.find((r) => r.source === 'Main' && r.row === 10)).toMatchObject({ outcome: 'merged', ids: [rahul] });
    // The dropped record's tooltip moved to the kept person.
    expect(Object.values(state.notes).some((n) => n.personId === rahul && n.body === 'Bengaluru')).toBe(true);
    expect(report.counts.merges).toBe(1);
  });

  it('infers sex from Marathi naming and reports every inference', () => {
    const sexOf = (t: string) => state.persons[id(t)]?.sex;
    expect(sexOf('Govind Hari Joshi')).toBe('male');
    expect(sexOf('Gangubai Joshi')).toBe('female');
    expect(sexOf('Shobha Joshi')).toBe('female');
    expect(sexOf('Anil Ramesh Patil')).toBe('male');
    expect(sexOf('Hari Joshi')).toBe('male');
    for (const t of ['Mahesh Joshi', 'Rahul Joshi', 'Priya Ramesh Kulkarni']) expect(sexOf(t)).toBe('unknown');
    // Neha's married name (row 16's spouse_full) carries her husband's given name.
    expect(sexOf('Neha Joshi')).toBe('female');
    expect(sexOf('Amit Patil')).toBe('male');
    const inferred = new Map(report.inferredSexes.map((s) => [s.personId, s]));
    expect(inferred.get(id('Gangubai Joshi'))?.reasons[0]).toMatch(/her middle name "Govind" is the given name of her husband/);
    expect(inferred.get(id('Shobha Joshi'))?.reasons[0]).toMatch(/alternative middle name "Anil"/);
    expect(inferred.get(id('Hari Joshi'))?.reasons).toEqual(['honorific "Shri"']);
    const known = Object.values(state.persons).filter((p) => p.sex !== 'unknown').length;
    expect(report.inferredSexes).toHaveLength(known);
    expect(report.unknownSexes).toHaveLength(Object.keys(state.persons).length - known);
    expect(report.unknownSexes.every((u) => u.reason === 'no naming evidence')).toBe(true);
  });

  it('leaves computed middle names out and stores the others', () => {
    // Vinayak Govind Joshi: father-name Govind is computed from his father.
    expect(names(id('Vinayak Joshi'))[0]?.parts).toEqual([
      { type: 'given', value: 'Vinayak' },
      { type: 'surname', value: 'Joshi' },
    ]);
    // A wife's husband-name is computed too, and her listed name is her married name.
    const kamala = names(id('Kamala Joshi'));
    expect(kamala.map((n) => [n.kind, n.primary])).toEqual([
      ['married', true],
      ['birth', false],
    ]);
    expect(kamala[1]?.parts).toEqual([
      { type: 'given', value: 'Kamala' },
      { type: 'father-name', value: 'Shankar' },
      { type: 'surname', value: 'Kale' },
    ]);
    const stored = new Map(report.storedMiddleNames.map((m) => [`${m.personId}|${m.value}`, m]));
    expect(stored.get(`${id('Govind Hari Joshi')}|Hari`)?.partType).toBe('father-name');
    expect(stored.get(`${id('Dilip Vinu Joshi')}|Vinu`)?.reason).toMatch(/would show "Vinayak"/);
    expect(stored.has(`${id('Vinayak Joshi')}|Govind`)).toBe(false);
    expect(report.counts.computedMiddleNames).toBeGreaterThanOrEqual(5);
  });

  it('keeps a daughter’s birth name and records her married name', () => {
    const shobha = names(id('Shobha Joshi'));
    expect(shobha.map((n) => n.kind)).toEqual(['birth', 'married']);
    // Both middle names are computed (father's given, husband's given).
    expect(shobha[1]?.parts).toEqual([
      { type: 'given', value: 'Shobha' },
      { type: 'surname', value: 'Patil' },
    ]);
  });

  it('marks "Late" people as deceased', () => {
    expect(state.persons[id('Hari Joshi')]?.living).toBe('deceased');
    expect(names(id('Hari Joshi'))[0]?.parts[0]).toEqual({ type: 'honorific', value: 'Shri' });
  });

  it('creates a person for a parent named in free text', () => {
    const hari = id('Hari Kale');
    expect(parents(id('Ravi Mohan Kale'))).toEqual([hari]);
    expect(report.warnings).toContain('row 13: parent "Hari Kale" is not a person id; a person was created for it');
  });

  it('splits tooltips into contact fields and notes', () => {
    const v = id('Vinayak Joshi');
    const attrs = Object.values(state.attributes).filter((a) => a.personId === v).map((a) => [a.key, a.value]);
    expect(attrs).toEqual([
      ['contact.email', 'vinayak@example.org'],
      ['contact.phone', '+91 98220 12345'],
    ]);
    const notesOf = (pid: Id) => Object.values(state.notes).filter((n) => n.personId === pid).map((n) => n.body);
    expect(notesOf(v)).toEqual(['Pune', 'Obituary in the local paper\nhttps://news.example.com/obituary']);
    expect(notesOf(id('Shobha Joshi'))).toEqual(['Mumbai']);
    expect(notesOf(id('Suresh Joshi'))).toEqual(['notes: Retired teacher']);
    expect(notesOf(id('Mahesh Joshi'))).toEqual(['Nashik']);
    expect(notesOf(id('Dilip Vinu Joshi'))).toEqual([]);
    expect(JSON.stringify(state)).not.toContain('Report Correction');
  });

  it('keeps photos as external media to be copied', () => {
    const media = Object.values(state.media);
    expect(media.map((m) => [m.storageKey, m.mime, m.personIds])).toEqual([
      ['external:https://images.example.com/rahul.png', 'image/png', [id('Rahul Joshi')]],
      ['external:https://images.example.com/asha.jpeg', 'image/jpeg', [id('Asha Joshi')]],
      ['external:https://images.example.com/govind.jpg?size=large', 'image/jpeg', [id('Govind Hari Joshi')]],
      ['external:https://images.example.com/kamala', 'application/octet-stream', [id('Kamala Joshi')]],
    ]);
    expect(media.every((m) => m.kind === 'photo' && m.uploadedBy === OWNER && m.createdAt === NOW)).toBe(true);
    expect(report.warnings.some((w) => /copy them into private storage/.test(w))).toBe(true);
    expect(report.rows.find((r) => r.source === 'images' && r.row === 5)?.outcome).toBe('duplicate');
  });

  it('keeps links to unknown people, albums and unattached rows as tree notes', () => {
    const treeNotes = Object.values(state.notes).filter((n) => n.personId === undefined).map((n) => n.body);
    expect(treeNotes).toEqual(
      expect.arrayContaining([
        'Photo album\nWedding album 1975\nhttps://drive.example.com/folders/abc',
        'Link for "Ghost" (not a person in the tree):\nNot a person\nhttps://example.com/ghost',
        'Photo of "Nobody" (not a person in the tree): https://images.example.com/nobody.jpg',
      ]),
    );
    expect(treeNotes.some((b) => b.startsWith('Row 17 of the legacy Main sheet had no person id'))).toBe(true);
  });

  it('chooses the founding couple of the largest family', () => {
    expect(state.settings.founderIds).toEqual([id('Govind Hari Joshi'), id('Gangubai Joshi')]);
  });

  it('counts what it created', () => {
    const c = report.counts;
    expect(c.persons).toBe(Object.keys(state.persons).length);
    expect(c.unions).toBe(Object.keys(state.unions).length);
    expect(c.parentLinks).toBe(Object.keys(state.parentLinks).length);
    expect(c.media).toBe(4);
    expect(c.notes).toBe(Object.keys(state.notes).length);
  });

  it('renders a Markdown report', () => {
    const md = formatImportReport(report);
    expect(md).toMatch(/^# Legacy family-site import report/);
    expect(md).toContain('## Merged duplicates');
    expect(md).toContain('| Main | 10 | `Rahul2` | merged | 1 |');
    expect(formatImportReport(report, { rows: false })).not.toContain('## Row accounting');
  });

  it('gives the same result from the workbook', async () => {
    const fromBook = importLegacy(await parseLegacyWorkbook(await workbookBytes(syntheticSheets())), opts());
    expect(fromBook.state).toEqual(state);
    expect(fromBook.report).toEqual(report);
  });

  it('is pure: same input, same output, input untouched', () => {
    const input = syntheticData();
    const before = structuredClone(input);
    const a = importLegacy(input, opts());
    expect(input).toEqual(before);
    expect(importLegacy(input, opts())).toEqual(a);
  });
});

const row = (n: number, person: string, personFull: string, parent = '', spouse = '', spouseFull = '', tooltip = ''): LegacyMainRow => ({
  row: n,
  person,
  personFull,
  parent,
  tooltip,
  spouse,
  spouseFull,
});
const data = (main: LegacyMainRow[], extra: Partial<LegacyData> = {}): LegacyData => ({ main, images: [], links: [], gdrives: [], warnings: [], ...extra });

describe('importLegacy rules', () => {
  it('does not guess the second parent when the parent has several spouses', () => {
    const { state, report } = importLegacy(
      data([
        row(2, 'R', 'Ram Hari Joshi', '', 'S1', 'Sita Ram Joshi'),
        row(3, 'R', 'Ram Hari Joshi', '', 'S2', 'Gita Ram Joshi'),
        row(4, 'C', 'Mohan Ram Joshi', 'R'),
      ]),
      opts(),
    );
    expect(validateState(state)).toEqual([]);
    expect(Object.keys(state.unions)).toHaveLength(2);
    const c = Object.values(state.parentLinks).filter((l) => l.unionId === undefined);
    expect(c).toHaveLength(1);
    expect(report.warnings.some((w) => /has 2 spouses, so the other parent is unknown/.test(w))).toBe(true);
    expect(report.warnings.some((w) => /has 2 spouses; their order is unknown/.test(w))).toBe(true);
    expect(report.rows.filter((r) => r.source === 'Main').map((r) => r.outcome)).toEqual(['person', 'duplicate-id', 'person']);
  });

  it('does not merge same-named people whose parents are not a couple', () => {
    const { state, report } = importLegacy(
      data([row(2, 'A', 'Anant Joshi'), row(3, 'B', 'Bhau Joshi'), row(4, 'X', 'Ravi Kale', 'A'), row(5, 'X2', 'Ravi Kale', 'B'), row(6, 'Y', 'Ravi Kale', 'A')]),
      opts(),
    );
    expect(report.merges).toEqual([]);
    expect(Object.keys(state.persons)).toHaveLength(5);
    expect(report.warnings.some((w) => /appears twice under the same parent; not merged/.test(w))).toBe(true);
    expect(report.warnings.some((w) => /parents are not a couple/.test(w))).toBe(true);
  });

  it('keeps the record without a trailing digit when neither has more data', () => {
    const { report } = importLegacy(
      data([row(2, 'P', 'Ram Joshi', '', 'Q', 'Sita Ram Joshi'), row(3, 'Lochan2', 'Lochan Ram Joshi', 'Q'), row(4, 'Lochan', 'Lochan Ram Joshi', 'P')]),
      opts(),
    );
    expect(report.merges[0]?.keys).toEqual(['Lochan', 'Lochan2']);
  });

  it('matches a free-text parent by name when it is unique', () => {
    const { state, report } = importLegacy(data([row(2, 'g1', 'Govind Hari Joshi'), row(3, 'c', 'Vinayak Govind Joshi', 'Govind Hari Joshi')]), opts());
    expect(Object.keys(state.persons)).toHaveLength(2);
    expect(Object.keys(state.parentLinks)).toHaveLength(1);
    expect(report.warnings.some((w) => /matched by name/.test(w))).toBe(true);
  });

  it('refuses self-parents, self-spouses and cycles with a warning', () => {
    const { state, report } = importLegacy(
      data([row(2, 'A', 'Anant Joshi', 'A', 'A', 'Anant Joshi'), row(3, 'B', 'Bal Joshi', 'C'), row(4, 'C', 'Chandu Joshi', 'B')]),
      opts(),
    );
    expect(validateState(state)).toEqual([]);
    expect(Object.keys(state.unions)).toHaveLength(0);
    expect(Object.keys(state.parentLinks)).toHaveLength(1);
    expect(report.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/"A" is listed as their own spouse/),
        expect.stringMatching(/"A" is listed as their own parent/),
        expect.stringMatching(/own ancestor/),
      ]),
    );
  });

  it('can leave partner sexes alone', () => {
    const rows = [row(2, 'A', 'Asha Joshi', '', 'B', 'Ravi Joshi'), row(3, 'C', 'Mohan Ravi Joshi', 'A')];
    // C's middle name makes the father (B, A's only spouse) male; A follows only with partner inference.
    const on = importLegacy(data(rows), opts());
    const off = importLegacy(data(rows), { ...opts(), inferPartnerSex: false });
    const sexes = (s: TreeState) => Object.values(s.persons).map((p) => p.sex).sort();
    expect(sexes(on.state)).toEqual(['female', 'male', 'unknown']);
    expect(sexes(off.state)).toEqual(['male', 'unknown', 'unknown']);
    expect(on.report.inferredSexes.find((s) => s.sex === 'female')?.reasons[0]).toMatch(/partner of .*inferred as male/);
  });

  it('reports conflicting naming evidence and leaves the sex unknown', () => {
    const { state, report } = importLegacy(data([row(2, 'A', 'Smt Ravi Mohan Joshi', '', 'B', 'Asha Ravi Joshi')]), opts());
    const a = Object.values(state.persons)[0];
    expect(a?.sex).toBe('unknown');
    expect(report.unknownSexes.find((u) => u.personId === a?.id)?.reason).toBe('the naming evidence disagrees');
    expect(report.warnings.some((w) => /naming evidence disagrees about sex/.test(w))).toBe(true);
  });

  it('stores a nickname and alternative names from brackets', () => {
    const { state, report } = importLegacy(data([row(2, 'A', 'Anant Govind Joshi (Dada) [Anant G Joshi]')]), opts());
    const ns = Object.values(state.names);
    expect(ns.map((n) => n.kind)).toEqual(['birth', 'alias']);
    expect(ns[0]?.parts).toContainEqual({ type: 'nickname', value: 'Dada' });
    expect(ns[1]?.primary).toBe(false);
    expect(report.warnings.some((w) => /stored as an alternative name/.test(w))).toBe(true);
  });

  it('stores Devanagari names with their script', () => {
    const { state } = importLegacy(data([row(2, 'A', 'अनंत गोविंद जोशी')]), opts());
    expect(Object.values(state.names)[0]).toMatchObject({ script: 'Deva', primary: true });
  });

  it('keeps contact details of several kinds', () => {
    const { state } = importLegacy(data([row(2, 'A', 'Anant Joshi', '', '', '', 'a@example.com, b@example.com 020-25678901')]), opts());
    expect(Object.values(state.attributes).map((a) => [a.key, a.value])).toEqual([
      ['contact.email', 'a@example.com'],
      ['contact.email2', 'b@example.com'],
      ['contact.phone', '020-25678901'],
    ]);
  });

  it('notes the tooltip of a placeholder row and imports its spouse alone', () => {
    const { state, report } = importLegacy(data([row(2, 'Generation_1', 'Generation_1', '', 'W', 'Some Wife', 'Village Wai')]), opts());
    expect(Object.keys(state.persons)).toHaveLength(1);
    expect(Object.values(state.notes).map((n) => n.body)).toEqual(['Tooltip of the legacy placeholder "Generation_1" (row 2): Village Wai']);
    expect(report.rows[0]).toMatchObject({ outcome: 'placeholder-dropped' });
    expect(report.rows[0]?.ids).toHaveLength(2);
  });

  it('handles an empty workbook', () => {
    const { state, report } = importLegacy(data([]), opts());
    expect(validateState(state)).toEqual([]);
    expect(report.rows).toEqual([]);
    expect(state.settings.founderIds).toBeUndefined();
  });

  it('validates its input and options', () => {
    expect(() => importLegacy({} as LegacyData, opts())).toThrow(ImportError);
    expect(() => importLegacy(data([]), { ...opts(), variant: 'india/hi' as never })).toThrow(/unsupported legacy variant/);
    expect(() => importLegacy(data([]), { ...opts(), owner: '' })).toThrow(TypeError);
  });

  it('passes workbook warnings through', () => {
    const { report } = importLegacy(data([], { warnings: ['the workbook has no "links" sheet'] }), opts());
    expect(report.warnings).toEqual(['workbook: the workbook has no "links" sheet']);
  });

  it('always yields a valid tree and accounts for every row (random sheets)', () => {
    const key = fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F', 'Generation_1', 'Generation_2', 'A2', 'B2', '');
    const given = fc.constantFrom('Ram', 'Sita', 'Hari', 'Gita', 'Mohan', 'Asha');
    const full = fc.tuple(given, fc.option(given, { nil: undefined }), fc.constantFrom('Joshi', 'Kale', '')).map((t) => t.filter(Boolean).join(' '));
    const rowArb = fc.record({ person: key, full, parent: fc.oneof(key, full), spouse: fc.oneof(key, fc.constant('')), spouseFull: fc.oneof(full, fc.constant('')), tooltip: fc.constantFrom('', '3', TOOLTIP_PLACEHOLDER, 'Pune', 'x@example.com') });
    fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 14 }), fc.array(fc.record({ person: key, image: fc.constantFrom('', 'https://e.example/a.jpg', 'https://e.example/b') }), { maxLength: 4 }), (rows, imgs) => {
        const input = data(
          rows.map((r, i) => row(i + 2, r.person, r.full, r.parent, r.spouse, r.spouseFull, r.tooltip)),
          { images: imgs.map((r, i) => ({ row: i + 2, ...r })) },
        );
        const { state, report } = importLegacy(input, opts());
        expect(validateState(state)).toEqual([]);
        expect(TreeStateSchema.safeParse(state).success).toBe(true);
        const mainRows = new Set(report.rows.filter((r) => r.source === 'Main').map((r) => r.row));
        expect(mainRows.size).toBe(rows.length);
        expect(report.rows.filter((r) => r.source === 'images')).toHaveLength(imgs.length);
        expect(JSON.stringify(state.persons)).not.toMatch(/Generation/);
        for (const p of Object.values(state.persons)) {
          expect(Object.values(state.parentLinks).filter((l) => l.childId === p.id && l.kind === 'birth').length).toBeLessThanOrEqual(2);
        }
      }),
      { numRuns: 300 },
    );
  });
});
