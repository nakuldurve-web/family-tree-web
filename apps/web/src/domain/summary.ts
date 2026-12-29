/** Readable one-line summaries of op bodies, for the review queue. */
import type { Id, Name, OpBody, TreeState } from '@ft/core';
import { devanagariName, formatParts } from '@ft/names';
import { getLocale, t, type MessageKey } from '../i18n';
import { DEFAULT_VARIANT, variantOfLocale } from './culture';
import { describeKey } from './terms';

type Labeler = (personId: Id) => string;

/** "parent link", "couple"…: the thing an op is about. */
const thing = (entity: string): string => t(`sum.thing.${entity}` as MessageKey);
/** A name not in the tree yet, in the letters the site shows names in. */
const asShown = (name: string): string => (getLocale() === 'mr' ? devanagariName(name) : name);
const wordLine = (word: string, path: string | undefined): string => {
  const relation = path === undefined ? null : describeKey(path, variantOfLocale() ?? DEFAULT_VARIANT);
  return relation ? t('sum.wordFor', { word, relation }) : t('sum.word', { word });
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
      // A married woman by the name she has now, whichever record comes first.
      if (!newNames.has(n.personId) || n.kind === 'married') newNames.set(n.personId, asShown(formatParts(n.parts, ['given', 'surname']) || n.parts.map((p) => p.value).join(' ')));
    }
  }
  const who = (id: Id | undefined): string => {
    if (!id) return t('sum.someone');
    return newNames.get(id) || label(id) || (state.persons[id]?.placeholder ? t('sum.unknownParent') : t('sum.someone'));
  };
  const lines: string[] = [];
  const add = (s: string) => {
    if (!lines.includes(s)) lines.push(s);
  };
  for (const b of flat) {
    switch (b.type) {
      case 'entity.put':
        if (b.entity === 'person') add(b.value.placeholder ? t('sum.addUnknownParent') : t('sum.add', { name: who(b.value.id) }));
        else if (b.entity === 'parentLink') add(t('sum.parent', { parent: who(b.value.parentId), child: who(b.value.childId) }));
        else if (b.entity === 'union') add(t('sum.couple', { a: who(b.value.partners[0]), b: who(b.value.partners[1]) }));
        else if (b.entity === 'event') add(t('sum.addDate', { event: t(`sum.event.${b.value.type}` as MessageKey), name: who(b.value.personId ?? undefined) }));
        else if (b.entity === 'name') {
          if (!state.persons[b.value.personId] || newNames.get(b.value.personId)) break;
          add(t('sum.addName', { name: who(b.value.personId) }));
        } else if (b.entity === 'termOverride') {
          add(wordLine(b.value.term, b.value.path));
        } else add(t('sum.addThing', { thing: thing(b.entity) }));
        break;
      case 'entity.patch': {
        if (b.entity === 'termOverride' && typeof b.patch.term === 'string') {
          add(wordLine(b.patch.term, state.termOverrides[b.id]?.path));
          break;
        }
        const rec = (state as unknown as Record<string, Record<string, { personId?: Id }>>)[collectionOf(b.entity)]?.[b.id];
        const personId = b.entity === 'person' ? b.id : rec?.personId;
        add(personId ? t('sum.changePerson', { name: who(personId) }) : t('sum.changeThing', { thing: thing(b.entity) }));
        break;
      }
      case 'entity.delete':
        add(b.entity === 'person' ? t('sum.remove', { name: who(b.id) }) : t('sum.removeThing', { thing: thing(b.entity) }));
        break;
      case 'entity.restore':
        add(b.entity === 'person' ? t('sum.restore', { name: who(b.id) }) : t('sum.restoreThing', { thing: thing(b.entity) }));
        break;
      case 'siblings.reorder':
        add(t('sum.order', { name: who(b.parentId) }));
        break;
      case 'person.merge':
        add(t('sum.merge', { from: who(b.mergeId), into: who(b.keepId) }));
        break;
      default:
        add(b.type === 'claim.request' ? t('sum.claim', { name: who(b.claim.personId) }) : t('sum.other'));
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
