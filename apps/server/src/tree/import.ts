/**
 * Importing a family file into a new, empty tree (the importTree route; the
 * TreeDO's importRecords RPC). The browser converts the file (legacy
 * family-site workbook, GEDCOM or a JSON backup) into records; this module
 * turns those records into the server ops that load them, without trusting
 * anything the client said:
 *
 * - the tree must be empty: no record of an importable kind (deleted ones
 *   included, so ids and history cannot collide) and no media, and no pending
 *   suggestion (whose ops could name ids the import is about to use);
 * - authorship is the importer's: Person.createdBy and Note.authorUserId are
 *   rewritten to them, and an Attribute.consent is kept only when it is
 *   recorded in their name (core's AUTHORSHIP_FIELDS rule); `claimedBy` never
 *   survives (claims are made in the tree);
 * - every record must fit a storage row, and the merged state must pass core's
 *   validateState (the first problems are reported, by record id: issue
 *   messages name ids and fields, never names or other values);
 * - the records are applied as `batch` bodies of entity.put (and, for the two
 *   references a record can make to its own kind, Person.managedBy and
 *   Name.variantOf, an entity.patch afterwards), ordered so every reference
 *   exists when a record is put, and split so each batch fits one sync message
 *   with room to spare. Every batch is applied to a copy of the state first
 *   (`applyOp`, the engine's own function), so a batch the engine would refuse
 *   is found before the first one is committed.
 *
 * Nothing here logs: the records are personal data.
 */
import { applyOp, OpError, validateState, type Attribute, type Id, type Name, type Note, type OpBody, type ParentLink, type Person, type TreeState, type UserId } from '@ft/core';
import {
  IMPORT_KINDS,
  MAX_MESSAGE_BYTES,
  MAX_REPORTED_ISSUES,
  utf8ByteLength,
  type ApiIssue,
  type ImportOrderResponse,
  type ImportKind,
  type ImportRecords,
  type ImportTreeCounts,
} from '@ft/api-contract';
import { encodeRecord } from './store';

/**
 * Target size of one import batch, in UTF-8 bytes of its JSON body. Well under
 * MAX_MESSAGE_BYTES, so the op's envelope (opId, actor, hlc, seq) and a
 * viewer's projection of it always fit one sync message, and each commit stays
 * a modest amount of work for the Durable Object and for clients.
 */
export const IMPORT_BATCH_BYTES = 512 * 1024;

/** Collections an import fills, by the entity kind of their records. */
const ENTITY_OF: { readonly [K in ImportKind]: 'person' | 'name' | 'parentLink' | 'union' | 'tie' | 'event' | 'attribute' | 'place' | 'note' } = {
  persons: 'person',
  names: 'name',
  parentLinks: 'parentLink',
  unions: 'union',
  ties: 'tie',
  events: 'event',
  attributes: 'attribute',
  places: 'place',
  notes: 'note',
};

/** The order records are put in: every kind after the kinds it refers to. */
const PUT_ORDER: readonly ImportKind[] = ['places', 'persons', 'names', 'unions', 'parentLinks', 'ties', 'events', 'attributes', 'notes'];

export interface ImportPlan {
  ok: true;
  /** The bodies to submit, in order (each a `batch`). */
  batches: OpBody[];
  counts: ImportTreeCounts;
}

export interface ImportRefusal {
  ok: false;
  code: 'conflict' | 'validation-failed';
  message: string;
  issues?: ApiIssue[];
}

/** Why the tree cannot take an import, or null when it is empty enough. */
export function notEmptyReason(state: TreeState): string | null {
  if (Object.keys(state.persons).length > 0) return 'the tree already has people (an import only goes into a new, empty tree)';
  for (const kind of IMPORT_KINDS) {
    if (Object.keys(state[kind]).length > 0) return 'the tree already has records (an import only goes into a new, empty tree)';
  }
  if (Object.keys(state.media).length > 0) return 'the tree already has photos or documents (an import only goes into a new, empty tree)';
  if (Object.values(state.suggestions).some((s) => s.status === 'pending')) return 'the tree has suggestions waiting for review';
  return null;
}

/** The records with authorship rewritten to `actor` (see the module doc). New objects; the input is not changed. */
export function sanitizeRecords(records: ImportRecords, actor: UserId): ImportRecords {
  const persons = records.persons.map((p): Person => {
    const { claimedBy: _claimedBy, ...rest } = p as Person;
    return { ...rest, createdBy: actor };
  });
  const notes = records.notes.map((n): Note => ({ ...(n as Note), authorUserId: actor }));
  const attributes = records.attributes.map((a): Attribute => {
    const { consent, ...rest } = a as Attribute;
    return consent !== undefined && consent.grantedBy === actor ? { ...rest, consent } : rest;
  });
  return { ...records, persons, notes, attributes } as ImportRecords;
}

const keyed = <T extends { id: Id }>(list: readonly T[]): Record<Id, T> => {
  const out: Record<Id, T> = {};
  for (const r of list) Object.defineProperty(out, r.id, { value: r, enumerable: true, writable: true, configurable: true });
  return out;
};

function countsOf(r: ImportRecords): ImportTreeCounts {
  const out = {} as ImportTreeCounts;
  for (const kind of IMPORT_KINDS) out[kind] = r[kind].length;
  return out;
}

function invalid(message: string, issues: ApiIssue[]): ImportRefusal {
  return { ok: false, code: 'validation-failed', message, issues: issues.slice(0, MAX_REPORTED_ISSUES) };
}

/** Per parent, the children `links` (in file order) gave them who are still theirs in `state`; parents with two or more only. */
export function importOrderGroups(links: readonly ParentLink[], state: TreeState): ImportOrderResponse['groups'] {
  const active = (id: Id): boolean => state.persons[id] !== undefined && state.persons[id].deletedAt === undefined;
  const now = new Set<string>();
  for (const l of Object.values(state.parentLinks)) if (l.deletedAt === undefined && active(l.childId) && active(l.parentId)) now.add(`${l.parentId}\u0000${l.childId}`);
  const groups = new Map<Id, ParentLink[]>();
  for (const l of links) {
    if (!now.delete(`${l.parentId}\u0000${l.childId}`)) continue;
    const g = groups.get(l.parentId);
    if (g) g.push(l);
    else groups.set(l.parentId, [l]);
  }
  // Ranks the file itself carried win over its order (the sort is stable).
  const rank = (l: ParentLink): number => l.siblingRank ?? Number.MAX_SAFE_INTEGER;
  return [...groups].filter(([, g]) => g.length > 1).map(([parentId, g]) => ({ parentId, childIds: g.sort((a, b) => rank(a) - rank(b)).map((l) => l.childId) }));
}

/** Splits bodies into `batch` bodies of at most `maxBytes` of JSON each (a body larger than that goes alone). */
export function batchBodies(bodies: readonly OpBody[], maxBytes = IMPORT_BATCH_BYTES): OpBody[] {
  const envelope = utf8ByteLength('{"type":"batch","ops":[]}');
  const out: OpBody[] = [];
  let cur: OpBody[] = [];
  let bytes = envelope;
  for (const b of bodies) {
    const n = utf8ByteLength(JSON.stringify(b)) + 1;
    if (cur.length > 0 && bytes + n > maxBytes) {
      out.push({ type: 'batch', ops: cur });
      cur = [];
      bytes = envelope;
    }
    cur.push(b);
    bytes += n;
  }
  if (cur.length > 0) out.push({ type: 'batch', ops: cur });
  return out;
}

/**
 * Plans the import of `records` by `actor` into `state` at `now`: the refusal
 * the route answers, or the batches to submit (already proven to apply in
 * order on `state`) and the counts stored.
 */
export function planImport(state: TreeState, input: ImportRecords, actor: UserId, now: number): ImportPlan | ImportRefusal {
  const why = notEmptyReason(state);
  if (why !== null) return { ok: false, code: 'conflict', message: why };
  const records = sanitizeRecords(input, actor);
  const counts = countsOf(records);
  if (counts.persons === 0) return invalid('the file has no people to import', [{ path: ['records', 'persons'], message: 'no people' }]);

  // Row size: the same check the store makes, reported for every record at once.
  const rowIssues: ApiIssue[] = [];
  for (const kind of IMPORT_KINDS) {
    const list = records[kind] as ReadonlyArray<{ id: Id }>;
    for (let i = 0; i < list.length && rowIssues.length < MAX_REPORTED_ISSUES; i++) {
      const rec = list[i] as { id: Id };
      try {
        encodeRecord(ENTITY_OF[kind], rec.id, rec);
      } catch (err) {
        if (!(err instanceof RangeError)) throw err;
        rowIssues.push({ path: ['records', kind, i], message: err.message });
      }
    }
  }
  if (rowIssues.length > 0) return invalid('some records are too large to store', rowIssues);

  // Every invariant of the merged state, with all the problems found.
  const merged: TreeState = { ...state };
  for (const kind of IMPORT_KINDS) (merged as unknown as Record<string, unknown>)[kind] = keyed(records[kind] as ReadonlyArray<{ id: Id }>);
  const problems = validateState(merged);
  if (problems.length > 0) {
    return invalid(
      `the records break ${problems.length} tree rule${problems.length === 1 ? '' : 's'}`,
      problems.slice(0, MAX_REPORTED_ISSUES).map((p) => ({ path: ['records'], message: `${p.code}: ${p.message}` })),
    );
  }

  // Ordered puts; self-references of a kind afterwards, as patches.
  const bodies: OpBody[] = [];
  const patches: OpBody[] = [];
  for (const kind of PUT_ORDER) {
    for (const rec of records[kind]) {
      if (kind === 'persons') {
        const { managedBy, ...value } = rec as Person;
        bodies.push({ type: 'entity.put', entity: 'person', value });
        if (managedBy !== undefined) patches.push({ type: 'entity.patch', entity: 'person', id: value.id, patch: { managedBy } });
      } else if (kind === 'names') {
        const { variantOf, ...value } = rec as Name;
        bodies.push({ type: 'entity.put', entity: 'name', value });
        if (variantOf !== undefined) patches.push({ type: 'entity.patch', entity: 'name', id: value.id, patch: { variantOf } });
      } else {
        bodies.push({ type: 'entity.put', entity: ENTITY_OF[kind], value: rec } as OpBody);
      }
    }
  }
  const batches = batchBodies([...bodies, ...patches]);

  // A dry run with the engine's own apply: what passes here passes there.
  let s = state;
  for (let i = 0; i < batches.length; i++) {
    const body = batches[i] as OpBody;
    if (utf8ByteLength(JSON.stringify(body)) + 512 > MAX_MESSAGE_BYTES) {
      return invalid('a record is too large to send to the tree', [{ path: ['records'], message: `part ${i + 1} of the import exceeds the sync message limit` }]);
    }
    try {
      s = applyOp(s, body, { actor, now }).state;
    } catch (err) {
      if (!(err instanceof OpError)) throw err;
      return invalid('the records cannot be added to the tree', [{ path: ['records'], message: `${err.code}: ${err.message}` }]);
    }
  }
  return { ok: true, batches, counts };
}
