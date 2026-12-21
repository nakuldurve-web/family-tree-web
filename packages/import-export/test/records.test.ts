/** toImportRecords: from an imported state to the importTree route's records. Fictional people only. */
import { describe, expect, it } from 'vitest';
import { ImportRecordsSchema } from '@ft/api-contract';
import { validateState, type TreeState } from '@ft/core';
import { exportJson, importGedcom, importJson, toImportRecords } from '../src';
import { NOW, OWNER, counterIds, richTree } from './helpers';

const IMPORTER = 'user-importer';

/** The records as a state of their own (the tree they would make). */
function asState(base: TreeState, r: ReturnType<typeof toImportRecords>['records']): TreeState {
  const by = <T extends { id: string }>(l: T[]) => Object.fromEntries(l.map((x) => [x.id, x]));
  return {
    ...base,
    persons: by(r.persons),
    names: by(r.names),
    parentLinks: by(r.parentLinks),
    unions: by(r.unions),
    ties: by(r.ties),
    events: by(r.events),
    attributes: by(r.attributes),
    places: by(r.places),
    notes: by(r.notes),
    media: {},
    termOverrides: {},
    claims: {},
    suggestions: {},
    // The importing tree keeps its own settings (founders are chosen there).
    settings: { ...base.settings, founderIds: [] },
  };
}

describe('toImportRecords', () => {
  it('keeps the nine kinds, drops media and term overrides, and passes the wire schema', () => {
    const s = richTree();
    s.termOverrides.to1 = { id: 'to1', scope: 'family', path: 'F', variant: 'india/mr', term: 'Anna' };
    const p = toImportRecords(s, IMPORTER);
    expect(p.skipped).toMatchObject({ media: Object.keys(s.media).length, termOverrides: 1, deleted: 0 });
    expect(p.skipped.media).toBeGreaterThan(0);
    expect(p.counts.persons).toBe(Object.keys(s.persons).length);
    expect(p.counts.names).toBe(Object.keys(s.names).length);
    expect(Object.keys(p.records).sort()).toEqual(['attributes', 'events', 'names', 'notes', 'parentLinks', 'persons', 'places', 'ties', 'unions']);
    const parsed = ImportRecordsSchema.safeParse(p.records);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 3))).toBe(true);
    expect(validateState(asState(s, p.records))).toEqual([]);
  });

  it('makes the importer the author of everything', () => {
    const s = richTree();
    const anyPerson = Object.keys(s.persons)[0] as string;
    s.persons[anyPerson] = { ...(s.persons[anyPerson] as TreeState['persons'][string]), createdBy: 'someone-else' };
    s.notes.nx = { id: 'nx', body: 'A fictional note', authorUserId: 'someone-else', createdAt: NOW };
    const p = toImportRecords(s, IMPORTER);
    expect(p.records.persons.every((x) => x.createdBy === IMPORTER && x.claimedBy === undefined)).toBe(true);
    expect(p.records.notes.every((n) => n.authorUserId === IMPORTER)).toBe(true);
    // Consent given by the tree's old owner is not the importer's: dropped.
    expect(s.attributes.a1?.consent?.grantedBy).toBe(OWNER);
    expect(p.records.attributes.find((a) => a.id === 'a1')?.consent).toBeUndefined();
    // The importer's own consent stays.
    expect(toImportRecords(s, OWNER).records.attributes.find((a) => a.id === 'a1')?.consent).toEqual({ grantedBy: OWNER, at: NOW });
  });

  it('drops claims and deleted records with what only belonged to them', () => {
    const s = richTree();
    const [a, b] = Object.keys(s.persons) as [string, string];
    s.persons[a] = { ...(s.persons[a] as TreeState['persons'][string]), claimedBy: 'u-x', deletedAt: NOW };
    s.persons[b] = { ...(s.persons[b] as TreeState['persons'][string]), managedBy: [a] };
    const p = toImportRecords(s, IMPORTER);
    expect(p.records.persons.find((x) => x.id === a)).toBeUndefined();
    expect(p.records.persons.find((x) => x.id === b)?.managedBy).toBeUndefined();
    expect(p.records.names.some((n) => n.personId === a)).toBe(false);
    expect(p.records.parentLinks.some((l) => l.childId === a || l.parentId === a)).toBe(false);
    expect(p.records.unions.some((u) => u.partners.includes(a))).toBe(false);
    expect(p.skipped.deleted).toBeGreaterThan(1);
    expect(validateState(asState(s, p.records))).toEqual([]);
    expect(ImportRecordsSchema.safeParse(p.records).success).toBe(true);
  });

  it('works on what each importer gives (GEDCOM, JSON backup)', () => {
    const ged = ['0 HEAD', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8', '0 @I1@ INDI', '1 NAME Anil /Fictionalkar/', '1 SEX M', '0 @I2@ INDI', '1 NAME Meena /Fictionalkar/', '1 SEX F', '0 @I3@ INDI', '1 NAME Kiran /Fictionalkar/', '0 @F1@ FAM', '1 HUSB @I1@', '1 WIFE @I2@', '1 CHIL @I3@', '0 TRLR', ''].join('\n');
    const g = importGedcom(ged, { owner: IMPORTER, now: NOW, treeName: 'x', newId: counterIds('g') });
    const pg = toImportRecords(g.state, IMPORTER);
    expect(pg.counts).toMatchObject({ persons: 3, unions: 1, parentLinks: 2 });
    expect(ImportRecordsSchema.safeParse(pg.records).success).toBe(true);
    const back = importJson(exportJson(richTree(), NOW));
    expect(toImportRecords(back, IMPORTER).counts.persons).toBe(Object.keys(back.persons).length);
  });
});

describe('externalPhotos', () => {
  it("lists the old site's photo links by imported person, and nothing else", async () => {
    const { importLegacy } = await import('../src');
    const { syntheticData } = await import('./legacy-fixture');
    const { state } = importLegacy(syntheticData(), { owner: OWNER, now: NOW, treeName: 'Fictional', variant: 'india/mr', newId: counterIds() });
    const photos = (await import('../src')).externalPhotos(state);
    expect(photos.length).toBeGreaterThan(0);
    for (const p of photos) {
      expect(p.url).toMatch(/^https:\/\/images\.example\.com\//);
      expect(p.personIds.length).toBeGreaterThan(0);
      for (const pid of p.personIds) expect(state.persons[pid]).toBeDefined();
      expect(state.media[p.mediaId]?.storageKey).toBe(`external:${p.url}`);
    }
    // The records sent to the server keep the people's ids, so a photo's people are found in the new tree.
    const sent = new Set(toImportRecords(state, OWNER).records.persons.map((x) => x.id));
    for (const p of photos) for (const pid of p.personIds) expect(sent.has(pid)).toBe(true);
    // The duplicate row and the row naming nobody are not photos of anyone.
    expect(new Set(photos.map((p) => p.url)).size).toBe(photos.length);
    expect(photos.some((p) => p.url.includes('nobody'))).toBe(false);
  });

  it('skips private-storage media, deleted items and non-web links', async () => {
    const { externalPhotos } = await import('../src');
    const s = richTree();
    s.media.ext1 = { id: 'ext1', kind: 'photo', storageKey: 'external:https://images.example.com/a.jpg', mime: 'image/jpeg', bytes: 0, personIds: ['sita'], uploadedBy: OWNER, createdAt: NOW };
    s.media.ext2 = { ...s.media.ext1, id: 'ext2', storageKey: 'external:javascript:alert(1)' };
    s.media.ext3 = { ...s.media.ext1, id: 'ext3', deletedAt: NOW };
    expect(externalPhotos(s)).toEqual([{ mediaId: 'ext1', personIds: ['sita'], url: 'https://images.example.com/a.jpg' }]);
  });
});
