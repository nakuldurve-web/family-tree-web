/**
 * Property: whatever sequence of ops an editor is allowed to apply, data about people whose
 * 'self' is someone else (claimed by another member, or guarded by another member's node) that
 * the editor could not see at the start stays hidden from them. The attacker is assumed to know
 * every record id, and may replay genuine inverses or forge person.unmerge bodies.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { OpError, applyOp, authorize, projectState, type EntityKind, type OpBody, type TreeState } from '../src/index';
import { NOW, OWNER, TODAY, apply, attr, deepFreeze, event, family, gdate, name, person, put, withMember } from './helpers';

const ED = 'u-ed';
const S = (what: string): string => `SECRET~${what}~`;

function tree(): TreeState {
  let s = apply(
    family(),
    put('person', person('kid', { managedBy: ['me'] })),
    put('person', person('teen', { sex: 'female' })),
    put('person', person('loose')),
    put('person', person('dup')),
    put('event', event('e-kid', 'kid', 'birth', gdate(2015, 3, 3))),
    put('event', event('e-teen', 'teen', 'birth', gdate(2012, 6, 1))),
  );
  for (const p of ['me', 'kid', 'teen']) {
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
  return deepFreeze(s);
}

const PERSONS = ['me', 'kid', 'teen', 'dad', 'mum', 'bro', 'gf', 'gm', 'loose', 'dup'];
const PROTECTED = ['me', 'kid', 'teen'];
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
  fc.record({ k: fc.constant('event'), e: fc.constantFrom('e-kid', 'e-teen', 'e-me-birth'), f: fc.nat(3), q: fc.constantFrom(...PERSONS) }),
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
      const coll = { attribute: 'attributes', note: 'notes', media: 'media', name: 'names' }[entity as 'note'] as 'notes';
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

describe('authorization property: editors cannot reveal protected data', () => {
  it('no authorized editor op sequence reveals what was hidden', () => {
    const start = tree();
    const startText = JSON.stringify(projectState(start, ED, TODAY));
    const hidden = PROTECTED.flatMap((p) => ['special', 'contact', 'attr', 'note', 'media', 'alias'].map((w) => S(`${w}-${p}`))).filter((x) => !startText.includes(x));
    // Sanity: the fixture really hides things from the editor.
    expect(hidden.length).toBeGreaterThan(10);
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
        }
      }),
      { numRuns: Number(process.env.AUTH_RUNS ?? 1500) },
    );
    expect(applied).toBeGreaterThan(100);
  }, 60_000);
});
