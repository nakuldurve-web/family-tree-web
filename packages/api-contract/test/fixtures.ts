import type {
  Attribute,
  Claim,
  EntityKind,
  EntityMap,
  LifeEvent,
  MediaItem,
  Member,
  Name,
  Note,
  ParentLink,
  Person,
  Place,
  Suggestion,
  TermOverride,
  Tie,
  TreeSettings,
  TreeState,
  Union,
  Op,
  OpBody,
  SeqOp,
} from '@ft/core';
import { DEFAULT_PRIVACY, emptyTree } from '@ft/core';
import type { FamilyDate, GeoLocation } from '@ft/dates';

export const NOW = 1_700_000_000_000;
export const OWNER = 'u-owner';
export const OP_ID = '6f1c2a5e-8b7d-4c1e-9f3a-2b4c6d8e0a1b';
export const HLC = '00lp8xk3c00:0000:client-1';

export const clone = <T>(v: T): T => structuredClone(v);

export const location: GeoLocation = { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata', elevation: 560, label: 'Pune' };

export const fullDate: FamilyDate = {
  parts: { calendar: 'hindu-amanta', year: 2080, masa: 'bhadrapada', adhik: false, paksha: 'krishna', tithi: 15 },
  qualifier: 'about',
  rangeEnd: { calendar: 'gregorian', year: 2024, month: 10, day: 2 },
  original: 'Bhadrapada amavasya, around 2023',
  approx: { year: 2023, month: 10, day: 14 },
};

export const person: Person = {
  id: 'p1',
  sex: 'female',
  living: 'living',
  placeholder: false,
  claimedBy: 'u-1',
  managedBy: ['p2'],
  privacy: { contact: 'self', media: { only: ['p2', 'p3'] } },
  createdBy: OWNER,
  createdAt: NOW,
};
export const minimalPerson: Person = { id: 'p2', sex: 'unknown', living: 'unknown', createdBy: OWNER, createdAt: NOW };

export const name: Name = {
  id: 'n1',
  personId: 'p1',
  kind: 'birth',
  script: 'Deva',
  parts: [
    { type: 'given', value: 'सुनीता' },
    { type: 'surname', value: 'जोशी' },
  ],
  primary: true,
  variantOf: 'n0',
};

export const parentLink: ParentLink = { id: 'l1', childId: 'p1', parentId: 'p2', kind: 'birth', unionId: 'u1', siblingRank: 2 };

export const union: Union = {
  id: 'u1',
  partners: ['p2', 'p3'],
  kind: 'marriage',
  status: 'widowed',
  start: { parts: { calendar: 'gregorian', year: 1970, month: 5 } },
  end: fullDate,
  order: { p2: 1, p3: 2 },
};

export const tie: Tie = { id: 't1', fromId: 'p3', toId: 'p1', kind: 'godparent', occasion: 'baptism', label: 'Padrino' };

export const lifeEvent: LifeEvent = {
  id: 'e1',
  personId: 'p1',
  type: 'death',
  date: fullDate,
  placeId: 'pl1',
  description: 'Peacefully at home',
  observeBy: 'hindu',
  observedParts: { calendar: 'hindu-purnimanta', masa: 'ashvin', paksha: 'krishna', tithi: 14 },
};
export const unionEvent: LifeEvent = { id: 'e2', unionId: 'u1', type: 'custom', customType: 'Sakharpuda' };

export const attribute: Attribute = {
  id: 'a1',
  personId: 'p1',
  key: 'india.gotra',
  value: 'Kashyap',
  sensitivity: 'special',
  consent: { grantedBy: 'u-1', at: NOW },
};

export const place: Place = { id: 'pl1', name: 'Pune', names: { Deva: 'पुणे', Latn: 'Pune' }, location };

export const media: MediaItem = {
  id: 'm1',
  kind: 'photo',
  storageKey: 'trees/t1/media/m1',
  mime: 'image/jpeg',
  bytes: 123456,
  personIds: ['p1', 'p2'],
  caption: 'Wedding, 1970',
  audience: 'editors',
  uploadedBy: OWNER,
  createdAt: NOW,
};

export const note: Note = { id: 'no1', personId: 'p1', body: 'Loved gardening.', authorUserId: OWNER, audience: 'self', createdAt: NOW };

export const termOverride: TermOverride = { id: 'to1', scope: { userId: 'u-1' }, path: 'F.Z', variant: 'india/mr', term: 'Akka' };
export const personTermOverride: TermOverride = { id: 'to3', scope: { userId: 'u-1' }, personId: 'p1', path: 'person', variant: 'india/mr', term: 'Akku' };
export const familyTermOverride: TermOverride = { id: 'to2', scope: 'family', path: 'F.eB.W', variant: 'india/hi', term: 'Tai' };

export const member: Member = { userId: 'u-1', role: 'editor', personId: 'p1', displayName: 'Sunita', joinedAt: NOW };

export const claim: Claim = {
  id: 'c1',
  personId: 'p1',
  userId: 'u-1',
  status: 'approved',
  inviteCode: 'abcDEF123_-',
  requestedAt: NOW,
  decidedBy: OWNER,
  decidedAt: NOW + 1,
};

export const settings: TreeSettings = {
  name: 'Joshi family',
  packs: ['india'],
  defaultVariant: 'india/mr',
  referenceLocation: location,
  privacy: clone(DEFAULT_PRIVACY),
  founderIds: ['p3'],
  minorAge: 18,
  createdAt: NOW,
};

/** One valid record of every entity kind (with most optional fields set). */
export const ENTITY_FIXTURES: { [K in EntityKind]: EntityMap[K] } = {
  person,
  name,
  parentLink,
  union,
  tie,
  event: lifeEvent,
  attribute,
  place,
  media,
  note,
  termOverride,
};

/** A patch of one field per entity kind, and an optional key that may be unset (null when none may). */
export const PATCH_FIXTURES: { [K in EntityKind]: { patch: Partial<Omit<EntityMap[K], 'id'>>; unsetKey: string | null } } = {
  person: { patch: { living: 'deceased' }, unsetKey: 'placeholder' },
  name: { patch: { parts: [{ type: 'given', value: 'Sunita' }] }, unsetKey: 'variantOf' },
  parentLink: { patch: { siblingRank: 1 }, unsetKey: 'unionId' },
  union: { patch: { status: 'divorced' }, unsetKey: 'end' },
  tie: { patch: { label: 'Madrina' }, unsetKey: 'occasion' },
  event: { patch: { description: 'Updated' }, unsetKey: 'placeId' },
  attribute: { patch: { value: 42 }, unsetKey: 'consent' },
  place: { patch: { name: 'Poona' }, unsetKey: 'location' },
  media: { patch: { caption: 'New caption' }, unsetKey: 'audience' },
  note: { patch: { body: 'Edited' }, unsetKey: 'personId' },
  termOverride: { patch: { term: 'Atya' }, unsetKey: null },
};

export const suggestion: Suggestion = {
  id: 's1',
  authorUserId: 'u-2',
  ops: [
    { type: 'entity.put', entity: 'person', value: minimalPerson },
    { type: 'batch', ops: [{ type: 'entity.patch', entity: 'person', id: 'p2', patch: { sex: 'male' } }] },
  ],
  status: 'pending',
  comment: 'Adding my uncle',
  createdAt: NOW,
};

/** Every op type at least once, entity ops for every kind (including the server-only entity.forget). */
export function allBodies(): OpBody[] {
  const kinds = Object.keys(ENTITY_FIXTURES) as EntityKind[];
  const puts = kinds.map((k) => ({ type: 'entity.put', entity: k, value: ENTITY_FIXTURES[k] }) as OpBody);
  const patches = kinds.map((k) => ({ type: 'entity.patch', entity: k, id: 'x1', patch: PATCH_FIXTURES[k].patch }) as OpBody);
  return [
    ...puts,
    ...patches,
    { type: 'entity.delete', entity: 'person', id: 'p1' },
    { type: 'entity.delete', entity: 'union', id: 'u1', at: NOW },
    { type: 'entity.restore', entity: 'note', id: 'no1' },
    { type: 'entity.forget', entity: 'attribute', id: 'a1' },
    { type: 'siblings.reorder', parentId: 'p2', childIds: ['p1', 'p4'] },
    { type: 'person.merge', keepId: 'p1', mergeId: 'p9' },
    {
      type: 'person.unmerge',
      keepId: 'p1',
      mergeId: 'p9',
      restore: { person: [{ ...minimalPerson, id: 'p9', deletedAt: NOW }], name: [name], parentLink: [parentLink] },
      claims: [claim],
      members: [member],
      founderIds: ['p9'],
    },
    { type: 'settings.patch', patch: { name: 'Renamed', minorAge: 21 }, unset: ['referenceLocation'] },
    { type: 'member.put', member },
    { type: 'member.patch', userId: 'u-1', patch: { role: 'admin' }, unset: ['displayName'] },
    { type: 'member.remove', userId: 'u-1' },
    { type: 'claim.request', claim: { ...claim, status: 'pending', decidedBy: undefined, decidedAt: undefined } },
    { type: 'claim.decide', id: 'c1', status: 'revoked' },
    { type: 'suggestion.create', suggestion },
    { type: 'suggestion.decide', id: 's1', status: 'approved', comment: 'Thanks' },
    { type: 'governance.restore', members: [member], claims: [claim], suggestions: [suggestion], persons: [person] },
    { type: 'batch', ops: [{ type: 'member.remove', userId: 'u-1' }, { type: 'batch', ops: [] }] },
  ];
}

/** allBodies() without the server-only bodies: everything a client may send. */
export function clientBodies(): OpBody[] {
  return allBodies().filter((b) => b.type !== 'entity.forget');
}

export function opOf(body: OpBody, extra: Partial<Pick<Op, 'opId' | 'actor' | 'hlc'>> = {}): Op {
  return { ...body, opId: OP_ID, actor: OWNER, hlc: HLC, ...extra };
}

export function seqOpOf(body: OpBody, seq = 1): SeqOp {
  return { ...opOf(body), seq };
}

/** A small but complete state with one record in every collection. */
export function sampleState(): TreeState {
  const s = emptyTree({ ...settings }, OWNER, NOW, 'Owner');
  return {
    ...s,
    persons: { p1: person, p2: minimalPerson },
    names: { n1: name },
    parentLinks: { l1: parentLink },
    unions: { u1: union },
    ties: { t1: tie },
    events: { e1: lifeEvent, e2: unionEvent },
    attributes: { a1: attribute },
    places: { pl1: place },
    media: { m1: media },
    notes: { no1: note },
    termOverrides: { to1: termOverride, to2: familyTermOverride },
    members: { ...s.members, 'u-1': member },
    claims: { c1: claim },
    suggestions: { s1: suggestion },
  };
}

/** JSON round trip (what the wire does to a value: drops undefined, rejects NaN …). */
export const wire = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));
