/**
 * Random op generators for model-based property tests (model.property.test.ts,
 * projection.closure.property.test.ts).
 *
 * Each command carries a seed that is interpreted against the current state to build an op
 * that is usually valid (ids are picked from existing records).
 */
import type { FamilyDate } from '@ft/dates';
import { ATTRIBUTE_GROUPS, FIELD_GROUPS, OpError, applyOp, type Audience, type EntityKind, type Id, type OpBody, type Role, type TreeState } from '../src/index';
import { OWNER } from './helpers';

export type Rnd = () => number;

export function mulberry32(seed: number): Rnd {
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

export interface G {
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

export const GENS: Record<string, (g: G) => OpBody | null> = {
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
      ...(coin(g, 0.25) ? { group: choose(g, ATTRIBUTE_GROUPS) } : {}),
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
      ...(coin(g, 0.3) ? { thumb: { storageKey: `k${g.step}t`, mime: 'image/jpeg', bytes: 2 } } : {}),
      ...(ps.length > 0 && coin(g, 0.4) ? { profileFor: ps.slice(0, 1) } : {}),
      ...(coin(g, 0.2) ? { sourceHash: `sha256:${'0'.repeat(63)}${g.step % 10}` } : {}),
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
  putTerm: (g) => {
    const family = coin(g);
    const personId = coin(g) ? choose(g, recs(g, 'persons'))?.id : undefined;
    return put('termOverride', {
      id: `to${g.step}`,
      scope: family ? 'family' : { userId: choose(g, memberIds(g)) ?? OWNER },
      ...(!family && personId ? { personId } : {}),
      path: 'father.brother',
      variant: 'mr',
      term: `kaka${g.step}`,
    });
  },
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
        if (coin(g, 0.25)) return coin(g) ? patch('attribute', id, { group: choose(g, ATTRIBUTE_GROUPS) }) : patch('attribute', id, {}, ['group']);
        return coin(g) ? patch('attribute', id, { personId: p }) : patch('attribute', id, { key: choose(g, ['india.gotra', 'contact.email', 'occupation']) });
      case 'ties':
        return patch('tie', id, coin(g) ? { fromId: p } : { toId: p });
      case 'media':
        return coin(g, 0.3) ? patch('media', id, { personIds: [p], profileFor: [p] }) : patch('media', id, { personIds: [p] }, ['profileFor']);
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
        if (which === 2) {
          // An undefined entry is accepted (JSON drops it); it must not leak into stored records.
          const extra = coin(g, 0.3) ? { [choose(g, FIELD_GROUPS) as string]: undefined } : {};
          return patch('person', id, { privacy: { ...extra, [choose(g, FIELD_GROUPS) as string]: audience(g) } });
        }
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
      case 'events': {
        if (coin(g, 0.3)) {
          // Moving an event to another place (or none) changes which places viewers hold.
          const place = choose(g, recs(g, 'places'));
          return place && coin(g, 0.7) ? patch('event', id, { placeId: place.id }) : patch('event', id, {}, ['placeId']);
        }
        if (coin(g, 0.3)) return patch('event', id, {}, ['date', 'description']);
        return coin(g) ? patch('event', id, { date: date(g) }) : patch('event', id, { description: `D${g.step}` });
      }
      case 'attributes':
        return patch('attribute', id, { value: coin(g) ? null : `w${g.step}` });
      case 'places':
        return patch('place', id, { name: `Renamed ${g.step}` });
      case 'media': {
        const people = Array.isArray(rec.personIds) ? (rec.personIds as string[]) : [];
        if (coin(g, 0.25)) return people.length > 0 && coin(g) ? patch('media', id, { profileFor: people.slice(-1) }) : patch('media', id, {}, ['profileFor']);
        return coin(g) ? patch('media', id, { caption: `C${g.step}` }) : patch('media', id, { audience: audience(g) });
      }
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
  /**
   * A member without a node claims an unclaimed person and is approved in one batch, so that
   * approved claims are common and later end (claimDecide revokes, memberRemove releases),
   * leaving formerly claimed people whose 'self' no longer falls back to admins.
   */
  claimCycle: (g) => {
    const claimed = new Set(Object.values(g.s.claims).filter((c) => c.status === 'approved').map((c) => c.userId));
    const u = choose(g, memberIds(g).filter((x) => g.s.members[x]?.personId === undefined && !claimed.has(x)));
    const p = choose(g, recs(g, 'persons').filter((x) => x.claimedBy === undefined && !x.placeholder).map((x) => x.id));
    if (!u || !p) return null;
    const id = `c${g.step}`;
    return {
      type: 'batch',
      ops: [
        { type: 'claim.request', claim: { id, personId: p, userId: u, status: 'pending', requestedAt: g.now } },
        { type: 'claim.decide', id, status: 'approved' },
      ],
    };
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
  /**
   * A pending suggestion whose op names a record nobody has created yet (its target, person or
   * union). The comment carries the put that creates it, which createAhead replays later.
   */
  suggestAhead: (g) => {
    const author = choose(g, memberIds(g));
    const ahead = simple({ ...g, step: g.step + 200_000 });
    if (!author || !ahead || ahead.type !== 'entity.put') return null;
    let later: TreeState;
    try {
      later = applyOp(g.s, ahead, { actor: OWNER, now: g.now }).state;
    } catch (e) {
      if (e instanceof OpError) return null;
      throw e;
    }
    const id = String(ahead.value.id);
    let inner: OpBody | null = null;
    for (let k = 0; k < 12 && !inner; k++) {
      const b = simple({ ...g, s: later, step: g.step + 300_000 + k });
      if (b && JSON.stringify(b).includes(`"${id}"`)) inner = b;
    }
    if (!inner) return null;
    return {
      type: 'suggestion.create',
      suggestion: { id: `s${g.step}`, authorUserId: author, ops: [inner], status: 'pending', comment: `ahead:${JSON.stringify(ahead)}`, createdAt: g.now },
    };
  },
  /** Creates the record a suggestAhead suggestion is waiting for. */
  createAhead: (g) => {
    const waiting = Object.values(g.s.suggestions).filter((x) => typeof x.comment === 'string' && x.comment.startsWith('ahead:'));
    const sg = choose(g, waiting);
    return sg ? (JSON.parse((sg.comment as string).slice('ahead:'.length)) as OpBody) : null;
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
export function simple(g: G): OpBody | null {
  return (GENS[choose(g, SIMPLE) as string] as (g: G) => OpBody | null)(g);
}

// Weighted command table: puts and edits dominate so the tree grows.
export const TABLE: string[] = [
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
  'claimCycle',
  'suggestionCreate',
  'suggestionDecide',
  'settings',
  'batch',
  ...Array<string>(2).fill('undo'),
];


/**
 * The body for command `c` at `step` against `s`, or null when the generator found nothing
 * to do. 'undo' replays the last inverse; 'batch' combines two simple ops, the second built
 * against the state after the first (`tryApply` returns null when the first is rejected).
 */
export function commandBody(
  s: TreeState,
  step: number,
  now: number,
  c: { k: number; seed: number },
  lastInverse: OpBody[],
  tryApply: (s: TreeState, body: OpBody, now: number) => { state: TreeState } | null,
  table: readonly string[] = TABLE,
): { kind: string; body: OpBody | null } {
  const g: G = { s, step, now, r: mulberry32(c.seed) };
  const kind = table[c.k % table.length] as string;
  if (kind === 'undo') {
    // Applying an inverse as a fresh op exercises person.unmerge, governance.restore etc.
    const body = lastInverse.length === 1 ? (lastInverse[0] as OpBody) : lastInverse.length ? ({ type: 'batch', ops: lastInverse } as OpBody) : null;
    return { kind, body };
  }
  if (kind === 'batch') {
    const first = simple(g);
    const r1 = first ? tryApply(s, first, now) : null;
    // A distinct step keeps the second op's new ids apart from later steps' ids.
    const second = r1 ? simple({ ...g, s: r1.state, step: step + 100_000 }) : null;
    return { kind, body: first && second ? { type: 'batch', ops: [first, second] } : first };
  }
  return { kind, body: (GENS[kind] as (g: G) => OpBody | null)(g) };
}
