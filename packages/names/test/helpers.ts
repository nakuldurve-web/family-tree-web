import {
  emptyTree,
  type Name,
  type NamePart,
  type ParentLink,
  type ParentLinkKind,
  type Person,
  type Sex,
  type TreeState,
  type Union,
} from '@ft/core';
import type { NameRules } from '../src/index';

export const NOW = 1_700_000_000_000;
export const OWNER = 'u-owner';

export function base(): TreeState {
  return emptyTree({ name: 'Names test tree' }, OWNER, NOW, 'Owner');
}

export const person = (id: string, sex: Sex = 'unknown', extra: Partial<Person> = {}): Person => ({
  id,
  sex,
  living: 'living',
  createdBy: OWNER,
  createdAt: NOW,
  ...extra,
});

export const parts = (spec: Record<string, string> | Array<[NamePart['type'], string]>): NamePart[] =>
  Array.isArray(spec) ? spec.map(([type, value]) => ({ type, value })) : Object.entries(spec).map(([type, value]) => ({ type: type as NamePart['type'], value }));

export const name = (id: string, personId: string, p: NamePart[], extra: Partial<Name> = {}): Name => ({
  id,
  personId,
  kind: 'birth',
  script: 'Latn',
  parts: p,
  primary: true,
  ...extra,
});

export const link = (id: string, childId: string, parentId: string, kind: ParentLinkKind = 'birth', extra: Partial<ParentLink> = {}): ParentLink => ({
  id,
  childId,
  parentId,
  kind,
  ...extra,
});

export const union = (id: string, a: string, b: string, extra: Partial<Union> = {}): Union => ({
  id,
  partners: [a, b],
  kind: 'marriage',
  status: 'current',
  ...extra,
});

/** Builds a TreeState from records (no op validation; tests target names, not core). */
export function tree(records: {
  persons?: Person[];
  names?: Name[];
  links?: ParentLink[];
  unions?: Union[];
}): TreeState {
  const s = base();
  for (const p of records.persons ?? []) s.persons[p.id] = p;
  for (const n of records.names ?? []) s.names[n.id] = n;
  for (const l of records.links ?? []) s.parentLinks[l.id] = l;
  for (const u of records.unions ?? []) s.unions[u.id] = u;
  return s;
}

/** Recursively freezes a value so tests fail if a pure function mutates its input. */
export function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

/** Marathi naming as in the India pack example: Given + Father's/Husband's given name + Surname. */
export const MARATHI_RULES: NameRules = {
  display: {
    full: ['given', 'father-name', 'husband-name', 'surname'],
    short: ['given', 'surname'],
    formal: ['honorific', 'given', 'father-name', 'husband-name', 'surname'],
    sort: ['surname', 'given'],
    initials: ['given', 'surname'],
  },
  computed: [
    { part: 'father-name', from: 'birth-father', sourcePart: 'given', when: 'unmarried' },
    { part: 'husband-name', from: 'current-husband', sourcePart: 'given', when: 'married', sex: 'female' },
  ],
  preferKind: ['married', 'birth'],
  scripts: ['Latn', 'Deva'],
};

export const PLAIN_RULES: NameRules = {
  display: {
    full: ['honorific', 'given', 'middle', 'surname', 'suffix'],
    short: ['given', 'surname'],
    formal: ['honorific', 'given', 'surname'],
    sort: ['surname', 'given'],
    initials: ['given', 'surname'],
  },
  scripts: ['Latn'],
};
