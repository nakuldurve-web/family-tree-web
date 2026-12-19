import {
  applyOps, emptyTree,
  type EntityKind, type EntityMap, type LifeEvent, type OpBody, type Person, type Role, type TreeState, type Union,
} from '@ft/core';
import type { CalendarContext, FamilyDate, GregorianDay } from '@ft/dates';
import type { CulturePack, FieldDef, ReminderDef } from '../src/index';

export const NOW = 1_700_000_000_000;
export const OWNER = 'u-owner';
export const PUNE = { lat: 18.5204, lng: 73.8567, tz: 'Asia/Kolkata', label: 'Pune' };
export const PUNE_CTX: CalendarContext = { location: PUNE };

export const day = (year: number, month: number, d: number): GregorianDay => ({ year, month, day: d });
export const iso = (d: GregorianDay): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

export function gdate(year: number | undefined, month?: number, d?: number, extra: Partial<FamilyDate> = {}): FamilyDate {
  const parts: FamilyDate['parts'] = { calendar: 'gregorian' };
  if (year !== undefined) parts.year = year;
  if (month !== undefined) parts.month = month;
  if (d !== undefined) parts.day = d;
  return { parts, ...extra };
}

const field = (f: Partial<FieldDef> & Pick<FieldDef, 'key'>): FieldDef => ({
  label: { en: f.key },
  type: 'text',
  sensitivity: 'normal',
  group: 'attributes',
  inherit: 'none',
  keepOnMarriage: true,
  ...f,
});

export const REMINDERS: ReminderDef[] = [
  { id: 'birthday', label: { en: 'Birthday' }, source: { kind: 'event', eventType: 'birth', observeBy: 'gregorian' }, defaultOn: true, leadDays: [0, 1] },
  {
    id: 'shraddha',
    label: { en: 'Shraddha', mr: 'श्राद्ध' },
    source: { kind: 'event', eventType: 'death', observeBy: 'hindu' },
    tithiObservance: 'aparahna',
    defaultOn: true,
    leadDays: [0, 3],
  },
  { id: 'death-anniversary', label: { en: 'Death anniversary' }, source: { kind: 'event', eventType: 'death', observeBy: 'gregorian' }, defaultOn: false, leadDays: [0] },
  { id: 'wedding', label: { en: 'Wedding anniversary' }, source: { kind: 'event', eventType: 'marriage', observeBy: 'gregorian' }, defaultOn: false, leadDays: [0, 7] },
  { id: 'pitru-paksha', label: { en: 'Pitru Paksha begins' }, source: { kind: 'fixed', observance: 'pitru-paksha-start' }, defaultOn: true, leadDays: [0] },
  { id: 'sarva-pitri', label: { en: 'Sarva Pitri Amavasya' }, source: { kind: 'fixed', observance: 'sarva-pitri-amavasya' }, defaultOn: false, leadDays: [0] },
];

/** A small but complete pack that passes validatePack and checkPack. */
export function testPack(): CulturePack {
  return {
    id: 'testpack',
    version: '1.0.0',
    name: { en: 'Test pack', mr: 'चाचणी' },
    variants: [
      { id: 'mr', label: { en: 'Marathi', mr: 'मराठी' }, locale: 'mr-IN', calendar: 'hindu-amanta', script: 'Deva', direction: 'ltr' },
      { id: 'hi', label: { en: 'Hindi' }, locale: 'hi-IN', calendar: 'hindu-purnimanta', script: 'Deva', direction: 'ltr' },
      {
        id: 'en-IN',
        label: { en: 'Indian English' },
        locale: 'en-IN',
        calendar: 'gregorian',
        script: 'Latn',
        direction: 'ltr',
        names: { display: { full: ['given', 'surname'], short: ['given'], formal: ['surname'], sort: ['surname', 'given'], initials: ['given'] }, scripts: ['Latn'] },
      },
    ],
    defaultVariant: 'mr',
    kinship: {
      rules: [
        { pattern: 'F', terms: { mr: 'baba', hi: 'pitaji', en: 'father' } },
        { pattern: 'F.eB', terms: { mr: 'kaka', hi: 'tau', 'en-IN': 'uncle' } },
        { pattern: 'Spo.yB', when: { viewerSex: 'female' }, terms: { hi: 'devar' }, note: 'husband’s younger brother' },
      ],
      fallback: {
        words: {
          mr: { F: 'वडील', M: 'आई', eB: 'मोठा भाऊ' },
          hi: { F: 'पिता', M: 'माता' },
          en: { F: 'father', M: 'mother', eB: 'elder brother' },
        },
        possessive: { mr: '{owner}चे {thing}', hi: '{owner} के {thing}', en: "{owner}'s {thing}" },
        self: { mr: 'स्वतः', hi: 'स्वयं', en: 'self' },
      },
    },
    names: {
      display: {
        full: ['given', 'father-name', 'surname'],
        short: ['given'],
        formal: ['given', 'surname'],
        sort: ['surname', 'given'],
        initials: ['given', 'surname'],
      },
      computed: [{ part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried' }],
      scripts: ['Deva', 'Latn'],
    },
    fields: [
      field({ key: 'gotra', sensitivity: 'special', group: 'special', inherit: 'patrilineal', keepOnMarriage: true, disabledIn: ['EEA'] }),
      field({ key: 'native-place', type: 'place', inherit: 'patrilineal' }),
      field({
        key: 'kuldevi',
        type: 'select',
        options: [
          { value: 'tulja-bhavani', label: { en: 'Tulja Bhavani' } },
          { value: 'ekvira', label: { en: 'Ekvira' } },
        ],
        sensitivity: 'special',
        group: 'special',
        inherit: 'patrilineal',
      }),
      field({ key: 'us-only-hidden', disabledIn: ['US', 'CA'] }),
      field({ key: 'vow', type: 'boolean', group: 'notes' }),
    ],
    calendars: ['gregorian', 'hindu-amanta', 'hindu-purnimanta'],
    reminders: REMINDERS.map((r) => structuredClone(r)),
    privacyDefaults: { livingAdult: { contact: 'self' }, deceased: { special: 'self' } },
    linkKinds: ['birth', 'adoptive', 'step', 'dattak'],
    tieKinds: ['godparent', 'guardian'],
  };
}

/**
 * testPack() plus the newer kinship and name-rule features: qualified patterns,
 * rule review metadata, gendered possessives with oblique forms, words with an
 * oblique form, and 'latest-husband' / statuses / linkKinds name rules.
 * Passes validatePack and checkPack.
 */
export function richPack(): CulturePack {
  const p = testPack();
  p.kinship.rules.unshift(
    {
      pattern: 'F~step',
      terms: { mr: 'सावत्र वडील', hi: 'सौतेले पिता', 'en-IN': 'stepfather' },
      review: { status: 'reviewed', confidence: { mr: 'medium', hi: 'high' }, by: 'Test reviewer', note: 'checked with two speakers' },
    },
    { pattern: '(F|M)~adoptive', terms: { 'en-IN': 'adoptive parent' }, review: { status: 'draft' } },
    { pattern: 'Par~nonbirth.Sib~half', terms: { en: 'parent’s half-sibling' } },
    { pattern: 'F.eB~half', terms: { 'en-IN': 'father’s elder half-brother' } },
    { pattern: 'H~former', terms: { 'en-IN': 'former husband' }, review: { status: 'disputed', confidence: { 'en-IN': 'low' } } },
  );
  p.kinship.fallback.words.mr = { F: { word: 'वडील', oblique: 'वडिलां', gender: 'n' }, M: 'आई', eB: { word: 'मोठा भाऊ' } };
  p.kinship.fallback.possessive.hi = { m: '{owner} का {thing}', f: '{owner} की {thing}', oblique: '{owner} के {thing}' };
  p.kinship.fallback.possessive.mr = {
    m: '{owner}चा {thing}',
    f: '{owner}ची {thing}',
    n: '{owner}चे {thing}',
    oblique: { m: '{owner}च्या {thing}', f: '{owner}च्या {thing}' },
  };
  p.names.computed = [
    { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'always', sex: 'male', linkKinds: ['dattak', 'adoptive', 'birth'] },
    { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried', statuses: ['current', 'widowed'], linkKinds: ['dattak', 'adoptive', 'birth'] },
    { part: 'husband-name', from: 'latest-husband', sourcePart: 'given', when: 'married', sex: 'female', statuses: ['current', 'widowed'] },
  ];
  return p;
}

const put = <K extends EntityKind>(entity: K, value: EntityMap[K]): OpBody => ({ type: 'entity.put', entity, value }) as OpBody;

/** Builds a valid TreeState through core.applyOps so fixtures obey core's invariants. */
export class TreeBuilder {
  private readonly bodies: OpBody[] = [];

  person(id: string, extra: Partial<Person> = {}): this {
    this.bodies.push(put('person', { id, sex: 'male', living: 'living', createdBy: OWNER, createdAt: NOW, ...extra }));
    return this;
  }

  event(id: string, value: Omit<LifeEvent, 'id'>): this {
    this.bodies.push(put('event', { id, ...value }));
    return this;
  }

  born(personId: string, date: FamilyDate, extra: Partial<LifeEvent> = {}): this {
    return this.event(`birth-${personId}`, { personId, type: 'birth', date, ...extra });
  }

  died(personId: string, date: FamilyDate, extra: Partial<LifeEvent> = {}): this {
    return this.event(`death-${personId}`, { personId, type: 'death', date, ...extra });
  }

  union(id: string, a: string, b: string, extra: Partial<Union> = {}): this {
    this.bodies.push(put('union', { id, partners: [a, b], kind: 'marriage', status: 'current', ...extra }));
    return this;
  }

  member(userId: string, role: Role, personId?: string): this {
    this.bodies.push({ type: 'member.put', member: { userId, role, joinedAt: NOW, ...(personId ? { personId } : {}) } });
    return this;
  }

  /** Approved claim: `userId` (already a member) becomes `personId`. */
  claim(personId: string, userId: string): this {
    const id = `claim-${personId}-${userId}`;
    this.bodies.push({ type: 'claim.request', claim: { id, personId, userId, status: 'pending', requestedAt: NOW } });
    this.bodies.push({ type: 'claim.decide', id, status: 'approved' });
    return this;
  }

  delete(entity: EntityKind, id: string): this {
    this.bodies.push({ type: 'entity.delete', entity, id });
    return this;
  }

  raw(body: OpBody): this {
    this.bodies.push(body);
    return this;
  }

  build(): TreeState {
    return applyOps(emptyTree({ name: 'Packs fixture' }, OWNER, NOW), this.bodies, { actor: OWNER, now: NOW }).state;
  }
}
