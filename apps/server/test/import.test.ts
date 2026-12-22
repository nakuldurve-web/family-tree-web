/**
 * importTree (POST /trees/:id/import): the owner loads a family file's records,
 * converted on the client, into a new, empty tree. All people are fictional.
 */
import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_BODY_BYTES, MAX_REQUEST_BODY_BYTES, type ImportRecords } from '@ft/api-contract';
import type { OpBody, TreeState } from '@ft/core';
import { exportJson, importGedcom, importJson, toImportRecords } from '@ft/import-export/portable';
import { call, raw, signIn, APP_ORIGIN, type SignedIn } from './helpers';
import { addMember, addPerson, auditRows, commitLog, createTree, engineOf, frameBytes, headSeq, liveClient, serverOp, settled } from './tree-helpers';
import { IMPORT_BATCH_BYTES } from '../src/tree/import';

const NOW = Date.UTC(2026, 0, 15);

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
  '2 PLAC Pune',
  '0 @I2@ INDI',
  '1 NAME Meena /Fictionalkar/',
  '1 SEX F',
  '0 @I3@ INDI',
  '1 NAME Kiran /Fictionalkar/',
  '1 SEX M',
  '1 NOTE Plays the fictional sitar.',
  '0 @I4@ INDI',
  '1 NAME Leela /Fictionalkar/',
  '1 SEX F',
  '0 @F1@ FAM',
  '1 HUSB @I1@',
  '1 WIFE @I2@',
  '1 CHIL @I3@',
  '1 CHIL @I4@',
  '1 MARR',
  '2 DATE 1975',
  '0 TRLR',
  '',
].join('\n');

/** The records a browser would send for the GEDCOM above, as `who` (authors as the file gave them unless rewritten). */
function gedcomRecords(owner: string): ImportRecords {
  const { state } = importGedcom(GEDCOM, { owner, now: NOW, treeName: 'Fictional' });
  return toImportRecords(state, owner).records;
}

const empty = (): ImportRecords => ({ persons: [], names: [], parentLinks: [], unions: [], ties: [], events: [], attributes: [], places: [], notes: [] });

async function importInto(treeId: string, who: SignedIn, records: ImportRecords, source: 'gedcom' | 'legacy-xlsx' | 'ft-json' = 'gedcom') {
  return call('importTree', { auth: who.web, params: { id: treeId }, body: { source, records } });
}

/** A fictional family of `n` people: each with a name and a birth event, a parent link to an earlier person, a couple every tenth person. */
function bigFamily(n: number, owner: string): ImportRecords {
  const r = empty();
  r.places.push({ id: 'pl-1', name: 'Fictional town' });
  for (let i = 0; i < n; i++) {
    const p = `p-${i}`;
    r.persons.push({ id: p, sex: i % 2 ? 'male' : 'female', living: i < n - 200 ? 'deceased' : 'living', createdBy: owner, createdAt: NOW });
    r.names.push({ id: `n-${i}`, personId: p, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: `Fictional${i}` }, { type: 'surname', value: `Family${i % 41}` }], primary: true });
    r.events.push({ id: `e-${i}`, personId: p, type: 'birth', placeId: 'pl-1', date: { parts: { calendar: 'gregorian', year: 1800 + Math.floor(i / 10), month: 1 + (i % 12), day: 1 + (i % 28) } } });
    if (i > 0) r.parentLinks.push({ id: `l-${i}`, childId: p, parentId: `p-${Math.floor((i - 1) / 2)}`, kind: 'birth' });
    if (i % 10 === 1 && i + 1 < n) r.unions.push({ id: `u-${i}`, partners: [p, `p-${i + 1}`], kind: 'marriage', status: 'current' });
  }
  return r;
}

describe('importTree', () => {
  it('loads the records into an empty tree, as the owner, and audits counts only', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const records = gedcomRecords(owner.user.id);
    const res = await importInto(id, owner, records);
    const body = res.ok();
    expect(body.counts).toMatchObject({ persons: 4, unions: 1, parentLinks: 4 });
    expect(body.commits).toBe(1);
    expect(body.seq).toBe(await headSeq(id));
    const state = await engineOf(id, (e) => e.state);
    expect(Object.keys(state.persons)).toHaveLength(4);
    expect(Object.values(state.names).map((n) => n.parts.find((p) => p.type === 'given')?.value).sort()).toEqual(['Anil', 'Kiran', 'Leela', 'Meena']);
    // Settings are untouched.
    expect(state.settings.name).toMatch(/^Fictional family/);
    expect(state.settings.defaultVariant).toBe('india/mr');
    // A server op by the owner in the log.
    const log = await commitLog(id);
    expect(log.at(-1)).toMatchObject({ source: 'server', actor: owner.user.id, type: 'batch' });
    const audit = await auditRows('tree.imported', id);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor_user_id).toBe(owner.user.id);
    const detail = JSON.parse(audit[0]?.detail_json ?? '{}') as Record<string, unknown>;
    expect(detail).toMatchObject({ source: 'gedcom', counts: { persons: 4 }, commits: 1 });
    expect(audit[0]?.detail_json).not.toMatch(/Anil|Fictionalkar|sitar/);
  });

  it('rewrites authorship to the importer', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const records = gedcomRecords('someone-else');
    records.persons = records.persons.map((p) => ({ ...p, createdBy: 'someone-else' }));
    records.notes = records.notes.map((n) => ({ ...n, authorUserId: 'someone-else' }));
    const pid = records.persons[0]?.id as string;
    records.attributes.push(
      { id: 'a-theirs', personId: pid, key: 'india.gotra', value: 'Fictional', sensitivity: 'special', consent: { grantedBy: 'someone-else', at: NOW } },
      { id: 'a-mine', personId: pid, key: 'custom.hobby', value: 'Chess', sensitivity: 'special', consent: { grantedBy: owner.user.id, at: NOW } },
    );
    expect(records.notes.length).toBeGreaterThan(0);
    (await importInto(id, owner, records)).ok();
    const state = await engineOf(id, (e) => e.state);
    expect(Object.values(state.persons).every((p) => p.createdBy === owner.user.id)).toBe(true);
    expect(Object.values(state.notes).every((n) => n.authorUserId === owner.user.id)).toBe(true);
    expect(state.attributes['a-theirs']?.consent).toBeUndefined();
    expect(state.attributes['a-mine']?.consent).toEqual({ grantedBy: owner.user.id, at: NOW });
  });

  it('puts references within a kind (guardians, names in another script) in any order', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const r = empty();
    const by = owner.user.id;
    // The guardian comes after the ward, and the original name after its variant.
    r.persons.push({ id: 'ward', sex: 'female', living: 'living', managedBy: ['guardian'], createdBy: by, createdAt: NOW });
    r.persons.push({ id: 'guardian', sex: 'male', living: 'living', createdBy: by, createdAt: NOW });
    r.names.push({ id: 'n-deva', personId: 'guardian', kind: 'birth', script: 'Deva', parts: [{ type: 'given', value: 'अनिल' }], primary: true, variantOf: 'n-latn' });
    r.names.push({ id: 'n-latn', personId: 'guardian', kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: 'Anil' }], primary: true });
    r.parentLinks.push({ id: 'l-1', childId: 'ward', parentId: 'guardian', kind: 'birth' });
    (await importInto(id, owner, r)).ok();
    const state = await engineOf(id, (e) => e.state);
    expect(state.persons.ward?.managedBy).toEqual(['guardian']);
    expect(state.names['n-deva']?.variantOf).toBe('n-latn');
  });

  it('is for the owner only', async () => {
    const owner = await signIn();
    const admin = await signIn();
    const stranger = await signIn();
    const id = await createTree(owner);
    await addMember(id, admin, 'admin');
    const records = gedcomRecords(owner.user.id);
    (await importInto(id, admin, records)).error('forbidden');
    (await importInto(id, stranger, records)).error('not-found');
    (await call('importTree', { params: { id }, body: { source: 'gedcom', records } })).error('unauthorized');
    expect(Object.keys(await engineOf(id, (e) => e.state.persons))).toHaveLength(0);
    (await importInto(id, owner, records)).ok();
  });

  it('only goes into an empty tree', async () => {
    const owner = await signIn();
    const records = gedcomRecords(owner.user.id);

    const withPerson = await createTree(owner);
    expect(await addPerson(withPerson, owner.user.id, 'p-existing', { given: 'Existing' })).toMatchObject({ kind: 'applied' });
    expect((await importInto(withPerson, owner, records)).error('conflict').error.message).toMatch(/already has people/);

    // A deleted person counts too: its id and history stay in the tree.
    const withDeleted = await createTree(owner);
    await addPerson(withDeleted, owner.user.id, 'p-gone');
    expect(await serverOp(withDeleted, owner.user.id, { type: 'entity.delete', entity: 'person', id: 'p-gone' })).toMatchObject({ kind: 'applied' });
    (await importInto(withDeleted, owner, records)).error('conflict');

    // So does a place, and a pending suggestion.
    const withPlace = await createTree(owner);
    await serverOp(withPlace, owner.user.id, { type: 'entity.put', entity: 'place', value: { id: 'pl-x', name: 'Somewhere' } });
    (await importInto(withPlace, owner, records)).error('conflict');

    const withSuggestion = await createTree(owner);
    const contributor = await signIn();
    await addMember(withSuggestion, contributor, 'contributor');
    const suggestion: OpBody = {
      type: 'suggestion.create',
      suggestion: {
        id: 's-1',
        authorUserId: contributor.user.id,
        ops: [{ type: 'entity.put', entity: 'place', value: { id: 'pl-y', name: 'Elsewhere' } }],
        status: 'pending',
        createdAt: Date.now(),
      },
    };
    expect(await serverOp(withSuggestion, contributor.user.id, suggestion)).toMatchObject({ kind: 'applied' });
    expect((await importInto(withSuggestion, owner, records)).error('conflict').error.message).toMatch(/suggestions/);

    // And a tree that has had an import.
    const imported = await createTree(owner);
    (await importInto(imported, owner, records)).ok();
    (await importInto(imported, owner, gedcomRecords(owner.user.id))).error('conflict');
  });

  it('refuses records that break tree rules, listing the problems, and stores nothing', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const records = gedcomRecords(owner.user.id);
    records.parentLinks.push({ id: 'l-dangling', childId: records.persons[0]?.id as string, parentId: 'p-missing', kind: 'birth' });
    records.names.push({ id: 'n-orphan', personId: 'p-nobody', kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: 'Ghost' }], primary: true });
    const err = (await importInto(id, owner, records)).error('validation-failed').error;
    expect(err.message).toMatch(/tree rule/);
    const issues = (err.issues ?? []).map((i) => i.message).join('\n');
    expect(issues).toMatch(/l-dangling/);
    expect(issues).toMatch(/n-orphan/);
    expect(issues).not.toMatch(/Ghost/);
    expect(Object.keys(await engineOf(id, (e) => e.state.persons))).toHaveLength(0);

    // A cycle (someone their own ancestor).
    const cyc = empty();
    for (const p of ['c1', 'c2']) cyc.persons.push({ id: p, sex: 'male', living: 'unknown', createdBy: owner.user.id, createdAt: NOW });
    cyc.parentLinks.push({ id: 'cl1', childId: 'c1', parentId: 'c2', kind: 'birth' }, { id: 'cl2', childId: 'c2', parentId: 'c1', kind: 'birth' });
    (await importInto(id, owner, cyc)).error('validation-failed');

    // Nothing to import.
    (await importInto(id, owner, empty())).error('validation-failed');
    // Kinds that are not imported are refused by the contract.
    (await call('importTree', { auth: owner.web, params: { id }, rawBody: { source: 'gedcom', records: { ...empty(), media: [] } } })).error('validation-failed');
    // Deleted records are refused too.
    const deleted = gedcomRecords(owner.user.id);
    deleted.persons[0] = { ...(deleted.persons[0] as ImportRecords['persons'][number]), deletedAt: NOW };
    (await importInto(id, owner, deleted)).error('validation-failed');
    expect(Object.keys(await engineOf(id, (e) => e.state.persons))).toHaveLength(0);
    // Still empty: a valid import works afterwards.
    (await importInto(id, owner, gedcomRecords(owner.user.id))).ok();
  });

  it('accepts a body above the 1 MB default up to its own cap, and no larger', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const declared = await call('importTree', {
      auth: owner.web,
      params: { id },
      rawBody: '{}',
      headers: { 'Content-Length': String(MAX_IMPORT_BODY_BYTES + 1) },
    });
    declared.error('payload-too-large');
    // Streamed without a length: cut off while reading.
    const chunk = new TextEncoder().encode(' '.repeat(1 << 20));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (sent > MAX_IMPORT_BODY_BYTES + chunk.length) ctrl.close();
        else {
          ctrl.enqueue(chunk);
          sent += chunk.length;
        }
      },
    });
    const streamed = await raw(`/trees/${id}/import`, {
      method: 'POST',
      headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
      body: stream,
      // @ts-expect-error: workerd needs duplex for a streamed request body
      duplex: 'half',
    });
    streamed.error('payload-too-large');
    // Other routes keep the 1 MB default.
    const big = 'x'.repeat(MAX_REQUEST_BODY_BYTES + 10);
    (await call('createTree', { auth: owner.web, rawBody: JSON.stringify({ name: big, packs: [], defaultVariant: '' }) })).error('payload-too-large');
    expect(Object.keys(await engineOf(id, (e) => e.state.persons))).toHaveLength(0);
  });

  it('reaches a connected sync client', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    const a = await liveClient(id, owner);
    const b = await liveClient(id, viewer, { as: 'native' });
    try {
      await settled(a);
      await settled(b);
      const res = (await importInto(id, owner, gedcomRecords(owner.user.id))).ok();
      await settled(a, res.seq);
      await settled(b, res.seq);
      expect(Object.keys(a.client.state.persons)).toHaveLength(4);
      // The viewer sees the people (projection applied), names included.
      expect(Object.keys(b.client.state.persons).length).toBeGreaterThan(0);
      expect(Object.values(b.client.state.names).some((n) => n.parts.some((p) => p.value === 'Kiran'))).toBe(true);
    } finally {
      a.stop();
      b.stop();
    }
  });

  it('can be exported again, and a JSON backup of one tree imports into another', async () => {
    const owner = await signIn();
    const first = await createTree(owner);
    (await importInto(first, owner, gedcomRecords(owner.user.id))).ok();
    const json = await call('exportTree', { auth: owner.web, params: { id: first }, query: { format: 'json' } });
    expect(json.status).toBe(200);
    const backup = importJson(json.text);
    expect(Object.keys(backup.persons)).toHaveLength(4);
    const ged = await call('exportTree', { auth: owner.web, params: { id: first }, query: { format: 'gedcom' } });
    expect(ged.status).toBe(200);
    expect(importGedcom(ged.text, { owner: owner.user.id, now: NOW, treeName: 'x' }).report.counts.persons).toBe(4);

    // The backup, as another user's import into their own new tree.
    const other = await signIn();
    const second = await createTree(other);
    const prepared = toImportRecords(backup, other.user.id);
    const res = (await importInto(second, other, prepared.records, 'ft-json')).ok();
    expect(res.counts).toEqual(prepared.counts);
    const state: TreeState = await engineOf(second, (e) => e.state);
    expect(Object.values(state.persons).every((p) => p.createdBy === other.user.id)).toBe(true);
    // Round trip: same people and links.
    expect(exportJson(state, NOW).length).toBeGreaterThan(0);
    expect(Object.keys(state.parentLinks).sort()).toEqual(Object.keys(backup.parentLinks).sort());
  });

  it('imports 2,000 people in several commits within limits', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const records = bigFamily(2000, owner.user.id);
    const bodyBytes = new TextEncoder().encode(JSON.stringify({ source: 'gedcom', records })).length;
    expect(bodyBytes).toBeGreaterThan(MAX_REQUEST_BODY_BYTES);
    const c = await liveClient(id, owner);
    try {
      await settled(c);
      const started = Date.now();
      const res = (await importInto(id, owner, records)).ok();
      const took = Date.now() - started;
      expect(res.counts).toMatchObject({ persons: 2000, names: 2000, events: 2000, parentLinks: 1999, places: 1 });
      expect(res.commits).toBeGreaterThan(1);
      expect(res.commits).toBeLessThanOrEqual(Math.ceil(bodyBytes / IMPORT_BATCH_BYTES) + 2);
      expect(took).toBeLessThan(30_000);
      await settled(c, res.seq);
      expect(Object.keys(c.client.state.persons)).toHaveLength(2000);
      // Every frame the client got fits one sync message.
      for (const f of c.frames) expect(frameBytes(f)).toBeLessThanOrEqual(1_000_000);
      console.log(`[import test] 2,000 people: ${(bodyBytes / 1e6).toFixed(2)} MB body, ${res.commits} commits, ${took} ms`);
    } finally {
      c.stop();
    }
  });

  it('gives back the order the file listed children in, to those who can edit', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    // Ids in the opposite order of the file, no ranks and no dates: only the file's order tells.
    const r = empty();
    for (const p of ['pa', 'z', 'm', 'a', 'gone']) r.persons.push({ id: p, sex: 'unknown', living: 'living', createdBy: owner.user.id, createdAt: NOW });
    for (const c of ['z', 'm', 'gone', 'a']) r.parentLinks.push({ id: `l-${c}`, childId: c, parentId: 'pa', kind: 'birth' });
    (await importInto(id, owner, r)).ok();
    const get = (who: SignedIn) => call('importOrder', { auth: who.web, params: { id } });
    expect((await get(owner)).ok()).toEqual({ groups: [{ parentId: 'pa', childIds: ['z', 'm', 'gone', 'a'] }] });
    await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'person', id: 'gone' });
    await addPerson(id, owner.user.id, 'later');
    expect((await get(owner)).ok()).toEqual({ groups: [{ parentId: 'pa', childIds: ['z', 'm', 'a'] }] });

    const viewer = await signIn();
    await addMember(id, viewer, 'viewer');
    (await get(viewer)).error('forbidden');
    (await get(await signIn())).error('not-found');
    const plain = await createTree(owner);
    expect((await call('importOrder', { auth: owner.web, params: { id: plain } })).ok()).toEqual({ groups: [] });
  });

  it('is rate limited per user', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    let last;
    for (let i = 0; i < 21; i++) last = await importInto(id, owner, empty());
    last?.error('rate-limited');
  });
});
