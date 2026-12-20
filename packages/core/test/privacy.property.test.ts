/**
 * Property: for random trees, random privacy settings and every viewer, no value that the
 * viewer must not see appears anywhere in JSON.stringify(projectState(...)) or in projected
 * ops; and every value they may see does appear (the projection does not over-hide).
 * Trees include ended (revoked), pending and rejected claims: only a revoked claim makes a
 * person formerly claimed, and then neither their 'self' nor their wards' falls back to admins.
 *
 * Visibility is computed by an oracle written independently of src/privacy.ts.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  ATTRIBUTE_GROUPS,
  FIELD_GROUPS,
  projectOp,
  projectState,
  type Audience,
  type AttributeGroup,
  type FieldGroup,
  type OpBody,
  type Person,
  type PrivacyDefaults,
  type Role,
  type TreeState,
} from '../src/index';
import { NOW, OWNER, TODAY, deepFreeze } from './helpers';

const USERS = ['u0', 'u1', 'u2', 'u3', 'u4', 'u5'];
const RANK: Record<Role, number> = { owner: 4, admin: 3, editor: 2, contributor: 1, viewer: 0 };

interface PersonSpec {
  living: Person['living'];
  birthYear: number;
  guardian: number | null;
  claimant: number | null;
  privacy: Array<[FieldGroup, AudSpec]>;
  noteAudience: AudSpec | null;
  noteAuthor: number;
  noteDeleted: boolean;
  mediaAudience: AudSpec | null;
  mediaOther: number | null;
  uploader: number;
  parent: number | null;
  /** Pack field group of an extra attribute (Attribute.group only narrows visibility). */
  attrGroup: AttributeGroup;
  /** An extra claim on the person by another user, in this state (a revoked one = an ended claim). */
  pastClaim: 'none' | 'pending' | 'rejected' | 'revoked';
}
type AudSpec = { k: 'members' | 'editors' | 'admins' | 'self' } | { k: 'only'; p: number };

const audSpec: fc.Arbitrary<AudSpec> = fc.oneof(
  fc.constantFrom('members', 'editors', 'admins', 'self').map((k) => ({ k }) as AudSpec),
  fc.nat(5).map((p) => ({ k: 'only', p }) as AudSpec),
);

const personSpec: fc.Arbitrary<PersonSpec> = fc.record({
  living: fc.constantFrom('living', 'deceased', 'unknown'),
  birthYear: fc.integer({ min: 1940, max: 2020 }),
  guardian: fc.option(fc.nat(5), { nil: null }),
  claimant: fc.option(fc.nat(5), { nil: null }),
  privacy: fc.array(fc.tuple(fc.constantFrom(...FIELD_GROUPS), audSpec), { maxLength: 4 }),
  noteAudience: fc.option(audSpec, { nil: null }),
  noteAuthor: fc.nat(5),
  noteDeleted: fc.boolean(),
  mediaAudience: fc.option(audSpec, { nil: null }),
  mediaOther: fc.option(fc.nat(5), { nil: null }),
  uploader: fc.nat(5),
  parent: fc.option(fc.nat(5), { nil: null }),
  attrGroup: fc.constantFrom(...ATTRIBUTE_GROUPS),
  pastClaim: fc.constantFrom('none', 'pending', 'rejected', 'revoked', 'revoked'),
});

const scenario: fc.Arbitrary<Scenario> = fc.record({
  persons: fc.array(personSpec, { minLength: 2, maxLength: 6 }),
  roles: fc.array(fc.constantFrom<Role>('admin', 'editor', 'contributor', 'viewer'), { minLength: 5, maxLength: 5 }),
  removed: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
  defaults: fc.array(audSpec, { minLength: 27, maxLength: 27 }),
});

interface Scenario {
  persons: PersonSpec[];
  roles: Role[];
  removed: boolean[];
  defaults: AudSpec[];
}

const pid = (i: number): string => `p${i}`;
const S = (what: string, i: number): string => `SECRET_${what}_${i}_`; // valid as a record id too

function toAudience(a: AudSpec, n: number): Audience {
  return a.k === 'only' ? { only: [pid(a.p % n)] } : a.k;
}

/** Builds a consistent TreeState (claims mirrored in persons and members) directly. */
function build(sc: Scenario): TreeState {
  const n = sc.persons.length;
  const cats = ['livingAdult', 'minor', 'deceased'] as const;
  const privacy = {} as PrivacyDefaults;
  cats.forEach((c, ci) => {
    privacy[c] = {} as Record<FieldGroup, Audience>;
    FIELD_GROUPS.forEach((g, gi) => (privacy[c][g] = toAudience(sc.defaults[ci * 9 + gi] as AudSpec, n)));
  });
  const s: TreeState = {
    persons: {}, names: {}, parentLinks: {}, unions: {}, ties: {}, events: {}, attributes: {}, places: {}, media: {},
    notes: {}, termOverrides: {}, members: {}, claims: {}, suggestions: {},
    settings: { name: 'T', packs: [], defaultVariant: '', privacy, minorAge: 18, createdAt: NOW },
  };
  s.members.u0 = { userId: 'u0', role: 'owner', joinedAt: NOW };
  sc.roles.forEach((role, i) => {
    const u = USERS[i + 1] as string;
    s.members[u] = { userId: u, role, joinedAt: NOW, ...(sc.removed[i] ? { removedAt: NOW } : {}) };
  });
  const claimedUsers = new Set<string>();
  sc.persons.forEach((p, i) => {
    const id = pid(i);
    const rec: Person = { id, sex: 'unknown', living: p.living, createdBy: OWNER, createdAt: NOW };
    if (p.guardian !== null && p.guardian % n !== i) rec.managedBy = [pid(p.guardian % n)];
    if (p.privacy.length) rec.privacy = Object.fromEntries(p.privacy.map(([g, a]) => [g, toAudience(a, n)]));
    const u = p.claimant !== null ? (USERS[p.claimant] as string) : null;
    if (u && !claimedUsers.has(u)) {
      claimedUsers.add(u);
      rec.claimedBy = u;
      const m = s.members[u];
      if (m) s.members[u] = { ...m, personId: id };
      s.claims[`c${i}`] = { id: `c${i}`, personId: id, userId: u, status: 'approved', requestedAt: NOW };
    }
    if (p.pastClaim !== 'none') {
      const decided = p.pastClaim === 'pending' ? {} : { decidedBy: 'u0', decidedAt: NOW };
      s.claims[`past${i}`] = { id: `past${i}`, personId: id, userId: 'u-left', status: p.pastClaim, requestedAt: NOW, ...decided };
    }
    s.persons[id] = rec;
    s.names[`n${i}`] = { id: `n${i}`, personId: id, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: S('name', i) }], primary: true };
    s.places[S('placeid', i)] = { id: S('placeid', i), name: S('place', i) };
    s.events[`e${i}`] = {
      id: `e${i}`, personId: id, type: 'birth', description: S('date', i), placeId: S('placeid', i),
      date: { parts: { calendar: 'gregorian', year: p.birthYear } },
    };
    s.attributes[`ac${i}`] = { id: `ac${i}`, personId: id, key: 'contact.email', value: S('contact', i), sensitivity: 'normal' };
    s.attributes[`as${i}`] = { id: `as${i}`, personId: id, key: 'india.gotra', value: S('special', i), sensitivity: 'special' };
    s.attributes[`aa${i}`] = { id: `aa${i}`, personId: id, key: 'india.native', value: S('attr', i), sensitivity: 'normal' };
    s.attributes[`ag${i}`] = { id: `ag${i}`, personId: id, key: 'india.thread', value: S('gattr', i), sensitivity: 'normal', group: p.attrGroup };
    s.notes[`nt${i}`] = {
      id: `nt${i}`, personId: id, body: S('note', i), authorUserId: USERS[p.noteAuthor] as string, createdAt: NOW,
      ...(p.noteAudience ? { audience: toAudience(p.noteAudience, n) } : {}),
      ...(p.noteDeleted ? { deletedAt: NOW } : {}),
    };
    const others = p.mediaOther !== null && p.mediaOther % n !== i ? [pid(p.mediaOther % n)] : [];
    s.media[`m${i}`] = {
      id: `m${i}`, kind: 'photo', storageKey: `k${i}`, mime: 'image/jpeg', bytes: 1, personIds: [id, ...others],
      caption: S('media', i), uploadedBy: USERS[p.uploader] as string, createdAt: NOW,
      ...(p.mediaAudience ? { audience: toAudience(p.mediaAudience, n) } : {}),
    };
    if (p.parent !== null && p.parent % n < i) {
      s.parentLinks[S('link', i)] = { id: S('link', i), childId: id, parentId: pid(p.parent % n), kind: 'birth' };
    }
    if (i > 0) s.unions[S('union', i)] = { id: S('union', i), partners: [pid(i - 1), id], kind: 'marriage', status: 'current' };
  });
  return s;
}

/** Independent visibility oracle. */
function oracle(s: TreeState, viewer: string) {
  const m = s.members[viewer];
  const member = m !== undefined && m.removedAt === undefined;
  const rank = member ? RANK[m.role] : -1;
  const selfSet = (p: string): Set<string> => {
    const out = new Set<string>();
    const rec = s.persons[p];
    if (rec?.claimedBy) out.add(rec.claimedBy);
    for (const g of rec?.managedBy ?? []) {
      const c = s.persons[g]?.claimedBy;
      if (c) out.add(c);
    }
    return out;
  };
  const inSelf = (p: string): boolean => member && selfSet(p).has(viewer);
  // An ended claim on an unclaimed person: neither they nor their wards fall back to admins.
  const ended = (p: string): boolean => !s.persons[p]?.claimedBy && Object.values(s.claims).some((c) => c.personId === p && c.status === 'revoked');
  const released = (p: string): boolean => ended(p) || (s.persons[p]?.managedBy ?? []).some(ended);
  const ok = (aud: Audience, ctxPersons: string[]): boolean => {
    if (!member) return false;
    if (aud === 'members') return true;
    if (aud === 'editors') return rank >= 2;
    if (aud === 'admins') return rank >= 3;
    if (typeof aud === 'object' && aud.only.some((x) => s.persons[x]?.claimedBy === viewer)) return true;
    const claimants = new Set(ctxPersons.flatMap((p) => [...selfSet(p)]));
    return claimants.size ? claimants.has(viewer) : rank >= 3 && !ctxPersons.some(released);
  };
  const category = (p: string): keyof PrivacyDefaults => {
    const rec = s.persons[p] as Person;
    if (rec.living === 'deceased') return 'deceased';
    const year = (s.events[`e${p.slice(1)}`]?.date?.parts as { year: number }).year;
    // Year-only birth dates: the latest possible birthday is 31 Dec, so on 19 Dec 2026 the
    // youngest possible age is 2026 - year - 1.
    if ((rec.managedBy?.length ?? 0) > 0 || 2026 - year - 1 < 18) return 'minor';
    return 'livingAdult';
  };
  const group = (p: string, g: FieldGroup): boolean => {
    if (!member) return false;
    if (inSelf(p)) return true;
    const aud = s.persons[p]?.privacy?.[g] ?? s.settings.privacy[category(p)][g];
    return ok(aud, [p]);
  };
  return { member, rank, inSelf, ok, group };
}

function expectations(s: TreeState, viewer: string): Array<{ secret: string; visible: boolean }> {
  const o = oracle(s, viewer);
  const out: Array<{ secret: string; visible: boolean }> = [];
  const n = Object.keys(s.persons).length;
  for (let i = 0; i < n; i++) {
    const p = pid(i);
    out.push({ secret: S('name', i), visible: o.group(p, 'names') });
    out.push({ secret: S('date', i), visible: o.group(p, 'dates') });
    const placeShown = o.group(p, 'dates') && o.group(p, 'places');
    out.push({ secret: S('placeid', i), visible: placeShown });
    out.push({ secret: S('place', i), visible: placeShown });
    out.push({ secret: S('contact', i), visible: o.group(p, 'contact') });
    out.push({ secret: S('special', i), visible: o.group(p, 'special') });
    out.push({ secret: S('attr', i), visible: o.group(p, 'attributes') });
    // A pack group adds a group the viewer must also see; it never replaces 'attributes'.
    const grouped = s.attributes[`ag${i}`];
    if (grouped) out.push({ secret: S('gattr', i), visible: o.group(p, 'attributes') && o.group(p, grouped.group ?? 'attributes') });
    const note = s.notes[`nt${i}`];
    if (note) {
      let v = note.authorUserId === viewer || o.inSelf(p) || (note.audience !== undefined ? o.ok(note.audience, [p]) : o.group(p, 'notes'));
      if (note.deletedAt !== undefined) v = v && o.rank >= 2;
      out.push({ secret: S('note', i), visible: o.member && v });
    }
    const media = s.media[`m${i}`];
    if (media) {
      const v =
        media.uploadedBy === viewer ||
        (media.audience !== undefined ? media.personIds.some((x) => o.inSelf(x)) || o.ok(media.audience, media.personIds) : media.personIds.every((x) => o.group(x, 'media')));
      out.push({ secret: S('media', i), visible: o.member && v });
    }
    const l = s.parentLinks[S('link', i)];
    if (l) out.push({ secret: S('link', i), visible: o.group(l.childId, 'relationships') && o.group(l.parentId, 'relationships') });
    const u = s.unions[S('union', i)];
    if (u) out.push({ secret: S('union', i), visible: o.group(u.partners[0], 'relationships') && o.group(u.partners[1], 'relationships') });
  }
  return out;
}

const ENTITY_OF: Record<string, string> = {
  persons: 'person', names: 'name', parentLinks: 'parentLink', unions: 'union', events: 'event', attributes: 'attribute',
  places: 'place', media: 'media', notes: 'note',
};

describe('privacy property: projection never leaks', () => {
  it('projectState hides exactly what the oracle hides', () => {
    fc.assert(
      fc.property(scenario, (sc) => {
        const s = deepFreeze(build(sc));
        for (const viewer of [...USERS, 'stranger']) {
          const text = JSON.stringify(projectState(s, viewer, TODAY));
          for (const { secret, visible } of expectations(s, viewer)) {
            if (visible) expect(text, `${viewer} should see ${secret}`).toContain(secret);
            else expect(text, `${viewer} must not see ${secret}`).not.toContain(secret);
          }
        }
      }),
      { numRuns: 200 },
    );
  }, 60_000);

  it('projectOp never forwards hidden values (puts and full patches of every record)', () => {
    fc.assert(
      fc.property(scenario, (sc) => {
        const s = deepFreeze(build(sc));
        const bodies: OpBody[] = [];
        for (const [coll, entity] of Object.entries(ENTITY_OF)) {
          for (const rec of Object.values((s as unknown as Record<string, Record<string, Record<string, unknown>>>)[coll] ?? {})) {
            const { id, ...rest } = rec;
            bodies.push({ type: 'entity.put', entity, value: rec } as unknown as OpBody);
            bodies.push({ type: 'entity.patch', entity, id, patch: rest } as unknown as OpBody);
            bodies.push({ type: 'entity.delete', entity, id } as unknown as OpBody);
          }
        }
        bodies.push({ type: 'batch', ops: bodies.slice(0, 12) });
        for (const viewer of [...USERS, 'stranger']) {
          const hidden = expectations(s, viewer).filter((e) => !e.visible).map((e) => e.secret);
          for (const b of bodies) {
            const text = JSON.stringify(projectOp(b, s, viewer, TODAY));
            for (const secret of hidden) expect(text, `${viewer} got ${secret} via ${b.type}`).not.toContain(secret);
          }
        }
      }),
      { numRuns: 30 },
    );
  }, 60_000);
});
