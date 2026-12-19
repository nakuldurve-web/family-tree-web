/**
 * Model-based property test: random op sequences against a growing tree.
 *
 * Each command carries a seed that is interpreted against the current state to build an op
 * that is usually valid (ids are picked from existing records). For every op that applies:
 *   (a) validateState(next) is empty,
 *   (b) applying the returned inverse yields the previous state (modulo inactive tombstones of
 *       records the op created, see withoutNewRecords), and re-applying the inverse of that
 *       undo yields `next` again,
 *   (c) inputs are deep-frozen, so any mutation of the previous state or the body throws.
 * Ops that are rejected must throw OpError (never another exception).
 */
import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { FamilyDate } from '@ft/dates';
import {
  FIELD_GROUPS,
  OpError,
  applyOp,
  applyOps,
  projectOp,
  projectState,
  validateState,
  type Audience,
  type EntityKind,
  type Id,
  type OpBody,
  type Role,
  type TreeState,
} from '../src/index';
import { NOW, OWNER, TODAY, base, deepFreeze, withoutNewRecords } from './helpers';

type Rnd = () => number;

function mulberry32(seed: number): Rnd {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Coll = 'persons' | 'names' | 'parentLinks' | 'unions' | 'ties' | 'events' | 'attributes' | 'places' | 'media' | 'notes' | 'termOverrides';
const ENTITY: Record<Coll, EntityKind> = {
  persons: 'person',
  names: 'name',
  parentLinks: 'parentLink',
  unions: 'union',
  ties: 'tie',
  events: 'event',
  attributes: 'attribute',
  places: 'place',
  media: 'media',
  notes: 'note',
  termOverrides: 'termOverride',
};
const COLLS = Object.keys(ENTITY) as Coll[];

type Rec = Record<string, unknown> & { id: Id };

interface G {
  s: TreeState;
  step: number;
  now: number;
  r: Rnd;
}

function choose<T>(g: G, xs: readonly T[]): T | undefined {
  return xs.length ? xs[Math.floor(g.r() * xs.length)] : undefined;
}
const coin = (g: G, p = 0.5): boolean => g.r() < p;
const int = (g: G, lo: number, hi: number): number => lo + Math.floor(g.r() * (hi - lo + 1));

function recs(g: G, coll: Coll, which: 'active' | 'deleted' = 'active'): Rec[] {
  return Object.values(g.s[coll] as unknown as Record<string, Rec>)
    .filter((r) => (which === 'active' ? r.deletedAt === undefined : r.deletedAt !== undefined))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}
const personIds = (g: G): Id[] => recs(g, 'persons').map((p) => p.id);
const memberIds = (g: G, includeRemoved = false): string[] =>
  Object.values(g.s.members)
    .filter((m) => includeRemoved || m.removedAt === undefined)
    .map((m) => m.userId)
    .sort();

function date(g: G): FamilyDate {
  const parts: FamilyDate['parts'] = { calendar: 'gregorian', year: int(g, 1900, 2025) };
  if (coin(g)) {
    parts.month = int(g, 1, 12);
    if (coin(g)) parts.day = int(g, 1, 28);
  }
  const d: FamilyDate = { parts };
  if (coin(g, 0.2)) d.qualifier = choose(g, ['about', 'before', 'after', 'estimated'] as const) as FamilyDate['qualifier'];
  return d;
}

function audience(g: G): Audience {
  const p = choose(g, personIds(g));
  if (p && coin(g, 0.2)) return { only: [p] };
  return choose(g, ['members', 'editors', 'admins', 'self'] as const) as Audience;
}

const put = (entity: EntityKind, value: unknown): OpBody => ({ type: 'entity.put', entity, value }) as unknown as OpBody;
const patch = (entity: EntityKind, id: Id, p: Record<string, unknown>, unset?: string[]): OpBody =>
  ({ type: 'entity.patch', entity, id, patch: p, ...(unset ? { unset } : {}) }) as unknown as OpBody;

// ───────────── op generators ─────────────

const GENS: Record<string, (g: G) => OpBody | null> = {
  putPerson: (g) =>
    put('person', {
      id: `p${g.step}`,
      sex: choose(g, ['male', 'female', 'other', 'unknown'] as const),
      living: choose(g, ['living', 'deceased', 'unknown'] as const),
      ...(coin(g, 0.15) ? { placeholder: true } : {}),
      createdBy: OWNER,
      createdAt: g.now,
    }),
  putName: (g) => {
    const p = choose(g, personIds(g));
    if (!p) return null;
    const variantOf = coin(g, 0.2) ? choose(g, recs(g, 'names').filter((n) => n.personId === p && n.variantOf === undefined)) : undefined;
    return put('name', {
      id: `n${g.step}`,
      personId: p,
      kind: choose(g, ['birth', 'married', 'alias'] as const),
      script: variantOf ? 'Deva' : choose(g, ['Latn', 'Deva'] as const),
      parts: [{ type: 'given', value: `G${g.step}` }, ...(coin(g) ? [{ type: 'surname', value: 'S' }] : [])],
      primary: coin(g, 0.4),
      ...(variantOf ? { variantOf: variantOf.id } : {}),
    });
  },
  putLink: (g) => {
    const ps = personIds(g);
    const child = choose(g, ps);
    const parent = choose(g, ps.filter((x) => x !== child || coin(g, 0.05)));
    if (!child || !parent) return null;
    const u = coin(g, 0.4) ? choose(g, recs(g, 'unions').filter((x) => (x.partners as Id[]).includes(parent))) : undefined;
    return put('parentLink', {
      id: `l${g.step}`,
      childId: child,
      parentId: parent,
      kind: choose(g, ['birth', 'birth', 'adoptive', 'step', 'foster', 'unknown'] as const),
      ...(u ? { unionId: u.id } : {}),
      ...(coin(g, 0.3) ? { siblingRank: int(g, 1, 5) } : {}),
    });
  },
  putUnion: (g) => {
    const ps = personIds(g);
    const a = choose(g, ps);
    const b = choose(g, ps.filter((x) => x !== a || coin(g, 0.05)));
    if (!a || !b) return null;
    return put('union', {
      id: `u${g.step}`,
      partners: [a, b],
      kind: choose(g, ['marriage', 'partnership', 'unknown'] as const),
      status: choose(g, ['current', 'divorced', 'widowed'] as const),
      ...(coin(g, 0.3) ? { start: date(g) } : {}),
      ...(coin(g, 0.2) ? { order: { [a]: int(g, 1, 3) } } : {}),
    });
  },
  putTie: (g) => {
    const ps = personIds(g);
    const a = choose(g, ps);
    const b = choose(g, ps.filter((x) => x !== a || coin(g, 0.05)));
    if (!a || !b) return null;
    return put('tie', { id: `t${g.step}`, fromId: a, toId: b, kind: choose(g, ['godparent', 'milk', 'sworn', 'other'] as const) });
  },
  putEvent: (g) => {
    const p = choose(g, personIds(g));
    const u = choose(g, recs(g, 'unions'));
    const onUnion = u !== undefined && coin(g, 0.25);
    if (!p && !onUnion) return null;
    const place = coin(g, 0.4) ? choose(g, recs(g, 'places')) : undefined;
    return put('event', {
      id: `e${g.step}`,
      ...(onUnion ? { unionId: u.id, type: 'marriage' } : { personId: p, type: choose(g, ['birth', 'death', 'residence', 'occupation'] as const) }),
      ...(coin(g, 0.7) ? { date: date(g) } : {}),
      ...(place ? { placeId: place.id } : {}),
      ...(coin(g, 0.3) ? { description: `d${g.step}` } : {}),
    });
  },
  putAttribute: (g) => {
    const p = choose(g, personIds(g));
    if (!p) return null;
    const key = choose(g, ['india.gotra', 'contact.email', 'occupation'] as const) as string;
    return put('attribute', {
      id: `a${g.step}`,
      personId: p,
      key,
      value: coin(g) ? `v${g.step}` : g.step,
      sensitivity: key === 'india.gotra' ? 'special' : 'normal',
    });
  },
  putPlace: (g) =>
    put('place', {
      id: `pl${g.step}`,
      name: `Place ${g.step}`,
      ...(coin(g, 0.3) ? { location: { lat: 18.5, lng: 73.8, tz: 'Asia/Kolkata' } } : {}),
    }),
  putMedia: (g) => {
    const ps = personIds(g).filter(() => coin(g, 0.3));
    return put('media', {
      id: `m${g.step}`,
      kind: 'photo',
      storageKey: `k${g.step}`,
      mime: 'image/jpeg',
      bytes: 10,
      personIds: ps,
      ...(coin(g, 0.3) ? { audience: audience(g) } : {}),
      ...(coin(g) ? { caption: `c${g.step}` } : {}),
      uploadedBy: choose(g, memberIds(g)) ?? OWNER,
      createdAt: g.now,
    });
  },
  putNote: (g) => {
    const p = coin(g, 0.8) ? choose(g, personIds(g)) : undefined;
    return put('note', {
      id: `nt${g.step}`,
      ...(p ? { personId: p } : {}),
      body: `body ${g.step}`,
      authorUserId: choose(g, memberIds(g)) ?? OWNER,
      ...(coin(g, 0.3) ? { audience: audience(g) } : {}),
      createdAt: g.now,
    });
  },
  putTerm: (g) =>
    put('termOverride', {
      id: `to${g.step}`,
      scope: coin(g) ? 'family' : { userId: choose(g, memberIds(g)) ?? OWNER },
      path: 'father.brother',
      variant: 'mr',
      term: `kaka${g.step}`,
    }),
  // Patches of reference fields: these move records between people, so they exercise the
  // invariants that live on other records (union partners vs child links, name variants, cycles).
  patchRef: (g) => {
    const coll = choose(g, ['names', 'parentLinks', 'unions', 'events', 'attributes', 'ties', 'media'] as const) as Coll;
    const rec = choose(g, recs(g, coll));
    const p = choose(g, personIds(g));
    if (!rec || !p) return null;
    const id = rec.id;
    switch (coll) {
      case 'names':
        return patch('name', id, { personId: p });
      case 'parentLinks':
        if (coin(g, 0.3)) {
          const u = choose(g, recs(g, 'unions'));
          return u ? patch('parentLink', id, { unionId: u.id }) : null;
        }
        return coin(g) ? patch('parentLink', id, { parentId: p }) : patch('parentLink', id, { childId: p });
      case 'unions': {
        const partners = rec.partners as [Id, Id];
        return patch('union', id, { partners: coin(g) ? [partners[0], p] : [p, partners[1]] });
      }
      case 'events':
        return rec.personId !== undefined ? patch('event', id, { personId: p }) : null;
      case 'attributes':
        return coin(g) ? patch('attribute', id, { personId: p }) : patch('attribute', id, { key: choose(g, ['india.gotra', 'contact.email', 'occupation']) });
      case 'ties':
        return patch('tie', id, coin(g) ? { fromId: p } : { toId: p });
      case 'media':
        return patch('media', id, { personIds: [p] });
    }
    return null;
  },
  patch: (g) => {
    const coll = choose(g, COLLS) as Coll;
    const rec = choose(g, recs(g, coll));
    if (!rec) return null;
    const id = rec.id;
    switch (coll) {
      case 'persons': {
        const which = int(g, 0, 4);
        if (which === 0) return patch('person', id, { living: choose(g, ['living', 'deceased', 'unknown']) });
        if (which === 1) return patch('person', id, { sex: choose(g, ['male', 'female', 'unknown']) });
        if (which === 2) return patch('person', id, { privacy: { [choose(g, FIELD_GROUPS) as string]: audience(g) } });
        if (which === 3) {
          const guardian = choose(g, personIds(g));
          return guardian ? patch('person', id, { managedBy: [guardian] }) : null;
        }
        return patch('person', id, {}, choose(g, [['privacy'], ['managedBy'], ['placeholder']]));
      }
      case 'names':
        return coin(g) ? patch('name', id, { primary: !rec.primary }) : patch('name', id, { parts: [{ type: 'given', value: `P${g.step}` }] });
      case 'parentLinks':
        if (coin(g, 0.3)) return patch('parentLink', id, {}, ['siblingRank']);
        return coin(g) ? patch('parentLink', id, { siblingRank: int(g, 1, 6) }) : patch('parentLink', id, { kind: choose(g, ['birth', 'adoptive', 'step']) });
      case 'unions':
        return coin(g) ? patch('union', id, { status: choose(g, ['current', 'divorced', 'ended']) }) : patch('union', id, { end: date(g) });
      case 'ties':
        return patch('tie', id, { label: `L${g.step}` });
      case 'events':
        if (coin(g, 0.3)) return patch('event', id, {}, ['date', 'description']);
        return coin(g) ? patch('event', id, { date: date(g) }) : patch('event', id, { description: `D${g.step}` });
      case 'attributes':
        return patch('attribute', id, { value: coin(g) ? null : `w${g.step}` });
      case 'places':
        return patch('place', id, { name: `Renamed ${g.step}` });
      case 'media':
        return coin(g) ? patch('media', id, { caption: `C${g.step}` }) : patch('media', id, { audience: audience(g) });
      case 'notes':
        return coin(g) ? patch('note', id, { body: `B${g.step}` }) : patch('note', id, {}, ['audience']);
      case 'termOverrides':
        return patch('termOverride', id, { term: `T${g.step}` });
    }
    return null;
  },
  delete: (g) => {
    const coll = choose(g, [...COLLS, 'persons', 'persons'] as Coll[]) as Coll;
    const rec = choose(g, recs(g, coll));
    return rec ? { type: 'entity.delete', entity: ENTITY[coll], id: rec.id } : null;
  },
  restore: (g) => {
    const options = COLLS.flatMap((c) => recs(g, c, 'deleted').map((r) => [c, r.id] as const));
    const pick = choose(g, options);
    return pick ? { type: 'entity.restore', entity: ENTITY[pick[0]], id: pick[1] } : null;
  },
  reorder: (g) => {
    const links = recs(g, 'parentLinks');
    const parent = choose(g, links)?.parentId as Id | undefined;
    if (!parent) return null;
    const kids = [...new Set(links.filter((l) => l.parentId === parent).map((l) => l.childId as Id))];
    const subset = kids.filter(() => coin(g, 0.7));
    for (let i = subset.length - 1; i > 0; i--) {
      const j = Math.floor(g.r() * (i + 1));
      [subset[i], subset[j]] = [subset[j] as Id, subset[i] as Id];
    }
    return { type: 'siblings.reorder', parentId: parent, childIds: subset };
  },
  merge: (g) => {
    const ps = personIds(g);
    const a = choose(g, ps);
    const b = choose(g, ps.filter((x) => x !== a));
    return a && b ? { type: 'person.merge', keepId: a, mergeId: b } : null;
  },
  memberPut: (g) => {
    const removed = Object.values(g.s.members).filter((m) => m.removedAt !== undefined);
    const userId = coin(g, 0.2) && removed.length ? (choose(g, removed)?.userId as string) : `user${g.step}`;
    return {
      type: 'member.put',
      member: { userId, role: choose(g, ['admin', 'editor', 'contributor', 'viewer'] as Role[]) as Role, joinedAt: g.now, ...(coin(g) ? { displayName: `M${g.step}` } : {}) },
    };
  },
  memberPatch: (g) => {
    const u = choose(g, memberIds(g).filter((x) => x !== OWNER));
    if (!u) return null;
    if (coin(g, 0.3)) return { type: 'member.patch', userId: u, patch: {}, unset: ['displayName'] };
    return coin(g)
      ? { type: 'member.patch', userId: u, patch: { role: choose(g, ['admin', 'editor', 'contributor', 'viewer'] as Role[]) as Role } }
      : { type: 'member.patch', userId: u, patch: { displayName: `N${g.step}` } };
  },
  memberRemove: (g) => {
    const u = choose(g, memberIds(g).filter((x) => x !== OWNER || coin(g, 0.1)));
    return u ? { type: 'member.remove', userId: u } : null;
  },
  claimRequest: (g) => {
    const u = choose(g, memberIds(g));
    const p = choose(g, personIds(g));
    if (!u || !p) return null;
    return { type: 'claim.request', claim: { id: `c${g.step}`, personId: p, userId: u, status: 'pending', requestedAt: g.now } };
  },
  claimDecide: (g) => {
    const c = choose(g, Object.values(g.s.claims).filter((x) => x.status === 'pending' || x.status === 'approved'));
    if (!c) return null;
    const status = c.status === 'approved' ? 'revoked' : coin(g, 0.75) ? 'approved' : 'rejected';
    return { type: 'claim.decide', id: c.id, status };
  },
  suggestionCreate: (g) => {
    const author = choose(g, memberIds(g));
    if (!author) return null;
    const inner = [simple(g), ...(coin(g, 0.3) ? [simple(g)] : [])].filter((x): x is OpBody => x !== null);
    if (!inner.length) return null;
    return { type: 'suggestion.create', suggestion: { id: `s${g.step}`, authorUserId: author, ops: inner, status: 'pending', createdAt: g.now } };
  },
  suggestionDecide: (g) => {
    const sg = choose(g, Object.values(g.s.suggestions).filter((x) => x.status === 'pending'));
    if (!sg) return null;
    const status = choose(g, ['approved', 'approved', 'rejected', 'withdrawn'] as const) as 'approved';
    return { type: 'suggestion.decide', id: sg.id, status, ...(coin(g, 0.3) ? { comment: 'ok' } : {}) };
  },
  settings: (g) => {
    const which = int(g, 0, 4);
    if (which === 0) return { type: 'settings.patch', patch: { name: `Tree ${g.step}` } };
    if (which === 1) return { type: 'settings.patch', patch: { minorAge: int(g, 16, 21) } };
    if (which === 2) {
      const f = choose(g, personIds(g));
      return f ? { type: 'settings.patch', patch: { founderIds: [f] } } : null;
    }
    if (which === 3) return { type: 'settings.patch', patch: {}, unset: ['founderIds'] };
    const cat = choose(g, ['livingAdult', 'minor', 'deceased'] as const) as 'minor';
    const group = choose(g, FIELD_GROUPS) as 'names';
    const aud = choose(g, ['members', 'editors', 'admins', 'self'] as const) as Audience;
    const prev = g.s.settings.privacy;
    return { type: 'settings.patch', patch: { privacy: { ...prev, [cat]: { ...prev[cat], [group]: aud } } } };
  },
};

const SIMPLE = ['putPerson', 'putName', 'putLink', 'putUnion', 'putEvent', 'putAttribute', 'patch', 'patchRef', 'delete', 'restore', 'reorder', 'merge'];
function simple(g: G): OpBody | null {
  return (GENS[choose(g, SIMPLE) as string] as (g: G) => OpBody | null)(g);
}

// Weighted command table: puts and edits dominate so the tree grows.
const TABLE: string[] = [
  ...Array<string>(4).fill('putPerson'),
  ...Array<string>(2).fill('putName'),
  ...Array<string>(3).fill('putLink'),
  ...Array<string>(2).fill('putUnion'),
  'putTie',
  ...Array<string>(2).fill('putEvent'),
  'putAttribute',
  'putPlace',
  'putMedia',
  'putNote',
  'putTerm',
  ...Array<string>(3).fill('patch'),
  ...Array<string>(2).fill('patchRef'),
  ...Array<string>(2).fill('delete'),
  'restore',
  'reorder',
  ...Array<string>(2).fill('merge'),
  'memberPut',
  'memberPatch',
  'memberRemove',
  ...Array<string>(2).fill('claimRequest'),
  ...Array<string>(2).fill('claimDecide'),
  'suggestionCreate',
  'suggestionDecide',
  'settings',
  'batch',
  ...Array<string>(2).fill('undo'),
];

const stats = new Map<string, { ok: number; rejected: number }>();
function tally(kind: string, ok: boolean): void {
  const e = stats.get(kind) ?? { ok: 0, rejected: 0 };
  if (ok) e.ok++;
  else e.rejected++;
  stats.set(kind, e);
}

const rejections = new Map<string, number>();
function tryApply(s: TreeState, body: OpBody, now: number): ReturnType<typeof applyOp> | null {
  try {
    return applyOp(s, body, { actor: OWNER, now });
  } catch (e) {
    if (!(e instanceof OpError)) throw e;
    const key = `${body.type}: ${e.code}: ${e.message.replace(/\b[a-z]+\d+(\.5)?\b/g, '#')}`;
    rejections.set(key, (rejections.get(key) ?? 0) + 1);
    return null;
  }
}

function runSequence(cmds: Array<{ k: number; seed: number }>): void {
  let s = deepFreeze(base());
  let lastInverse: OpBody[] = [];
  cmds.forEach((c, step) => {
    const now = NOW + (step + 1) * 1000;
    const g: G = { s, step, now, r: mulberry32(c.seed) };
    const kind = TABLE[c.k % TABLE.length] as string;
    let body: OpBody | null;
    if (kind === 'undo') {
      // Applying an inverse as a fresh op exercises person.unmerge, governance.restore etc.
      body = lastInverse.length === 1 ? (lastInverse[0] as OpBody) : lastInverse.length ? { type: 'batch', ops: lastInverse } : null;
    } else if (kind === 'batch') {
      const first = simple(g);
      const r1 = first ? tryApply(s, first, now) : null;
      const second = r1 ? simple({ ...g, s: r1.state, step: step + 0.5 }) : null;
      body = first && second ? { type: 'batch', ops: [first, second] } : first;
    } else {
      body = (GENS[kind] as (g: G) => OpBody | null)(g);
    }
    if (!body) return;
    deepFreeze(body);
    const prev = s;
    const result = tryApply(prev, body, now);
    tally(kind, result !== null);
    if (!result) return;

    const next = deepFreeze(result.state);
    expect(validateState(next), `${kind}: ${JSON.stringify(body)}`).toEqual([]);

    deepFreeze(result.inverse);
    const undo = applyOps(next, result.inverse, { actor: OWNER, now: now + 1 });
    deepFreeze(undo.state);
    expect(withoutNewRecords(undo.state, prev), `undo of ${kind}: ${JSON.stringify(body)}`).toStrictEqual(prev);
    expect(validateState(undo.state)).toEqual([]);

    const redo = applyOps(undo.state, deepFreeze(undo.inverse), { actor: OWNER, now: now + 2 });
    expect(redo.state, `redo of ${kind}: ${JSON.stringify(body)}`).toStrictEqual(next);

    // Projection must cope with every reachable state and op (smoke check; leaks are covered by
    // privacy.property.test.ts).
    const viewers = Object.keys(next.members).sort();
    const viewer = viewers[step % viewers.length] as string;
    expect(() => JSON.stringify(projectState(next, viewer, TODAY))).not.toThrow();
    expect(() => JSON.stringify(projectOp(body, next, viewer, TODAY))).not.toThrow();

    s = next;
    lastInverse = result.inverse;
  });
}

// size 'max' makes lengths uniform up to maxLength (the default biases towards ~10 commands).
const commands = fc.array(fc.record({ k: fc.nat(TABLE.length - 1), seed: fc.integer() }), { minLength: 10, maxLength: 80, size: 'max' });

describe('model-based op sequences', () => {
  it('invariants hold, inverses restore the previous state, inputs are never mutated', () => {
    fc.assert(fc.property(commands, runSequence), { numRuns: Number(process.env.MODEL_RUNS ?? 400) });
  }, 120_000);

  afterAll(() => {
    if (process.env.MODEL_STATS) console.log(JSON.stringify([...stats]), [...rejections].sort((a, b) => b[1] - a[1]).slice(0, 25));
    // Guard against a generator that silently stops producing valid ops for some kind.
    for (const kind of new Set(TABLE)) {
      expect(stats.get(kind)?.ok ?? 0, `no successful ${kind} op was generated`).toBeGreaterThan(0);
    }
  });
});
