/**
 * Privacy through the whole engine, not just projectState: random multi-user
 * streams (ops, suggestions and their decisions, undos, reconnects with catch-up,
 * hibernation, day changes) where every free-text value carries a unique marker.
 * For every message any viewer receives (ops with their companion puts and
 * forgets, chunked or single snapshots, acks, rejects), each marker it contains
 * must be one that viewer's projectState has held at some point, and each record
 * a top-level op names (put, patch, delete, restore, forget) must be a record
 * that viewer's projection has held. So no message reveals a hidden value or the
 * existence of a hidden record.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { applyOps, projectState, type OpBody, type Role, type SeqOp, type TreeState, type UserId } from '@ft/core';
import type { ServerMessage } from '@ft/api-contract';

type ServerMessageOps = Extract<ServerMessage, { t: 'ops' }>;
import { TreeEngine, bodyOf, type SnapshotInfo } from '../src/index';
import { ADMIN, CONTRIB, EDITOR, FakeClient, NOW, OWNER, VIEWER, harness, initialTree, op, person, uuidGen } from './helpers';

const PERSONS = ['p1', 'p2', 'p3', 'p4', 'p5'];
const DAY2 = { year: 2026, month: 12, day: 20 };
const USERS = [OWNER, ADMIN, EDITOR, CONTRIB, VIEWER];
const MARK = /ZQ\d+QZ/g;

/** p1 hides names from non-admins and places from non-editors; p2 (claimed by VIEWER) keeps attributes and notes to 'self'; p3 is CONTRIB's; p5's dates are admins-only. */
function leakTree(): TreeState {
  const bodies: OpBody[] = [
    { type: 'entity.patch', entity: 'person', id: 'p1', patch: { privacy: { names: 'admins', places: 'editors' } } },
    { type: 'entity.patch', entity: 'person', id: 'p2', patch: { privacy: { attributes: 'self', notes: 'self', places: 'self' } } },
    { type: 'entity.put', entity: 'person', value: person('p3') },
    { type: 'entity.put', entity: 'person', value: person('p4', { living: 'deceased' }) },
    { type: 'entity.put', entity: 'person', value: person('p5', { privacy: { dates: 'admins', places: 'admins' } }) },
    { type: 'entity.put', entity: 'place', value: { id: 'pl1', name: 'ZQ900001QZ' } },
    { type: 'entity.put', entity: 'place', value: { id: 'pl2', name: 'ZQ900002QZ' } },
    { type: 'entity.put', entity: 'event', value: { id: 'e1', personId: 'p5', type: 'residence', placeId: 'pl1', description: 'ZQ900003QZ' } },
    { type: 'entity.put', entity: 'union', value: { id: 'u1', partners: ['p1', 'p5'], kind: 'marriage', status: 'current' } },
    { type: 'entity.put', entity: 'event', value: { id: 'e2', unionId: 'u1', type: 'marriage', placeId: 'pl2', description: 'ZQ900004QZ' } },
    { type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'p2', key: 'custom.hobby', value: 'ZQ900005QZ', sensitivity: 'normal' } },
    { type: 'entity.put', entity: 'note', value: { id: 'no1', personId: 'p1', body: 'ZQ900006QZ', authorUserId: OWNER, createdAt: NOW, audience: 'admins' } },
    { type: 'claim.request', claim: { id: 'c1', personId: 'p3', userId: CONTRIB, status: 'pending', requestedAt: NOW } },
    { type: 'claim.decide', id: 'c1', status: 'approved' },
    { type: 'claim.request', claim: { id: 'c2', personId: 'p2', userId: VIEWER, status: 'pending', requestedAt: NOW } },
    { type: 'claim.decide', id: 'c2', status: 'approved' },
  ];
  return applyOps(initialTree(), bodies, { actor: OWNER, now: NOW }).state;
}

type Leaf =
  | { k: 'name'; id: string; personId: string }
  | { k: 'patchName'; id: string }
  | { k: 'attr'; id: string; personId: string; key: string; special: boolean; group?: 'contact' | 'notes' | 'places' }
  | { k: 'patchAttr'; id: string }
  | { k: 'note'; id: string; personId: string; audience?: 'admins' | 'editors' | 'self' }
  | { k: 'patchNote'; id: string }
  | { k: 'place'; id: string }
  | { k: 'patchPlace'; id: string }
  | { k: 'event'; id: string; personId?: string; unionId?: string; placeId?: string }
  | { k: 'patchEventPlace'; id: string; placeId: string }
  | { k: 'patchEventText'; id: string }
  | { k: 'union'; id: string; a: string; b: string }
  | { k: 'tie'; id: string; a: string; b: string }
  | { k: 'media'; id: string; personId: string; audience?: 'admins' | 'members' }
  | { k: 'delete'; entity: 'name' | 'attribute' | 'note' | 'place' | 'event' | 'union' | 'tie' | 'media'; id: string }
  | { k: 'restore'; entity: 'name' | 'attribute' | 'note' | 'event' | 'union'; id: string }
  | { k: 'privacy'; id: string; group: 'names' | 'places' | 'attributes' | 'notes'; audience: 'members' | 'admins' | 'self' }
  | { k: 'role'; user: UserId; role: Role };

const pick = <T>(xs: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...xs);
const NAMES = ['n1', 'n2', 'n7', 'n8'];
const ATTRS = ['a1', 'a7', 'a8'];
const NOTES = ['no1', 'no7'];
const PLACES = ['pl1', 'pl2', 'pl7'];
const EVENTS = ['e1', 'e2', 'e7', 'e8'];
const UNIONS = ['u1', 'u7'];

const leafArb: fc.Arbitrary<Leaf> = fc.oneof(
  fc.record({ k: fc.constant('name' as const), id: pick(NAMES), personId: pick(PERSONS) }),
  fc.record({ k: fc.constant('patchName' as const), id: pick(NAMES) }),
  fc.record(
    { k: fc.constant('attr' as const), id: pick(ATTRS), personId: pick(PERSONS), key: pick(['custom.x', 'contact.phone']), special: fc.boolean(), group: pick(['contact', 'notes', 'places'] as const) },
    { requiredKeys: ['k', 'id', 'personId', 'key', 'special'] },
  ),
  fc.record({ k: fc.constant('patchAttr' as const), id: pick(ATTRS) }),
  fc.record({ k: fc.constant('note' as const), id: pick(NOTES), personId: pick(PERSONS), audience: pick(['admins', 'editors', 'self'] as const) }, { requiredKeys: ['k', 'id', 'personId'] }),
  fc.record({ k: fc.constant('patchNote' as const), id: pick(NOTES) }),
  fc.record({ k: fc.constant('place' as const), id: pick(PLACES) }),
  fc.record({ k: fc.constant('patchPlace' as const), id: pick(PLACES) }),
  fc.record({ k: fc.constant('event' as const), id: pick(EVENTS), personId: pick(PERSONS), placeId: pick(PLACES) }, { requiredKeys: ['k', 'id', 'personId'] }),
  fc.record({ k: fc.constant('event' as const), id: pick(EVENTS), unionId: pick(UNIONS), placeId: pick(PLACES) }, { requiredKeys: ['k', 'id', 'unionId'] }),
  fc.record({ k: fc.constant('patchEventPlace' as const), id: pick(EVENTS), placeId: pick(PLACES) }),
  fc.record({ k: fc.constant('patchEventText' as const), id: pick(EVENTS) }),
  fc.record({ k: fc.constant('union' as const), id: pick(UNIONS), a: pick(PERSONS), b: pick(PERSONS) }),
  fc.record({ k: fc.constant('tie' as const), id: pick(['t1', 't2']), a: pick(PERSONS), b: pick(PERSONS) }),
  fc.record({ k: fc.constant('media' as const), id: pick(['m1', 'm2']), personId: pick(PERSONS), audience: pick(['admins', 'members'] as const) }, { requiredKeys: ['k', 'id', 'personId'] }),
  fc.record({
    k: fc.constant('delete' as const),
    entity: pick(['name', 'attribute', 'note', 'place', 'event', 'union', 'tie', 'media'] as const),
    id: pick([...NAMES, ...ATTRS, ...NOTES, ...PLACES, ...EVENTS, ...UNIONS, 't1', 'm1']),
  }),
  fc.record({ k: fc.constant('restore' as const), entity: pick(['name', 'attribute', 'note', 'event', 'union'] as const), id: pick([...NAMES, ...ATTRS, ...NOTES, ...EVENTS, ...UNIONS]) }),
  fc.record({ k: fc.constant('privacy' as const), id: pick(PERSONS), group: pick(['names', 'places', 'attributes', 'notes'] as const), audience: pick(['members', 'admins', 'self'] as const) }),
  fc.record({ k: fc.constant('role' as const), user: pick([EDITOR, CONTRIB, VIEWER]), role: pick(['editor', 'contributor', 'viewer'] as const) }),
);

/** The record a leaf writes (batches never write one record twice, so every value a message carries was in some state). */
function target(l: Leaf): string {
  switch (l.k) {
    case 'name': case 'patchName': return `name:${l.id}`;
    case 'attr': case 'patchAttr': return `attribute:${l.id}`;
    case 'note': case 'patchNote': return `note:${l.id}`;
    case 'place': case 'patchPlace': return `place:${l.id}`;
    case 'event': case 'patchEventPlace': case 'patchEventText': return `event:${l.id}`;
    case 'union': return `union:${l.id}`;
    case 'tie': return `tie:${l.id}`;
    case 'media': return `media:${l.id}`;
    case 'delete': case 'restore': return `${l.entity}:${l.id}`;
    case 'privacy': return `person:${l.id}`;
    case 'role': return `member:${l.user}`;
  }
}

const specArb: fc.Arbitrary<Leaf[]> = fc.oneof(
  { weight: 6, arbitrary: leafArb.map((l) => [l]) },
  { weight: 2, arbitrary: fc.uniqueArray(leafArb, { minLength: 2, maxLength: 4, selector: target }) },
);

let marker = 0;
const mark = (): string => `ZQ${++marker}QZ`;

function build(l: Leaf, actor: UserId): OpBody {
  switch (l.k) {
    case 'name':
      return { type: 'entity.put', entity: 'name', value: { id: l.id, personId: l.personId, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: mark() }], primary: false } };
    case 'patchName':
      return { type: 'entity.patch', entity: 'name', id: l.id, patch: { parts: [{ type: 'given', value: mark() }] } };
    case 'attr':
      return {
        type: 'entity.put',
        entity: 'attribute',
        value: { id: l.id, personId: l.personId, key: l.key, value: mark(), sensitivity: l.special ? 'special' : 'normal', ...(l.group ? { group: l.group } : {}) },
      };
    case 'patchAttr':
      return { type: 'entity.patch', entity: 'attribute', id: l.id, patch: { value: mark() } };
    case 'note':
      return { type: 'entity.put', entity: 'note', value: { id: l.id, personId: l.personId, body: mark(), authorUserId: actor, createdAt: NOW, ...(l.audience ? { audience: l.audience } : {}) } };
    case 'patchNote':
      return { type: 'entity.patch', entity: 'note', id: l.id, patch: { body: mark() } };
    case 'place':
      return { type: 'entity.put', entity: 'place', value: { id: l.id, name: mark() } };
    case 'patchPlace':
      return { type: 'entity.patch', entity: 'place', id: l.id, patch: { name: mark() } };
    case 'event':
      return {
        type: 'entity.put',
        entity: 'event',
        value: {
          id: l.id,
          ...(l.personId !== undefined ? { personId: l.personId, type: 'residence' } : { unionId: l.unionId, type: 'marriage' }),
          description: mark(),
          ...(l.placeId !== undefined ? { placeId: l.placeId } : {}),
        } as never,
      };
    case 'patchEventPlace':
      return { type: 'entity.patch', entity: 'event', id: l.id, patch: { placeId: l.placeId } };
    case 'patchEventText':
      return { type: 'entity.patch', entity: 'event', id: l.id, patch: { description: mark() } };
    case 'union':
      return { type: 'entity.put', entity: 'union', value: { id: l.id, partners: [l.a, l.b], kind: 'marriage', status: 'current' } };
    case 'tie':
      return { type: 'entity.put', entity: 'tie', value: { id: l.id, fromId: l.a, toId: l.b, kind: 'godparent', label: mark() } };
    case 'media':
      return {
        type: 'entity.put',
        entity: 'media',
        value: { id: l.id, kind: 'photo', storageKey: `k/${mark()}`, mime: 'image/jpeg', bytes: 10, personIds: [l.personId], caption: mark(), uploadedBy: actor, createdAt: NOW, ...(l.audience ? { audience: l.audience } : {}) },
      };
    case 'delete':
      return { type: 'entity.delete', entity: l.entity, id: l.id };
    case 'restore':
      return { type: 'entity.restore', entity: l.entity, id: l.id };
    case 'privacy':
      return { type: 'entity.patch', entity: 'person', id: l.id, patch: { privacy: { [l.group]: l.audience } } };
    case 'role':
      return { type: 'member.patch', userId: l.user, patch: { role: l.role } };
  }
}

type Cmd =
  | { c: 'submit'; who: number; leaves: Leaf[] }
  | { c: 'undo'; who: number; pick: number }
  | { c: 'decide'; who: number; pick: number; status: 'approved' | 'rejected' }
  | { c: 'disconnect'; who: number }
  | { c: 'reconnect'; who: number }
  | { c: 'day' }
  | { c: 'hibernate' };

const who = fc.nat({ max: USERS.length - 1 });
const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  { weight: 12, arbitrary: fc.record({ c: fc.constant('submit' as const), who, leaves: specArb }) },
  { weight: 3, arbitrary: fc.record({ c: fc.constant('undo' as const), who, pick: fc.nat() }) },
  { weight: 3, arbitrary: fc.record({ c: fc.constant('decide' as const), who, pick: fc.nat(), status: pick(['approved', 'rejected'] as const) }) },
  { weight: 2, arbitrary: fc.record({ c: fc.constant('disconnect' as const), who }) },
  { weight: 2, arbitrary: fc.record({ c: fc.constant('reconnect' as const), who }) },
  { weight: 1, arbitrary: fc.constant({ c: 'day' as const }) },
  { weight: 1, arbitrary: fc.constant({ c: 'hibernate' as const }) },
);

const COLL_KIND: Record<string, string> = {
  persons: 'person', names: 'name', parentLinks: 'parentLink', unions: 'union', ties: 'tie', events: 'event',
  attributes: 'attribute', places: 'place', media: 'media', notes: 'note', termOverrides: 'termOverride',
};

/** Markers and kind:id of the entity records in `state`. */
function contents(state: TreeState): { markers: string[]; records: string[] } {
  const records: string[] = [];
  for (const [coll, kind] of Object.entries(COLL_KIND)) {
    for (const id of Object.keys((state as unknown as Record<string, Record<string, unknown>>)[coll] ?? {})) records.push(`${kind}:${id}`);
  }
  return { markers: JSON.stringify(state).match(MARK) ?? [], records };
}

/** kind:id of every record a top-level op body names (through batches, not into suggestions). */
function named(body: OpBody, out: string[] = []): string[] {
  const b = body as unknown as Record<string, unknown>;
  if (b.type === 'batch') for (const p of b.ops as OpBody[]) named(p, out);
  else if (b.type === 'entity.put') out.push(`${String(b.entity)}:${String((b.value as Record<string, unknown>).id)}`);
  else if (typeof b.type === 'string' && b.type.startsWith('entity.')) out.push(`${String(b.entity)}:${String(b.id)}`);
  return out;
}

const RUNS = Number(process.env.LEAK_RUNS ?? 80);

describe('engine privacy (property)', () => {
  // Without the shadow check every projected op goes out as projectOp made it, so this also guards projectOp itself.
  it.each([
    ['with the shadow check', true],
    ['without the shadow check (projectOp alone)', false],
  ])('never sends a viewer a hidden value or the id of a record their projection never held (%s)', (_label, verify) => {
    let messagesChecked = 0;
    let forgets = 0;
    let companions = 0;
    let hiddenOps = 0;
    fc.assert(
      fc.property(fc.array(cmdArb, { minLength: 1, maxLength: 30, size: 'max' }), (cmds) => {
        // Closure failures the shadow check catches (core's projectOp is closed, so there should be none).
        const closures: string[] = [];
        const hooks = {
          onSnapshot: (i: SnapshotInfo) => {
            if (i.reason === 'mismatch' || i.reason === 'apply-failed') closures.push(`${i.reason} for ${i.userId} at ${JSON.stringify(i.entry)}`);
          },
        };
        const h = harness({ initial: leakTree(), verifyProjection: verify, hooks });
        let engine: TreeEngine = h.engine;
        /** What each user's projection has ever held. */
        const seenMarkers = new Map<UserId, Set<string>>(USERS.map((u) => [u, new Set()]));
        const seenRecords = new Map<UserId, Set<string>>(USERS.map((u) => [u, new Set()]));
        const observe = (): void => {
          for (const u of USERS) {
            const c = contents(projectState(engine.state, u, h.clock.day));
            for (const m of c.markers) seenMarkers.get(u)?.add(m);
            for (const r of c.records) seenRecords.get(u)?.add(r);
          }
        };
        observe();
        let clients: Array<FakeClient | null> = USERS.map((u) => {
          const c = new FakeClient(engine, u);
          c.hello();
          return c;
        });
        const offline: Array<FakeClient | null> = USERS.map(() => null);
        const mine: string[][] = USERS.map(() => []);
        const undoIds = uuidGen(0x5151);
        const fail = (msg: string): never => {
          throw new Error(`${msg}\ncommands: ${JSON.stringify(cmds)}`);
        };
        const check = (c: FakeClient): void => {
          const markers = seenMarkers.get(c.userId) as Set<string>;
          const records = seenRecords.get(c.userId) as Set<string>;
          for (const m of c.take()) {
            messagesChecked++;
            for (const x of JSON.stringify(m).match(MARK) ?? []) if (!markers.has(x)) fail(`${c.userId} received hidden value ${x} in ${JSON.stringify(m)}`);
            if (m.t !== 'ops') continue;
            for (const o of (m as ServerMessageOps).ops as SeqOp[]) {
              const body = bodyOf(o);
              for (const r of named(body)) if (!records.has(r)) fail(`${c.userId} was told about ${r}, which their projection never held: ${JSON.stringify(o)}`);
              const text = JSON.stringify(body);
              if (text.includes('"entity.forget"')) forgets++;
              if (body.type === 'batch' && (body.ops[0]?.type === 'entity.put' && body.ops[0].entity === 'place')) companions++;
              if (text.includes('"hiddenOps"')) hiddenOps++;
            }
          }
        };
        for (const cmd of cmds) {
          switch (cmd.c) {
            case 'submit': {
              const c = clients[cmd.who];
              if (!c || c.closedByServer) break;
              const bodies = cmd.leaves.map((l) => build(l, c.userId));
              const o = op(bodies.length === 1 ? (bodies[0] as OpBody) : { type: 'batch', ops: bodies }, c.userId);
              c.ops(o);
              mine[cmd.who]?.push(o.opId);
              break;
            }
            case 'undo': {
              const c = clients[cmd.who];
              const ids = mine[cmd.who] ?? [];
              const t = ids[cmd.pick % Math.max(ids.length, 1)];
              if (!c || c.closedByServer || !t) break;
              const u = undoIds();
              c.undo(t, u);
              mine[cmd.who]?.push(u);
              break;
            }
            case 'decide': {
              const c = clients[cmd.who];
              if (!c || c.closedByServer || !c.state) break;
              const open = Object.values(c.state.suggestions).filter((s) => s.status === 'pending');
              const s = open[cmd.pick % Math.max(open.length, 1)];
              if (s) c.ops(op({ type: 'suggestion.decide', id: s.id, status: cmd.status }, c.userId));
              break;
            }
            case 'disconnect': {
              const c = clients[cmd.who];
              if (!c) break;
              c.conn.close();
              offline[cmd.who] = c;
              clients[cmd.who] = null;
              break;
            }
            case 'reconnect': {
              const prev = offline[cmd.who] ?? clients[cmd.who];
              if (!prev) break;
              clients[cmd.who]?.conn.close();
              const c = new FakeClient(engine, prev.userId, undefined, prev);
              c.hello();
              clients[cmd.who] = c;
              offline[cmd.who] = null;
              break;
            }
            case 'day':
              h.clock.day = DAY2;
              engine.refreshDay();
              break;
            case 'hibernate': {
              engine = new TreeEngine({ ...h.store.engineOptions(1000), store: h.store, loader: h.store, today: () => h.clock.day, now: () => h.clock.now, newId: uuidGen(0xd1d1), verifyProjection: verify, hooks });
              const woken = engine;
              clients = clients.map((c) => (c && !c.closedByServer ? c.rehydrate(woken) : c));
              break;
            }
          }
          if (engine.internalErrors.length) fail(`internal error: ${String(engine.internalErrors[0])}`);
          if (closures.length) fail(`closure failure: ${closures[0]}`);
          observe();
          for (const c of clients) {
            if (!c) continue;
            // Without the shadow check a closure gap can leave a client unable to apply an op; that is not a leak.
            if (verify && c.problems.length) fail(`${c.userId}: ${c.problems.join('; ')}`);
            check(c);
          }
        }
      }),
      {
        numRuns: RUNS,
        // Fixed runs that always reach each channel the vacuity check below counts
        // (a forget, a place companion, a redacted suggestion), so it does not depend
        // on the random runs finding them: companions were rare enough to flake in CI.
        examples: [[[
          { c: 'submit', who: 0, leaves: [{ k: 'note', id: 'no7', personId: 'p4' }] },
          { c: 'submit', who: 0, leaves: [{ k: 'delete', entity: 'note', id: 'no7' }] },
        ]], [[
          // A new place first reaches others as the companion put of the event that uses it.
          { c: 'submit', who: 0, leaves: [{ k: 'place', id: 'pl7' }] },
          { c: 'submit', who: 0, leaves: [{ k: 'event', id: 'e7', personId: 'p3', placeId: 'pl7' }] },
        ]], [[
          // A contributor's suggestion to patch a record that does not exist yet reaches reviewers redacted (hiddenOps).
          { c: 'submit', who: 3, leaves: [{ k: 'patchName', id: 'n7' }] },
        ]]],
      },
    );
    // The property must not hold vacuously: the channels it guards were exercised.
    expect(messagesChecked).toBeGreaterThan(RUNS * 20);
    expect(forgets).toBeGreaterThan(0);
    expect(companions).toBeGreaterThan(0);
    expect(hiddenOps).toBeGreaterThan(0);
  }, 300_000);
});
