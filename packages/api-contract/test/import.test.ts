/** The importTree route: its request and response schemas and its larger body cap. Fictional records only. */
import { describe, expect, it } from 'vitest';
import {
  IMPORT_KINDS,
  ImportRecordsSchema,
  ImportTreeRequestSchema,
  ImportTreeResponseSchema,
  MAX_IMPORT_BODY_BYTES,
  MAX_IMPORT_RECORDS,
  MAX_REQUEST_BODY_BYTES,
  ROUTES,
  findRoute,
  maxBodyBytesOf,
  type ImportRecords,
  type RouteDef,
} from '../src/index';
import { attribute, lifeEvent, minimalPerson, name, note, parentLink, person, place, tie, union } from './fixtures';

const empty = (): ImportRecords => ({ persons: [], names: [], parentLinks: [], unions: [], ties: [], events: [], attributes: [], places: [], notes: [] });

function full(): ImportRecords {
  const { claimedBy: _c, ...unclaimed } = person;
  return {
    persons: [unclaimed, minimalPerson],
    names: [name],
    parentLinks: [parentLink],
    unions: [union],
    ties: [tie],
    events: [lifeEvent],
    attributes: [attribute],
    places: [place],
    notes: [note],
  };
}

describe('importTree route', () => {
  it('is POST /trees/:id/import for signed-in users, with its own body cap', () => {
    const route: RouteDef = ROUTES.importTree;
    expect(route).toMatchObject({ method: 'POST', path: '/trees/:id/import', auth: 'session', responseType: 'json' });
    expect(findRoute('POST', '/trees/t1/import')?.name).toBe('importTree');
    expect(maxBodyBytesOf(route)).toBe(MAX_IMPORT_BODY_BYTES);
    expect(MAX_IMPORT_BODY_BYTES).toBeGreaterThan(MAX_REQUEST_BODY_BYTES);
  });

  it('is the only route with a larger body cap', () => {
    for (const [name, route] of Object.entries(ROUTES) as Array<[string, RouteDef]>) {
      if (name === 'importTree') continue;
      expect(route.maxBodyBytes, name).toBeUndefined();
      expect(maxBodyBytesOf(route)).toBe(MAX_REQUEST_BODY_BYTES);
    }
  });

  it('accepts every importable kind and each source', () => {
    for (const source of ['legacy-xlsx', 'spreadsheet', 'gedcom', 'ft-json'] as const) {
      expect(ImportTreeRequestSchema.safeParse({ source, records: full() }).success).toBe(true);
    }
    expect(ImportTreeRequestSchema.safeParse({ source: 'gedcom', records: empty() }).success).toBe(true);
    expect(IMPORT_KINDS).toEqual(['persons', 'names', 'parentLinks', 'unions', 'ties', 'events', 'attributes', 'places', 'notes']);
  });

  it('refuses unknown sources, media and other kinds, and missing kinds', () => {
    expect(ImportTreeRequestSchema.safeParse({ source: 'csv', records: empty() }).success).toBe(false);
    expect(ImportTreeRequestSchema.safeParse({ source: 'gedcom', records: { ...empty(), media: [] } }).success).toBe(false);
    expect(ImportTreeRequestSchema.safeParse({ source: 'gedcom', records: { ...empty(), members: [] } }).success).toBe(false);
    const { notes: _n, ...missing } = empty();
    expect(ImportTreeRequestSchema.safeParse({ source: 'gedcom', records: missing }).success).toBe(false);
    expect(ImportTreeRequestSchema.safeParse({ source: 'gedcom', records: empty(), settings: {} }).success).toBe(false);
  });

  it('refuses malformed records with their path', () => {
    const r = ImportRecordsSchema.safeParse({ ...empty(), persons: [{ ...minimalPerson, sex: 'x' }] });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.path).toEqual(['persons', 0, 'sex']);
  });

  it('refuses deleted records, claimed people and repeated ids', () => {
    const deleted = ImportRecordsSchema.safeParse({ ...empty(), places: [{ ...place, deletedAt: 1 }] });
    expect(deleted.success).toBe(false);
    if (!deleted.success) expect(deleted.error.issues[0]?.path).toEqual(['places', 0, 'deletedAt']);
    const claimed = ImportRecordsSchema.safeParse({ ...empty(), persons: [{ ...minimalPerson, claimedBy: 'u-1' }] });
    expect(claimed.success).toBe(false);
    const twice = ImportRecordsSchema.safeParse({ ...empty(), persons: [minimalPerson, { ...minimalPerson }] });
    expect(twice.success).toBe(false);
    if (!twice.success) expect(twice.error.issues[0]).toMatchObject({ path: ['persons', 1, 'id'] });
    // The same id in two different kinds is fine (separate collections).
    expect(ImportRecordsSchema.safeParse({ ...empty(), persons: [minimalPerson], places: [{ ...place, id: minimalPerson.id }] }).success).toBe(true);
  });

  it('caps the number of records', () => {
    const many = Array.from({ length: MAX_IMPORT_RECORDS + 1 }, (_, i) => ({ id: `pl${i}`, name: 'x' }));
    expect(ImportRecordsSchema.safeParse({ ...empty(), places: many }).success).toBe(false);
    const half = Math.ceil((MAX_IMPORT_RECORDS + 1) / 2);
    const a = Array.from({ length: half }, (_, i) => ({ id: `pl${i}`, name: 'x' }));
    const b = Array.from({ length: half }, (_, i) => ({ id: `no${i}`, body: 'x', authorUserId: 'u', createdAt: 1 }));
    expect(ImportRecordsSchema.safeParse({ ...empty(), places: a, notes: b }).success).toBe(false);
  });

  it('answers counts per kind, the head seq and the number of commits', () => {
    const counts = { persons: 2, names: 1, parentLinks: 1, unions: 1, ties: 1, events: 1, attributes: 1, places: 1, notes: 1 };
    expect(ImportTreeResponseSchema.safeParse({ counts, seq: 7, commits: 2 }).success).toBe(true);
    expect(ImportTreeResponseSchema.safeParse({ counts, seq: 7, commits: 0 }).success).toBe(false);
    expect(ImportTreeResponseSchema.safeParse({ counts: { ...counts, media: 1 }, seq: 7, commits: 1 }).success).toBe(false);
  });
});
