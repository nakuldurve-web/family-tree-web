import { emptyTree, type Id, type LifeEvent, type ParentLink, type ParentLinkKind, type Person, type TreeState, type Union } from '@ft/core';

export const NOW = 1_700_000_000_000;

/** Small mutable builder over a core TreeState (records inserted directly, like a loaded snapshot). */
export class TreeBuilder {
  readonly state: TreeState = emptyTree({ name: 'Layout test' }, 'u-owner', NOW);
  private n = 0;

  person(id: Id, extra: Partial<Person> = {}): this {
    this.state.persons[id] = { id, sex: 'unknown', living: 'living', createdBy: 'u-owner', createdAt: NOW, ...extra };
    return this;
  }

  persons(...ids: Id[]): this {
    for (const id of ids) this.person(id);
    return this;
  }

  link(childId: Id, parentId: Id, kind: ParentLinkKind = 'birth', extra: Partial<ParentLink> = {}): this {
    const id = `l${++this.n}`;
    this.state.parentLinks[id] = { id, childId, parentId, kind, ...extra };
    return this;
  }

  /** Links a child to both partners of a union, tagged with the union. */
  child(unionId: Id, childId: Id, extra: Partial<ParentLink> = {}, kind: ParentLinkKind = 'birth'): this {
    const u = this.state.unions[unionId];
    if (!u) throw new Error(`no union ${unionId}`);
    if (!this.state.persons[childId]) this.person(childId);
    this.link(childId, u.partners[0], kind, { unionId, ...extra });
    this.link(childId, u.partners[1], kind, { unionId, ...extra });
    return this;
  }

  union(id: Id, a: Id, b: Id, extra: Partial<Union> = {}): this {
    for (const p of [a, b]) if (!this.state.persons[p]) this.person(p);
    this.state.unions[id] = { id, partners: [a, b], kind: 'marriage', status: 'current', ...extra };
    return this;
  }

  born(personId: Id, year: number, month?: number, day?: number): this {
    const id = `e${++this.n}`;
    const parts: { calendar: 'gregorian'; year: number; month?: number; day?: number } = { calendar: 'gregorian', year };
    if (month !== undefined) parts.month = month;
    if (day !== undefined) parts.day = day;
    const ev: LifeEvent = { id, personId, type: 'birth', date: { parts } as LifeEvent['date'] };
    this.state.events[id] = ev;
    return this;
  }

  remove(collection: 'persons' | 'parentLinks' | 'unions', id: Id): this {
    const rec = this.state[collection][id];
    if (rec) rec.deletedAt = NOW;
    return this;
  }
}
