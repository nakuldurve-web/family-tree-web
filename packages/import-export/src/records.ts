/**
 * From an imported TreeState to the records the importTree route takes
 * (@ft/api-contract ImportRecords): what a client sends after converting a
 * file in the browser with importLegacy, importGedcom or importJson.
 *
 * - Only the nine importable kinds go (IMPORT_KINDS). Media items are left out
 *   (no file exists for them in the new tree; the count is reported), and so
 *   are term overrides, members, claims, suggestions and settings: the tree
 *   keeps its own.
 * - Deleted records are left out (a new tree starts without history), and so
 *   is whatever only made sense with them: a link, union, tie, event,
 *   attribute or note of a person left out, a link or event of a union left
 *   out. A reference that is merely optional (Name.variantOf, ParentLink.unionId,
 *   LifeEvent.placeId, a guardian in Person.managedBy) is removed instead.
 * - Authorship is the importer's: Person.createdBy and Note.authorUserId
 *   become `owner`, Person.claimedBy is dropped (claims are made in the tree)
 *   and an Attribute.consent is kept only when `owner` gave it. The server
 *   rewrites these again; doing it here makes the preview honest.
 *
 * Pure: the input state is not changed.
 */
import type { Attribute, Id, LifeEvent, Name, Note, ParentLink, Person, Tie, TreeState, Union, UserId } from '@ft/core';
import type { ImportRecords, ImportTreeCounts } from '@ft/api-contract';

export interface PreparedImport {
  records: ImportRecords;
  /** Records per kind that will be sent. */
  counts: ImportTreeCounts;
  /** What was left out. */
  skipped: {
    /** Media items (photos, documents): not imported. */
    media: number;
    /** Deleted records, and records that only belonged to them. */
    deleted: number;
    /** Family and personal term overrides (JSON backups only). */
    termOverrides: number;
  };
}

const live = <T extends { deletedAt?: number }>(o: Record<Id, T>): T[] => Object.values(o).filter((r) => r.deletedAt === undefined);

/** See the module doc. */
export function toImportRecords(state: TreeState, owner: UserId): PreparedImport {
  const all =
    Object.keys(state.persons).length +
    Object.keys(state.names).length +
    Object.keys(state.parentLinks).length +
    Object.keys(state.unions).length +
    Object.keys(state.ties).length +
    Object.keys(state.events).length +
    Object.keys(state.attributes).length +
    Object.keys(state.places).length +
    Object.keys(state.notes).length;

  const persons = new Map<Id, Person>(live(state.persons).map((p) => [p.id, p]));
  let unions = live(state.unions);
  const places = live(state.places);
  const placeIds = new Set(places.map((p) => p.id));

  // Unions need both partners; links and events need their union (when they name one).
  unions = unions.filter((u) => u.partners.every((p) => persons.has(p)));
  const unionIds = new Set(unions.map((u) => u.id));

  const names = live(state.names).filter((n) => persons.has(n.personId));
  const nameIds = new Set(names.map((n) => n.id));
  const parentLinks = live(state.parentLinks).filter((l) => persons.has(l.childId) && persons.has(l.parentId));
  const ties = live(state.ties).filter((t) => persons.has(t.fromId) && persons.has(t.toId));
  const events = live(state.events).filter((e) => (e.personId !== undefined ? persons.has(e.personId) : e.unionId !== undefined && unionIds.has(e.unionId)));
  const attributes = live(state.attributes).filter((a) => persons.has(a.personId));
  const notes = live(state.notes).filter((n) => n.personId === undefined || persons.has(n.personId));

  const records: ImportRecords = {
    persons: [...persons.values()].map((p): Person => {
      const { claimedBy: _claimedBy, managedBy, ...rest } = p;
      const guardians = managedBy?.filter((g) => persons.has(g));
      return { ...rest, ...(guardians && guardians.length > 0 ? { managedBy: guardians } : {}), createdBy: owner };
    }),
    names: names.map((n): Name => {
      if (n.variantOf === undefined || nameIds.has(n.variantOf)) return n;
      const { variantOf: _v, ...rest } = n;
      return rest;
    }),
    parentLinks: parentLinks.map((l): ParentLink => {
      if (l.unionId === undefined || unionIds.has(l.unionId)) return l;
      const { unionId: _u, ...rest } = l;
      return rest;
    }),
    unions: unions as Union[],
    ties: ties as Tie[],
    events: events.map((e): LifeEvent => {
      if (e.placeId === undefined || placeIds.has(e.placeId)) return e;
      const { placeId: _p, ...rest } = e;
      return rest;
    }),
    attributes: attributes.map((a): Attribute => {
      if (a.consent === undefined || a.consent.grantedBy === owner) return a;
      const { consent: _c, ...rest } = a;
      return rest;
    }),
    places,
    notes: notes.map((n): Note => ({ ...n, authorUserId: owner })),
  } as ImportRecords;

  const counts: ImportTreeCounts = {
    persons: records.persons.length,
    names: records.names.length,
    parentLinks: records.parentLinks.length,
    unions: records.unions.length,
    ties: records.ties.length,
    events: records.events.length,
    attributes: records.attributes.length,
    places: records.places.length,
    notes: records.notes.length,
  };
  const sent = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    records,
    counts,
    skipped: { media: Object.keys(state.media).length, deleted: all - sent, termOverrides: Object.keys(state.termOverrides).length },
  };
}

/** A photo of the old family site that still lives at its old address (a media item with an "external:" key). */
export interface ExternalPhoto {
  /** The media item in the imported state (not sent: photos are copied separately). */
  mediaId: Id;
  /** Its people, by id; an import keeps record ids, so these are the imported people's ids. */
  personIds: Id[];
  /** The old address (http or https). Personal data: show it to the importer only, never log it. */
  url: string;
  caption?: string;
}

/**
 * The photos of an imported state that are links to the old site (storage key
 * "external:<url>", http or https, not deleted, with at least one person who is
 * imported), in a stable order. toImportRecords leaves media out; a client copies
 * these into private storage afterwards (fetch-remote, then the upload protocol).
 */
export function externalPhotos(state: TreeState): ExternalPhoto[] {
  const out: ExternalPhoto[] = [];
  for (const m of Object.values(state.media)) {
    if (m.deletedAt !== undefined || m.kind !== 'photo' || !m.storageKey.startsWith('external:')) continue;
    const url = m.storageKey.slice('external:'.length).trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const personIds = m.personIds.filter((p) => state.persons[p] !== undefined && state.persons[p].deletedAt === undefined);
    if (personIds.length === 0) continue;
    out.push({ mediaId: m.id, personIds, url, ...(m.caption !== undefined ? { caption: m.caption } : {}) });
  }
  return out.sort((a, b) => (a.mediaId < b.mediaId ? -1 : a.mediaId > b.mediaId ? 1 : 0));
}
