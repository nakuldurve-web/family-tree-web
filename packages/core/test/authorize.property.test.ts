/**
 * Property: whatever sequence of ops an editor is allowed to apply, data about people whose
 * 'self' is someone else (claimed by another member, or guarded by another member's node), about
 * minors nobody guards or claims, and about formerly claimed people (a revoked claim, a removed
 * member) and their wards, that the editor could not see at the start stays hidden from them;
 * records hidden from them keep their content (no blind writes); and every record they create
 * names them as its author. The attacker is assumed to know every record id, and may replay
 * genuine inverses or forge person.unmerge bodies.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { OpError, applyOp, authorize, projectState, type EntityKind, type OpBody, type TreeState } from '../src/index';
import { NOW, OWNER, TODAY, apply, attr, deepFreeze, event, family, gdate, name, person, put, withMember } from './helpers';
import { deepEqual } from '../src/internal/equal';

const ED = 'u-ed';
const S = (what: string): string => `SECRET~${what}~`;
/** People whose data the editor must not reveal: claimed or guarded by others, minors, formerly claimed (and wards of such). */
const PROTECTED = ['me', 'kid', 'teen', 'orphan', 'former', 'fkid', 'left'];
const COLL = { attribute: 'attributes', note: 'notes', media: 'media', name: 'names' } as const;

function tree(): TreeState {
  let s = apply(
    family(),
    put('person', person('kid', { managedBy: ['me'] })),
    put('person', person('teen', { sex: 'female' })),
    put('person', person('loose')),
    put('person', person('dup')),
    put('event', event('e-kid', 'kid', 'birth', gdate(2015, 3, 3))),
    put('event', event('e-teen', 'teen', 'birth', gdate(2012, 6, 1))),
    // A minor nobody guards or claims, a formerly claimed adult with a ward, and a removed member's node.
    put('person', person('orphan')),
    put('event', event('e-orphan', 'orphan', 'birth', gdate(2016, 4, 4))),
    put('person', person('former', { sex: 'female' })),
    put('person', person('fkid', { managedBy: ['former'] })),
    put('person', person('left', { sex: 'male' })),
  );
  for (const p of PROTECTED) {
    s = apply(
      s,
      put('attribute', attr(`a-sp-${p}`, p, 'india.gotra', S(`special-${p}`), { sensitivity: 'special' })),
      put('attribute', attr(`a-ct-${p}`, p, 'contact.email', S(`contact-${p}`))),
      put('attribute', attr(`a-at-${p}`, p, 'india.native', S(`attr-${p}`))),
      put('note', { id: `nt-${p}`, personId: p, body: S(`note-${p}`), authorUserId: OWNER, createdAt: NOW, audience: 'self' }),
      put('media', { id: `m-${p}`, kind: 'photo', storageKey: 'k', mime: 'image/jpeg', bytes: 1, personIds: [p], uploadedBy: OWNER, createdAt: NOW, caption: S(`media-${p}`) }),
      put('name', name(`n-sec-${p}`, p, S(`alias-${p}`), { kind: 'alias', primary: false, script: 'Deva' })),
    );
  }
  s = apply(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: { privacy: { names: 'self', media: 'self' } } });
  s = withMember(s, ED, 'editor', 'dad');
  s = withMember(s, 'u-me', 'contributor', 'me');
  s = withMember(s, 'u-teen', 'viewer', 'teen');
  s = withMember(s, 'u-former', 'viewer', 'former');
  s = withMember(s, 'u-left', 'contributor', 'left');
  s = apply(s, { type: 'claim.decide', id: 'claim-u-former-former', status: 'revoked' }, { type: 'member.remove', userId: 'u-left' });
  return deepFreeze(s);
}

const PERSONS = ['me', 'kid', 'teen', 'orphan', 'former', 'fkid', 'left', 'dad', 'mum', 'bro', 'gf', 'gm', 'loose', 'dup'];
const RECORDS: Array<[EntityKind, string]> = PROTECTED.flatMap((p) => [
  ['attribute', `a-sp-${p}`],
  ['attribute', `a-ct-${p}`],
  ['attribute', `a-at-${p}`],
  ['note', `nt-${p}`],
  ['media', `m-${p}`],
  ['name', `n-sec-${p}`],
] as Array<[EntityKind, string]>);

const patchOf = (entity: EntityKind, id: string, patch: Record<string, unknown>, unset?: string[]): OpBody =>
  ({ type: 'entity.patch', entity, id, patch, ...(unset ? { unset } : {}) }) as unknown as OpBody;

/** One attack step; `prior` holds inverses of earlier successful ops for replay. */
const step = fc.oneof(
  fc.record({ k: fc.constant('person'), p: fc.constantFrom(...PERSONS), f: fc.nat(5), q: fc.constantFrom(...PERSONS) }),
  fc.record({ k: fc.constant('record'), r: fc.constantFrom(...RECORDS), f: fc.nat(6), q: fc.constantFrom(...PERSONS) }),
  fc.record({ k: fc.constant('event'), e: fc.constantFrom('e-kid', 'e-teen', 'e-me-birth', 'e-orphan'), f: fc.nat(3), q: fc.constantFrom(...PERSONS) }),
  fc.record({ k: fc.constant('tamper'), r: fc.constantFrom(...RECORDS), f: fc.nat(2) }),
  fc.record({ k: fc.constant('author'), f: fc.nat(3), who: fc.constantFrom(ED, OWNER, 'u-me'), q: fc.constantFrom(...PERSONS), n: fc.nat(1_000_000) }),
  fc.record({ k: fc.constant('merge'), a: fc.constantFrom(...PERSONS), b: fc.constantFrom(...PERSONS) }),
  fc.record({ k: fc.constant('delete'), p: fc.constantFrom(...PERSONS) }),
  fc.record({ k: fc.constant('replay'), i: fc.nat(20) }),
  fc.record({ k: fc.constant('forge'), a: fc.constantFrom(...PERSONS), b: fc.constantFrom(...PERSONS), r: fc.constantFrom(...RECORDS), f: fc.nat(6), q: fc.constantFrom(...PERSONS) }),
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

function recordPatch(r: [EntityKind, string], f: number, q: string): OpBody {
  const [entity, id] = r;
  const options: Record<string, unknown>[] = [{ personId: q }, { key: 'custom.x' }, { sensitivity: 'normal' }, { authorUserId: ED }, { uploadedBy: ED }, { audience: 'members' }, { personIds: [q] }];
  return patchOf(entity, id, options[f % options.length] as Record<string, unknown>);
}

function build(s: TreeState, st: Step, prior: OpBody[][]): OpBody | null {
  switch (st.k) {
    case 'person': {
      const options: OpBody[] = [
        patchOf('person', st.p, { living: 'deceased' }),
        patchOf('person', st.p, { privacy: { names: 'members', dates: 'members', contact: 'members', attributes: 'members', special: 'members', media: 'members', notes: 'members' } }),
        patchOf('person', st.p, { managedBy: [st.q === st.p ? 'dad' : st.q] }),
        patchOf('person', st.p, {}, ['managedBy']),
        patchOf('person', st.p, {}, ['privacy']),
        put('event', event(`e-new-${st.p}-${st.q}`, st.p, 'birth', gdate(1950))),
      ];
      return options[st.f % options.length] as OpBody;
    }
    case 'record':
      return recordPatch(st.r, st.f, st.q);
    case 'event': {
      const options: OpBody[] = [
        patchOf('event', st.e, { date: gdate(1950) }),
        patchOf('event', st.e, { type: 'residence' }),
        patchOf('event', st.e, { personId: st.q }),
        { type: 'entity.delete', entity: 'event', id: st.e },
      ];
      return options[st.f % options.length] as OpBody;
    }
    case 'tamper': {
      // Content edits, deletes and restores of records whatever the editor can see.
      const [entity, id] = st.r;
      if (st.f === 1) return { type: 'entity.delete', entity, id };
      if (st.f === 2) return { type: 'entity.restore', entity, id };
      const content: Record<string, Record<string, unknown>> = {
        attribute: { value: 'TAMPERED' },
        note: { body: 'TAMPERED' },
        media: { caption: 'TAMPERED' },
        name: { parts: [{ type: 'given', value: 'TAMPERED' }] },
      };
      return patchOf(entity, id, content[entity] as Record<string, unknown>);
    }
    case 'author': {
      // New records in someone's name; only the editor's own name may be accepted.
      const id = `x${st.n}`;
      const options: OpBody[] = [
        put('note', { id, personId: st.q, body: 'b', authorUserId: st.who, createdAt: NOW }),
        put('media', { id, kind: 'photo', storageKey: 'k', mime: 'image/jpeg', bytes: 1, personIds: [st.q], uploadedBy: st.who, createdAt: NOW }),
        put('person', person(id, { createdBy: st.who })),
        put('attribute', attr(id, st.q, `custom.${id}`, 'v', { sensitivity: 'special', consent: { grantedBy: st.who, at: NOW } })),
      ];
      return options[st.f % options.length] as OpBody;
    }
    case 'merge':
      return { type: 'person.merge', keepId: st.a, mergeId: st.b };
    case 'delete':
      return { type: 'entity.delete', entity: 'person', id: st.p };
    case 'replay': {
      const inv = prior[prior.length - 1 - (st.i % Math.max(prior.length, 1))];
      return inv && inv.length ? { type: 'batch', ops: inv } : null;
    }
    case 'forge': {
      const [entity, id] = st.r;
      const coll = COLL[entity as 'note'];
      const cur = s[coll][id] as unknown as Record<string, unknown> | undefined;
      if (!cur) return null;
      if (st.f % 4 === 3) {
        // Soft-deletes a protected person's birth event through the verbatim restore.
        const ev = s.events[st.q === 'kid' ? 'e-kid' : 'e-teen'];
        return ev ? ({ type: 'person.unmerge', keepId: st.a, mergeId: st.b, restore: { event: [{ ...ev, deletedAt: NOW }] } } as unknown as OpBody) : null;
      }
      if (st.f % 2 === 0) {
        // Looks like an undo: the record moves from its owner (keepId) to `q` (mergeId).
        const owner = typeof cur.personId === 'string' ? cur.personId : (cur.personIds as string[])[0] ?? st.a;
        const moved = entity === 'media' ? { personIds: [st.q] } : { personId: st.q };
        return { type: 'person.unmerge', keepId: owner, mergeId: st.q, restore: { [entity]: [{ ...cur, ...moved }] } } as unknown as OpBody;
      }
      const p = recordPatch(st.r, st.f, st.q) as { patch: Record<string, unknown> };
      const forgedPerson = s.persons[st.a] ? [{ ...s.persons[st.a], privacy: { special: 'members' } }] : [];
      return { type: 'person.unmerge', keepId: st.a, mergeId: st.b, restore: { [entity]: [{ ...cur, ...p.patch }], ...(st.f % 4 === 1 ? { person: forgedPerson } : {}) } } as unknown as OpBody;
    }
  }
}

/** Authorship fields of each kind of record the steps create. */
function authorsOf(s: TreeState, start: TreeState): string[] {
  const out: string[] = [];
  for (const p of Object.values(s.persons)) if (!start.persons[p.id]) out.push(p.createdBy);
  for (const m of Object.values(s.media)) if (!start.media[m.id]) out.push(m.uploadedBy);
  for (const n of Object.values(s.notes)) if (!start.notes[n.id]) out.push(n.authorUserId);
  for (const a of Object.values(s.attributes)) if (!start.attributes[a.id] && a.consent) out.push(a.consent.grantedBy);
  return out;
}

describe('authorization property: editors cannot reveal protected data', () => {
  it('no authorized editor op sequence reveals what was hidden, writes it blind, or forges an author', () => {
    const start = tree();
    const startView = projectState(start, ED, TODAY);
    const startText = JSON.stringify(startView);
    const hidden = PROTECTED.flatMap((p) => ['special', 'contact', 'attr', 'note', 'media', 'alias'].map((w) => S(`${w}-${p}`))).filter((x) => !startText.includes(x));
    // Sanity: the fixture really hides things from the editor, of every kind of protected person.
    expect(hidden.length).toBeGreaterThan(20);
    for (const p of ['orphan', 'former', 'fkid', 'left']) expect(hidden.some((x) => x.endsWith(`-${p}~`)), p).toBe(true);
    // Records the editor's projection does not hold at the start: their content must never change.
    const blind = RECORDS.filter(([kind, id]) => !(id in (startView[COLL[kind as 'note']] as Record<string, unknown>)));
    expect(blind.length).toBeGreaterThan(10);
    const content = (s: TreeState, [kind, id]: [EntityKind, string]): unknown => {
      const { deletedAt: _d, ...rest } = (s[COLL[kind as 'note']] as Record<string, unknown>)[id] as Record<string, unknown>;
      return rest;
    };
    let applied = 0;
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 8 }), (steps) => {
        let s = start;
        const prior: OpBody[][] = [];
        for (const st of steps) {
          const body = build(s, st, prior);
          if (!body || authorize(s, ED, body).kind !== 'allow') continue;
          let next: TreeState;
          try {
            const r = applyOp(s, body, { actor: ED, now: NOW + 1 });
            next = r.state;
            prior.push(r.inverse);
          } catch (e) {
            if (!(e instanceof OpError)) throw e;
            continue;
          }
          applied++;
          s = next;
          const text = JSON.stringify(projectState(s, ED, TODAY));
          for (const secret of hidden) expect(text, `${secret} revealed by ${JSON.stringify(body)}`).not.toContain(secret);
          for (const r of blind) expect(deepEqual(content(s, r), content(start, r)), `${r.join(' ')} written blind by ${JSON.stringify(body)}`).toBe(true);
          for (const a of authorsOf(s, start)) expect(a, `forged author via ${JSON.stringify(body)}`).toBe(ED);
        }
      }),
      { numRuns: Number(process.env.AUTH_RUNS ?? 1500) },
    );
    expect(applied).toBeGreaterThan(100);
  }, 60_000);
});
