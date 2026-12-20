/**
 * exportTree: the caller's own projection of the tree, as a JSON backup or
 * GEDCOM 7, never more than they may see. Fictional data.
 */
import { describe, expect, it } from 'vitest';
import type { OpBody } from '@ft/core';
import { importGedcom, importJson } from '@ft/import-export/portable';
import { call, signIn } from './helpers';
import { addMember, addPerson, createTree, serverOp } from './tree-helpers';

const secretAttr = (id: string, personId: string, value: string): OpBody => ({
  type: 'entity.put',
  entity: 'attribute',
  value: { id, personId, key: `contact.phone-${id}`, value, sensitivity: 'normal' },
});

async function fixture() {
  const owner = await signIn();
  const viewer = await signIn();
  const id = await createTree(owner, { name: 'Fictional Kulkarni family' });
  await addMember(id, viewer, 'viewer');
  await addPerson(id, owner.user.id, 'p1', { given: 'Asha', surname: 'Kulkarni', birthYear: 1970 });
  await addPerson(id, owner.user.id, 'p2', { given: 'Hiddenname', surname: 'Kulkarni', privacy: { names: 'admins', relationships: 'admins', dates: 'admins' } });
  const secret = `SECRET-${crypto.randomUUID()}`;
  await serverOp(id, owner.user.id, secretAttr('a1', 'p1', secret));
  await serverOp(id, owner.user.id, { type: 'entity.put', entity: 'note', value: { id: 'n1', personId: 'p1', body: `Note ${secret}`, authorUserId: owner.user.id, audience: 'admins', createdAt: Date.now() } });
  return { owner, viewer, id, secret };
}

describe('exportTree', () => {
  it('gives a viewer a JSON backup of their projection only', async () => {
    const { owner, viewer, id, secret } = await fixture();
    const res = await call('exportTree', { auth: viewer.web, params: { id } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toMatch(/^application\/json/);
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="Fictional-Kulkarni-family\.json"$/);
    expect(res.text).not.toContain(secret);
    expect(res.text).not.toContain('Hiddenname');
    const state = importJson(res.text);
    expect(state.persons.p1).toBeDefined();
    expect(state.attributes.a1).toBeUndefined();
    expect(state.notes.n1).toBeUndefined();
    expect(state.names['p2-name']).toBeUndefined();
    expect(state.settings.name).toBe('Fictional Kulkarni family');

    // The owner's export holds everything they may see.
    const full = await call('exportTree', { auth: owner.native, params: { id }, query: { format: 'json' } });
    expect(full.text).toContain(secret);
    expect(importJson(full.text).names['p2-name']).toBeDefined();
  });

  it('gives GEDCOM 7 without hidden values', async () => {
    const { owner, viewer, id, secret } = await fixture();
    const res = await call('exportTree', { auth: viewer.web, params: { id }, query: { format: 'gedcom' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toMatch(/^text\/vnd\.familysearch\.gedcom/);
    expect(res.headers.get('Content-Disposition')).toMatch(/\.ged"$/);
    expect(res.text.startsWith('0 HEAD')).toBe(true);
    expect(res.text).toContain('Asha');
    expect(res.text).not.toContain(secret);
    expect(res.text).not.toContain('Hiddenname');
    expect(Object.keys(importGedcom(res.text, { owner: viewer.user.id, now: Date.now(), treeName: 'x' }).state.persons).length).toBeGreaterThanOrEqual(1);
    const full = await call('exportTree', { auth: owner.web, params: { id }, query: { format: 'gedcom' } });
    expect(full.text).toContain('Hiddenname');
  });

  it('tells non-members nothing and validates the format', async () => {
    const { id } = await fixture();
    const stranger = await signIn();
    const a = (await call('exportTree', { auth: stranger.web, params: { id } })).error('not-found');
    const b = (await call('exportTree', { auth: stranger.web, params: { id: 'no-such-tree' } })).error('not-found');
    expect(a).toEqual(b);
    (await call('exportTree', { params: { id } })).error('unauthorized');
    (await call('exportTree', { auth: stranger.web, params: { id }, query: { format: 'xml' } })).error('validation-failed');
  });
});

describe('the Worker bundle', () => {
  it('imports @ft/import-export only through its portable entry point (no exceljs)', () => {
    const sources = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(10);
    for (const [file, text] of Object.entries(sources)) {
      expect(text, file).not.toMatch(/from '@ft\/import-export'/);
      expect(text, file).not.toMatch(/from '@ft\/import-export\/(?!portable')/);
      expect(text, file).not.toMatch(/exceljs/);
    }
  });
});
