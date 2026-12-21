/**
 * Shared fixtures: a deterministic id factory, a rich tree exercising every
 * construct the GEDCOM round trip must preserve, and a structural view of a
 * state that ignores record ids the formats do not carry.
 */
import { emptyTree, validateState, type Id, type Name, type TreeState } from '@ft/core';
import type { FamilyDate } from '@ft/dates';

export const NOW = Date.UTC(2026, 0, 15, 10, 30, 0);
export const OWNER = 'user-owner';

export function counterIds(prefix = 'id'): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

const PLACEHOLDER = 'To enter tooltip data here click on  Submit -> Report Correction on Top Right';
export { PLACEHOLDER as TOOLTIP_PLACEHOLDER };

/** Builds a state record by record; ids are explicit so tests can refer to them. */
export function richTree(): TreeState {
  const s = emptyTree({ name: 'Joshi family', packs: ['india'], defaultVariant: 'india/mr' }, OWNER, NOW, 'Owner Name');
  const base = { createdBy: OWNER, createdAt: NOW };
  const person = (id: Id, sex: 'male' | 'female' | 'other' | 'unknown', living: 'living' | 'deceased' | 'unknown', placeholder = false): void => {
    s.persons[id] = { id, sex, living, ...base, ...(placeholder ? { placeholder: true } : {}) };
  };
  let nameN = 0;
  const name = (personId: Id, fields: Partial<Name> & Pick<Name, 'parts'>): Id => {
    const id = `n${++nameN}`;
    s.names[id] = { id, personId, kind: 'birth', script: 'Latn', primary: true, ...fields };
    return id;
  };
  let linkN = 0;
  const link = (childId: Id, parentId: Id, kind: TreeState['parentLinks'][string]['kind'], extra: { unionId?: Id; siblingRank?: number } = {}): void => {
    const id = `l${++linkN}`;
    s.parentLinks[id] = { id, childId, parentId, kind, ...extra };
  };
  let eventN = 0;
  const event = (fields: Omit<TreeState['events'][string], 'id'>): void => {
    const id = `e${++eventN}`;
    s.events[id] = { id, ...fields };
  };
  const greg = (year?: number, month?: number, day?: number): FamilyDate['parts'] => ({
    calendar: 'gregorian',
    ...(year !== undefined ? { year } : {}),
    ...(month !== undefined ? { month } : {}),
    ...(day !== undefined ? { day } : {}),
  });

  person('ramchandra', 'male', 'deceased');
  person('sita', 'female', 'deceased');
  person('gita', 'female', 'living');
  person('vinayak', 'male', 'living');
  person('shobha', 'female', 'living');
  person('mohan', 'male', 'living');
  person('aditya', 'male', 'living');
  person('foster-kid', 'unknown', 'living');
  person('step-kid', 'female', 'living');
  person('dattak-son', 'male', 'unknown');
  person('godfather', 'other', 'unknown');
  person('unknown-father', 'unknown', 'unknown', true);
  person('orphan-line', 'male', 'living');
  person('ex-wife', 'female', 'living');

  const rLatn = name('ramchandra', { parts: [{ type: 'honorific', value: 'Dr.' }, { type: 'given', value: 'Ramchandra' }, { type: 'surname', value: 'Joshi' }] });
  name('ramchandra', {
    script: 'Deva',
    variantOf: rLatn,
    parts: [
      { type: 'given', value: 'रामचंद्र' },
      { type: 'surname', value: 'जोशी' },
    ],
  });
  name('sita', { kind: 'married', parts: [{ type: 'given', value: 'Sita' }, { type: 'surname', value: 'Joshi' }] });
  name('sita', {
    kind: 'birth',
    primary: false,
    parts: [
      { type: 'given', value: 'Sita' },
      { type: 'father-name', value: 'Hari' },
      { type: 'surname', value: 'Kale' },
    ],
  });
  name('gita', { parts: [{ type: 'given', value: 'Gita' }, { type: 'nickname', value: 'Gitu' }, { type: 'surname', value: 'Patil' }] });
  name('gita', { kind: 'alias', primary: false, parts: [{ type: 'given', value: 'Geeta' }, { type: 'middle', value: 'S.' }, { type: 'surname', value: 'Patil' }] });
  name('vinayak', { parts: [{ type: 'given', value: 'Vinayak' }, { type: 'surname', value: 'Joshi' }, { type: 'suffix', value: 'Jr.' }] });
  name('shobha', { parts: [{ type: 'given', value: 'Shobha' }, { type: 'surname', value: 'Joshi' }] });
  name('mohan', { parts: [{ type: 'given', value: 'Mohan' }, { type: 'surname', value: 'Joshi' }] });
  name('aditya', { parts: [{ type: 'given', value: 'Aditya' }, { type: 'surname', value: 'Joshi' }] });
  name('foster-kid', { parts: [{ type: 'given', value: 'Ravi' }] });
  name('step-kid', { parts: [{ type: 'given', value: 'Neha' }, { type: 'surname', value: 'Deshmukh' }] });
  name('dattak-son', { kind: 'religious', parts: [{ type: 'given', value: 'Govind' }, { type: 'surname', value: 'Joshi' }] });
  name('godfather', { parts: [{ type: 'given', value: 'Madhav' }, { type: 'surname', value: 'Kulkarni' }] });
  name('orphan-line', { parts: [{ type: 'given', value: 'Sameer' }, { type: 'surname', value: 'Joshi' }] });
  name('ex-wife', { parts: [{ type: 'given', value: 'Leela' }, { type: 'surname', value: 'Pawar' }] });

  // Two concurrent wives.
  s.unions.u1 = { id: 'u1', partners: ['ramchandra', 'sita'], kind: 'marriage', status: 'current', start: { parts: greg(1945, 5, 10) }, order: { ramchandra: 1, sita: 1 } };
  s.unions.u2 = { id: 'u2', partners: ['ramchandra', 'gita'], kind: 'marriage', status: 'current', start: { parts: greg(1960, 3) }, order: { ramchandra: 2, gita: 1 } };
  s.unions.u3 = {
    id: 'u3',
    partners: ['vinayak', 'ex-wife'],
    kind: 'partnership',
    status: 'divorced',
    start: { parts: greg(1975), qualifier: 'about' },
    end: { parts: greg(1980, 6, 1) },
  };

  link('vinayak', 'ramchandra', 'birth', { unionId: 'u1', siblingRank: 1 });
  link('vinayak', 'sita', 'birth', { unionId: 'u1', siblingRank: 1 });
  link('shobha', 'ramchandra', 'birth', { unionId: 'u1', siblingRank: 2 });
  link('shobha', 'sita', 'birth', { unionId: 'u1', siblingRank: 2 });
  link('mohan', 'ramchandra', 'birth', { unionId: 'u2', siblingRank: 1 });
  link('mohan', 'gita', 'birth', { unionId: 'u2', siblingRank: 1 });
  link('aditya', 'ramchandra', 'adoptive', { unionId: 'u1' });
  link('aditya', 'sita', 'adoptive', { unionId: 'u1' });
  link('foster-kid', 'gita', 'foster');
  link('step-kid', 'ramchandra', 'step', { unionId: 'u2' });
  link('step-kid', 'gita', 'birth', { unionId: 'u2' });
  link('dattak-son', 'vinayak', 'dattak');
  link('orphan-line', 'unknown-father', 'birth');
  link('unknown-father', 'ramchandra', 'unknown');

  s.places.pune = { id: 'pune', name: 'Pune', names: { Deva: 'पुणे' }, location: { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata' } };
  s.places.nashik = { id: 'nashik', name: 'Nashik, Maharashtra' };

  event({ personId: 'ramchandra', type: 'birth', date: { parts: greg(1920) }, placeId: 'pune' });
  event({ personId: 'ramchandra', type: 'death', date: { parts: greg(1990), qualifier: 'before' } });
  event({ personId: 'ramchandra', type: 'cremation', placeId: 'nashik' });
  event({ personId: 'ramchandra', type: 'occupation', description: 'Physician' });
  event({ personId: 'ramchandra', type: 'custom', customType: 'Shashtipurti', date: { parts: greg(1980, 1, 26) } });
  event({ personId: 'sita', type: 'birth', date: { parts: greg(1925, 7), qualifier: 'estimated' } });
  event({ personId: 'sita', type: 'death', date: { parts: { calendar: 'gregorian' }, original: 'during the monsoon after the war' } });
  event({
    personId: 'mohan',
    type: 'birth',
    date: { parts: { calendar: 'hindu-amanta', year: 2018, masa: 'phalguna', paksha: 'krishna', tithi: 11 } },
    observeBy: 'hindu',
  });
  event({ personId: 'vinayak', type: 'birth', date: { parts: greg(1948), rangeEnd: greg(1949) } });
  event({ personId: 'vinayak', type: 'thread-ceremony', date: { parts: greg(1956, 4), qualifier: 'after' }, placeId: 'pune' });
  event({ personId: 'shobha', type: 'birth', date: { parts: greg(1950, 2, 28), qualifier: 'calculated' } });
  event({ personId: 'shobha', type: 'residence', date: { parts: greg(1970), rangeEnd: greg(1985), original: 'FROM 1970 TO 1985' }, placeId: 'nashik' });
  event({ personId: 'aditya', type: 'naming', date: { parts: greg(1962, 11, 3) } });
  event({ personId: 'gita', type: 'migration', description: 'Moved to Mumbai' });
  event({ unionId: 'u1', type: 'marriage', date: { parts: greg(1945, 5, 10) }, placeId: 'pune' });
  event({ unionId: 'u3', type: 'divorce', date: { parts: greg(1980, 6, 1) } });

  s.ties.t1 = { id: 't1', fromId: 'godfather', toId: 'vinayak', kind: 'godparent', occasion: 'naming', label: 'Kaka' };
  s.ties.t2 = { id: 't2', fromId: 'gita', toId: 'foster-kid', kind: 'guardian' };

  // A pack field carries its field's privacy group, as @ft/packs' attributeFor stores it.
  s.attributes.a1 = { id: 'a1', personId: 'ramchandra', key: 'india.gotra', value: 'Kashyap', sensitivity: 'special', group: 'special', consent: { grantedBy: OWNER, at: NOW } };
  s.attributes.a2 = { id: 'a2', personId: 'vinayak', key: 'contact.email', value: 'vinayak@example.org', sensitivity: 'normal' };
  s.attributes.a3 = { id: 'a3', personId: 'vinayak', key: 'custom.height-cm', value: 172, sensitivity: 'normal' };
  s.attributes.a4 = { id: 'a4', personId: 'shobha', key: 'custom.vegetarian', value: true, sensitivity: 'normal' };

  s.notes.note1 = { id: 'note1', personId: 'ramchandra', body: 'Ran the village dispensary.\nKnown as Doctor Kaka.', authorUserId: OWNER, createdAt: NOW };
  s.notes.note2 = { id: 'note2', personId: 'vinayak', body: 'Editors only.', authorUserId: OWNER, createdAt: NOW, audience: 'editors' };
  s.notes.note3 = { id: 'note3', personId: 'sita', body: 'Only for two people.', authorUserId: OWNER, createdAt: NOW, audience: { only: ['vinayak', 'shobha'] } };
  s.notes.note4 = { id: 'note4', body: 'The family originally came from Ratnagiri. @handle in text.', authorUserId: OWNER, createdAt: NOW };

  s.media.m1 = {
    id: 'm1',
    kind: 'photo',
    storageKey: 'trees/t1/photo-1.jpg',
    mime: 'image/jpeg',
    bytes: 1234,
    personIds: ['ramchandra', 'sita'],
    caption: 'Wedding',
    thumb: { storageKey: 'trees/t1/photo-1-thumb.jpg', mime: 'image/jpeg', bytes: 99 },
    profileFor: ['sita'],
    sourceHash: `sha256:${'5e'.repeat(32)}`,
    uploadedBy: OWNER,
    createdAt: NOW,
  };

  s.settings.founderIds = ['ramchandra'];
  const problems = validateState(s);
  if (problems.length) throw new Error(`richTree is invalid: ${JSON.stringify(problems)}`);
  return s;
}

type Rec = Record<string, unknown>;

const sortBy = <T>(xs: T[], key: (x: T) => string): T[] => [...xs].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

/**
 * JSON with object keys sorted and undefined values dropped, so equal content
 * gives an equal sort key whatever order a writer built the object in.
 */
function canon(x: unknown): string {
  if (x === undefined) return 'undefined';
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map((v) => (v === undefined ? 'null' : canon(v))).join(',')}]`;
  const entries = Object.entries(x as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canon(v)}`).join(',')}}`;
}

function dateView(d: FamilyDate | undefined): Rec | undefined {
  if (!d) return undefined;
  const { approx: _a, ...rest } = d;
  const out: Rec = { ...rest };
  if (out.qualifier === 'exact') delete out.qualifier;
  return out;
}

/**
 * The tree as the formats can carry it: people and unions by id; names,
 * links, events, ties, attributes and notes by content.
 */
export function structure(state: TreeState, opts: { media?: boolean } = {}): Rec {
  const names = Object.values(state.names);
  const nameKey = (n: Name): string => `${n.kind}|${n.script}|${canon(n.parts)}`;
  const byId = new Map(names.map((n) => [n.id, n]));
  const place = (id: Id | undefined): Rec | undefined => {
    const p = id !== undefined ? state.places[id] : undefined;
    return p ? { name: p.name, names: p.names, location: p.location } : undefined;
  };
  return {
    persons: sortBy(Object.values(state.persons), (p) => p.id).map((p) => ({ id: p.id, sex: p.sex, living: p.living, placeholder: p.placeholder === true })),
    names: sortBy(
      names.map((n) => ({
        personId: n.personId,
        kind: n.kind,
        script: n.script,
        parts: n.parts,
        primary: n.primary,
        variantOf: n.variantOf !== undefined ? nameKey(byId.get(n.variantOf) as Name) : undefined,
      })),
      (n) => `${n.personId}|${n.kind}|${n.script}|${canon(n.parts)}`,
    ),
    parentLinks: sortBy(
      Object.values(state.parentLinks).map((l) => ({ childId: l.childId, parentId: l.parentId, kind: l.kind, unionId: l.unionId, siblingRank: l.siblingRank })),
      (l) => `${l.childId}|${l.parentId}`,
    ),
    unions: sortBy(Object.values(state.unions), (u) => u.id).map((u) => ({
      id: u.id,
      partners: [...u.partners].sort(),
      kind: u.kind,
      status: u.status,
      start: dateView(u.start),
      end: dateView(u.end),
      order: u.order,
    })),
    events: sortBy(
      Object.values(state.events).map((e) => ({
        owner: e.personId ?? `union:${e.unionId}`,
        type: e.type,
        customType: e.customType,
        date: dateView(e.date),
        place: place(e.placeId),
        description: e.description,
        observeBy: e.observeBy,
        observedParts: e.observedParts,
      })),
      // The whole content breaks ties: events alike in owner, type, date and
      // description (e.g. two undated births at different places) must not fall
      // back to storage order, which differs between a tree and its round trip.
      (e) => `${e.owner}|${e.type}|${canon(e.date)}|${e.description ?? ''}|${canon(e)}`,
    ),
    ties: sortBy(
      Object.values(state.ties).map((t) => ({ fromId: t.fromId, toId: t.toId, kind: t.kind, occasion: t.occasion, label: t.label })),
      (t) => `${t.fromId}|${t.toId}|${t.kind}`,
    ),
    attributes: sortBy(
      Object.values(state.attributes).map((a) => ({ personId: a.personId, key: a.key, value: a.value, sensitivity: a.sensitivity, group: a.group, consent: a.consent })),
      (a) => `${a.personId}|${a.key}`,
    ),
    notes: sortBy(
      Object.values(state.notes).map((n) => ({ personId: n.personId, body: n.body, audience: n.audience })),
      (n) => `${n.personId ?? ''}|${n.body}`,
    ),
    ...(opts.media
      ? { media: sortBy(Object.values(state.media), (m) => m.storageKey).map((m) => ({ kind: m.kind, storageKey: m.storageKey, mime: m.mime, personIds: [...m.personIds].sort(), caption: m.caption })) }
      : {}),
    settings: { packs: state.settings.packs, defaultVariant: state.settings.defaultVariant, founderIds: state.settings.founderIds },
  };
}

/** Drops undefined values so toEqual compares what is present. */
export function clean<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}
