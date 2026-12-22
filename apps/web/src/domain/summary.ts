/** Readable one-line summaries of op bodies, for the review queue. */
import type { Id, Name, OpBody, TreeState } from '@ft/core';
import { formatParts } from '@ft/names';
import { DEFAULT_VARIANT } from './culture';
import { describeKey } from './terms';

type Labeler = (personId: Id) => string;

const ENTITY_WORDS: Record<string, string> = {
  person: 'person',
  name: 'name',
  parentLink: 'parent link',
  union: 'couple',
  tie: 'tie',
  event: 'event',
  attribute: 'detail',
  place: 'place',
  media: 'photo or file',
  note: 'note',
  termOverride: 'kinship term',
};

function leaves(bodies: readonly OpBody[], out: OpBody[] = [], depth = 0): OpBody[] {
  for (const b of bodies) {
    if (b.type === 'batch' && depth < 16) leaves(b.ops, out, depth + 1);
    else out.push(b);
  }
  return out;
}

/**
 * Lines such as "Add Ravi Kulkarni", "Ravi Kulkarni is a parent of Asha", "Change Asha's
 * dates". Names of people the ops create are read from the ops themselves.
 */
export function summarizeOps(bodies: readonly OpBody[], state: TreeState, label: Labeler): string[] {
  const flat = leaves(bodies);
  const newNames = new Map<Id, string>();
  for (const b of flat) {
    if (b.type === 'entity.put' && b.entity === 'name') {
      const n = b.value as Name;
      if (!newNames.has(n.personId)) newNames.set(n.personId, formatParts(n.parts, ['given', 'surname']) || n.parts.map((p) => p.value).join(' '));
    }
  }
  const who = (id: Id | undefined): string => {
    if (!id) return 'someone';
    return newNames.get(id) || label(id) || (state.persons[id]?.placeholder ? 'an unknown parent' : 'someone');
  };
  const lines: string[] = [];
  const add = (s: string) => {
    if (!lines.includes(s)) lines.push(s);
  };
  for (const b of flat) {
    switch (b.type) {
      case 'entity.put':
        if (b.entity === 'person') add(b.value.placeholder ? 'Add an unknown parent' : `Add ${who(b.value.id)}`);
        else if (b.entity === 'parentLink') add(`${who(b.value.parentId)} is a parent of ${who(b.value.childId)}`);
        else if (b.entity === 'union') add(`${who(b.value.partners[0])} and ${who(b.value.partners[1])} are a couple`);
        else if (b.entity === 'event') add(`Add a ${b.value.type} date for ${who(b.value.personId ?? undefined)}`);
        else if (b.entity === 'name') {
          if (!state.persons[b.value.personId] || newNames.get(b.value.personId)) break;
          add(`Add a name for ${who(b.value.personId)}`);
        } else if (b.entity === 'termOverride') {
          const relation = describeKey(b.value.path, DEFAULT_VARIANT);
          add(relation ? `Use the word “${b.value.term}” for ${relation}` : `Use the word “${b.value.term}”`);
        } else add(`Add a ${ENTITY_WORDS[b.entity] ?? b.entity}`);
        break;
      case 'entity.patch': {
        if (b.entity === 'termOverride' && typeof b.patch.term === 'string') {
          const path = state.termOverrides[b.id]?.path;
          const relation = path === undefined ? null : describeKey(path, DEFAULT_VARIANT);
          add(relation ? `Use the word “${b.patch.term}” for ${relation}` : `Use the word “${b.patch.term}”`);
          break;
        }
        const rec = (state as unknown as Record<string, Record<string, { personId?: Id }>>)[collectionOf(b.entity)]?.[b.id];
        const personId = b.entity === 'person' ? b.id : rec?.personId;
        add(personId ? `Change details of ${who(personId)}` : `Change a ${ENTITY_WORDS[b.entity] ?? b.entity}`);
        break;
      }
      case 'entity.delete':
        add(b.entity === 'person' ? `Remove ${who(b.id)}` : `Remove a ${ENTITY_WORDS[b.entity] ?? b.entity}`);
        break;
      case 'entity.restore':
        add(b.entity === 'person' ? `Bring back ${who(b.id)}` : `Bring back a ${ENTITY_WORDS[b.entity] ?? b.entity}`);
        break;
      case 'siblings.reorder':
        add(`Set the birth order of ${who(b.parentId)}'s children`);
        break;
      case 'person.merge':
        add(`Merge ${who(b.mergeId)} into ${who(b.keepId)}`);
        break;
      default:
        add(b.type);
    }
  }
  return lines;
}

function collectionOf(entity: string): string {
  const map: Record<string, string> = {
    person: 'persons',
    name: 'names',
    parentLink: 'parentLinks',
    union: 'unions',
    tie: 'ties',
    event: 'events',
    attribute: 'attributes',
    place: 'places',
    media: 'media',
    note: 'notes',
    termOverride: 'termOverrides',
  };
  return map[entity] ?? entity;
}
