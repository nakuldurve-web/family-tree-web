/**
 * Incremental construction of a valid TreeState for the importers. It keeps
 * the indexes needed to refuse, before they are stored, records that would
 * break core invariants (cycles, more than two birth parents, duplicate links
 * or attributes), so importers can report the judgement call instead.
 */
import { MAX_NAME } from '@ft/api-contract';
import {
  emptyTree,
  type Attribute,
  type AttributeGroup,
  type AttributeValue,
  type Audience,
  type Id,
  type LifeEvent,
  type MediaItem,
  type Millis,
  type Name,
  type ParentLink,
  type ParentLinkKind,
  type Person,
  type Place,
  type Sensitivity,
  type Tie,
  type TreeState,
  type Union,
  type UserId,
} from '@ft/core';
import type { GeoLocation } from '@ft/dates';
import { indiaPack } from '@ft/pack-india';
import { fieldForKey, groupForAttribute, type CulturePack } from '@ft/packs';
import type { BaseImportOptions } from '../types';
import { assertMillis, chunkText, idSource, isValidId } from './util';

/** The packs an import reads attribute groups from when the options name none. */
export const DEFAULT_IMPORT_PACKS: readonly CulturePack[] = [indiaPack];

export type LinkRefusal = 'self' | 'duplicate' | 'cycle' | 'too-many-birth-parents' | 'missing-person';

export function checkImportOptions(opts: BaseImportOptions): void {
  if (typeof opts !== 'object' || opts === null) throw new TypeError('@ft/import-export: options are required');
  // The owner keys the member record, so it must be a wire-valid user id (A-Z a-z 0-9 _ . : ~ -).
  if (!isValidId(opts.owner)) throw new TypeError('@ft/import-export: owner must be a user id (1-64 of A-Z a-z 0-9 _ . : ~ -)');
  assertMillis(opts.now);
  if (typeof opts.treeName !== 'string' || opts.treeName.trim() === '') throw new TypeError('@ft/import-export: treeName must not be empty');
  if (opts.treeName.length > MAX_NAME) throw new TypeError(`@ft/import-export: treeName must be at most ${MAX_NAME} characters`);
}

export class TreeBuilder {
  readonly state: TreeState;
  readonly ids: ReturnType<typeof idSource>;
  readonly owner: UserId;
  readonly now: Millis;
  /** Packs whose fields give imported attributes their privacy group. */
  readonly packs: CulturePack[];
  private readonly parents = new Map<Id, Id[]>();
  private readonly births = new Map<Id, number>();
  private readonly linkKeys = new Set<string>();
  private readonly attrKeys = new Set<string>();
  private readonly placeKeys = new Map<string, Id>();

  constructor(opts: BaseImportOptions) {
    checkImportOptions(opts);
    this.owner = opts.owner;
    this.now = opts.now;
    this.ids = idSource(opts.newId);
    if (opts.packs !== undefined && !Array.isArray(opts.packs)) throw new TypeError('@ft/import-export: packs must be an array of culture packs');
    this.packs = [...(opts.packs ?? DEFAULT_IMPORT_PACKS)];
    this.state = emptyTree({ name: opts.treeName }, opts.owner, opts.now);
  }

  person(fields: Partial<Omit<Person, 'createdBy' | 'createdAt'>> = {}, id?: Id): Person {
    const pid = id !== undefined && this.ids.take(id) ? id : this.ids.next();
    const p: Person = { id: pid, sex: fields.sex ?? 'unknown', living: fields.living ?? 'unknown', createdBy: this.owner, createdAt: this.now };
    if (fields.placeholder) p.placeholder = true;
    this.state.persons[pid] = p;
    return p;
  }

  name(fields: Omit<Name, 'id'>): Name {
    const n: Name = { id: this.ids.next(), ...fields };
    this.state.names[n.id] = n;
    return n;
  }

  union(partners: [Id, Id], fields: Partial<Omit<Union, 'id' | 'partners'>> = {}, id?: Id): Union {
    const uid = id !== undefined && this.ids.take(id) ? id : this.ids.next();
    const u: Union = { id: uid, partners, kind: fields.kind ?? 'marriage', status: fields.status ?? 'current' };
    if (fields.start) u.start = fields.start;
    if (fields.end) u.end = fields.end;
    if (fields.order && Object.keys(fields.order).length) u.order = fields.order;
    this.state.unions[uid] = u;
    return u;
  }

  /** True when `ancestor` is reachable from `id` through parent links. */
  isAncestor(id: Id, ancestor: Id): boolean {
    const seen = new Set<Id>([id]);
    const queue = [id];
    while (queue.length) {
      const x = queue.pop() as Id;
      for (const p of this.parents.get(x) ?? []) {
        if (p === ancestor) return true;
        if (!seen.has(p)) {
          seen.add(p);
          queue.push(p);
        }
      }
    }
    return false;
  }

  hasLink(childId: Id, parentId: Id): boolean {
    return this.linkKeys.has(`${childId}\u0000${parentId}`);
  }

  birthParentCount(childId: Id): number {
    return this.births.get(childId) ?? 0;
  }

  parentIds(childId: Id): readonly Id[] {
    return this.parents.get(childId) ?? [];
  }

  /** Why the link cannot be added, or null when it can. */
  linkRefusal(childId: Id, parentId: Id, kind: ParentLinkKind): LinkRefusal | null {
    if (!this.state.persons[childId] || !this.state.persons[parentId]) return 'missing-person';
    if (childId === parentId) return 'self';
    if (this.hasLink(childId, parentId)) return 'duplicate';
    if (kind === 'birth' && this.birthParentCount(childId) >= 2) return 'too-many-birth-parents';
    if (this.isAncestor(parentId, childId)) return 'cycle';
    return null;
  }

  link(childId: Id, parentId: Id, kind: ParentLinkKind, extra: { unionId?: Id; siblingRank?: number } = {}): ParentLink | LinkRefusal {
    const refusal = this.linkRefusal(childId, parentId, kind);
    if (refusal) return refusal;
    const l: ParentLink = { id: this.ids.next(), childId, parentId, kind };
    if (extra.unionId !== undefined) l.unionId = extra.unionId;
    if (extra.siblingRank !== undefined) l.siblingRank = extra.siblingRank;
    this.state.parentLinks[l.id] = l;
    this.linkKeys.add(`${childId}\u0000${parentId}`);
    this.parents.set(childId, [...(this.parents.get(childId) ?? []), parentId]);
    if (kind === 'birth') this.births.set(childId, this.birthParentCount(childId) + 1);
    return l;
  }

  event(fields: Omit<LifeEvent, 'id'>): LifeEvent {
    const e: LifeEvent = { id: this.ids.next(), ...fields };
    this.state.events[e.id] = e;
    return e;
  }

  /** A place, reusing an earlier one with the same name and location. */
  place(name: string, names?: Record<string, string>, location?: GeoLocation): Id {
    const key = `${name}\u0000${location ? `${location.lat},${location.lng}` : ''}`;
    const existing = this.placeKeys.get(key);
    if (existing) {
      const p = this.state.places[existing] as Place;
      if (names) p.names = { ...(p.names ?? {}), ...names };
      if (location && !p.location) p.location = location;
      return existing;
    }
    const p: Place = { id: this.ids.next(), name };
    if (names && Object.keys(names).length) p.names = names;
    if (location) p.location = location;
    this.state.places[p.id] = p;
    this.placeKeys.set(key, p.id);
    return p.id;
  }

  /** One note, or several when the text is longer than the wire limit. Returns their ids. */
  note(body: string, personId?: Id, audience?: Audience): Id[] {
    return chunkText(body).map((piece) => {
      const n = { id: this.ids.next(), body: piece, authorUserId: this.owner, createdAt: this.now } as TreeState['notes'][string];
      if (personId !== undefined) n.personId = personId;
      if (audience !== undefined) n.audience = audience;
      this.state.notes[n.id] = n;
      return n.id;
    });
  }

  hasAttribute(personId: Id, key: string): boolean {
    return this.attrKeys.has(`${personId}\u0000${key}`);
  }

  /**
   * Null when the person already has an attribute with this key. When the key
   * names a field of one of the builder's packs, the attribute gets that
   * field's privacy group (groupForAttribute) and `group` is ignored;
   * otherwise it keeps `group`, if given.
   */
  attribute(
    personId: Id,
    key: string,
    value: AttributeValue,
    sensitivity: Sensitivity = 'normal',
    consent?: Attribute['consent'],
    group?: AttributeGroup,
  ): Attribute | null {
    if (this.hasAttribute(personId, key)) return null;
    const a: Attribute = { id: this.ids.next(), personId, key, value, sensitivity };
    const stored = fieldForKey(this.packs, key) !== undefined ? groupForAttribute(this.packs, key, sensitivity) : group;
    if (stored !== undefined) a.group = stored;
    if (consent) a.consent = consent;
    this.state.attributes[a.id] = a;
    this.attrKeys.add(`${personId}\u0000${key}`);
    return a;
  }

  media(fields: Omit<MediaItem, 'id' | 'uploadedBy' | 'createdAt'>): MediaItem {
    const m: MediaItem = { id: this.ids.next(), ...fields, uploadedBy: this.owner, createdAt: this.now };
    this.state.media[m.id] = m;
    return m;
  }

  tie(fields: Omit<Tie, 'id'>): Tie {
    const t: Tie = { id: this.ids.next(), ...fields };
    this.state.ties[t.id] = t;
    return t;
  }
}

export function refusalText(r: LinkRefusal): string {
  switch (r) {
    case 'self':
      return 'a person cannot be their own parent';
    case 'duplicate':
      return 'the child is already linked to this parent';
    case 'cycle':
      return 'it would make the person their own ancestor';
    case 'too-many-birth-parents':
      return 'the child already has two birth parents';
    case 'missing-person':
      return 'one of the people does not exist';
  }
}
