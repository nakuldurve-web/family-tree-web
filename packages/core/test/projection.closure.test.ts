/**
 * Examples of projection closure (see projection.closure.property.test.ts): the counterexamples
 * the sync package found, and the other gaps the property exposed.
 */
import { describe, expect, it } from 'vitest';
import {
  applyOp,
  authorize,
  opAffectsVisibility,
  projectOp,
  projectState,
  validateState,
  type OpBody,
  type TreeState,
  type UserId,
} from '../src/index';
import { NOW, OWNER, TODAY, apply, attr, ctx, deepFreeze, event, family, gdate, link, name, person, put, union, withMember } from './helpers';

/**
 * family() plus: me claimed by u-me (contributor), u-ed (editor), u-v (viewer); a place used by
 * me's residence; records of every kind on bro.
 */
function tree(): TreeState {
  let s = apply(
    family(),
    put('place', { id: 'pune', name: 'Pune' }),
    put('place', { id: 'nashik', name: 'Nashik' }),
    put('place', { id: 'goa', name: 'Goa' }),
    put('event', event('e-me-res', 'me', 'residence', gdate(2010), { placeId: 'pune' })),
    put('event', { id: 'e-wed', unionId: 'u-p', type: 'marriage', date: gdate(1985), placeId: 'nashik' }),
    put('name', name('n-bro', 'bro', 'Vikram')),
    put('name', name('n-bro-deva', 'bro', 'विक्रम', { script: 'Deva', variantOf: 'n-bro' })),
    put('attribute', attr('a-bro', 'bro', 'occupation', 'Teacher')),
    put('tie', { id: 't-1', fromId: 'gf', toId: 'bro', kind: 'godparent' }),
    put('note', { id: 'nt-1', personId: 'bro', body: 'A note', authorUserId: OWNER, createdAt: NOW }),
    put('media', { id: 'm-1', kind: 'photo', storageKey: 'k1', mime: 'image/jpeg', bytes: 1, personIds: ['bro'], uploadedBy: OWNER, createdAt: NOW }),
    put('termOverride', { id: 'to-1', scope: 'family', path: 'F', variant: 'india/mr', term: 'Baba' }),
  );
  s = withMember(s, 'u-ed', 'editor');
  s = withMember(s, 'u-me', 'contributor', 'me');
  s = withMember(s, 'u-v', 'viewer');
  return deepFreeze(s);
}

const VIEWERS: UserId[] = [OWNER, 'u-ed', 'u-me', 'u-v'];

/** Asserts closure for every viewer and returns the projected ops by viewer. */
function closes(before: TreeState, body: OpBody, viewers: UserId[] = VIEWERS): Record<string, OpBody | null> {
  expect(opAffectsVisibility(body), JSON.stringify(body)).toBe(false);
  const after = applyOp(before, body, ctx()).state;
  const out: Record<string, OpBody | null> = {};
  for (const viewer of viewers) {
    const projected = projectOp(body, after, viewer, TODAY, before);
    out[viewer] = projected;
    const mine = projectState(before, viewer, TODAY);
    const got = projected ? applyOp(mine, projected, ctx()).state : mine;
    expect(got, `${viewer} ${JSON.stringify(projected)}`).toEqual(projectState(after, viewer, TODAY));
  }
  return out;
}

describe('(a) deletes reach non-editors as tombstone + forget', () => {
  const kinds: Array<[string, string]> = [
    ['name', 'n-bro'],
    ['parentLink', 'l-bro-dad'],
    ['union', 'u-p'],
    ['tie', 't-1'],
    ['attribute', 'a-bro'],
    ['note', 'nt-1'],
    ['media', 'm-1'],
    ['termOverride', 'to-1'],
  ];
  for (const [entity, id] of kinds) {
    it(`entity.delete of a ${entity}`, () => {
      const out = closes(tree(), { type: 'entity.delete', entity, id } as OpBody);
      expect(JSON.stringify(out['u-v'])).toContain('entity.forget');
      expect(JSON.stringify(out['u-ed'])).not.toContain('entity.forget'); // editors keep tombstones
    });
  }

  it('a union delete also forgets its couple events and the places only they used', () => {
    const out = closes(tree(), { type: 'entity.delete', entity: 'union', id: 'u-p' });
    expect(out['u-v']).toEqual({
      type: 'batch',
      ops: [
        { type: 'entity.delete', entity: 'union', id: 'u-p' },
        { type: 'entity.forget', entity: 'event', id: 'e-wed' },
        { type: 'entity.forget', entity: 'union', id: 'u-p' },
        { type: 'entity.forget', entity: 'place', id: 'nashik' },
      ],
    });
  });

  it('deleting a name detaches its variants on the copy too', () => {
    closes(tree(), { type: 'entity.delete', entity: 'name', id: 'n-bro' });
  });

  it('the delete keeps its own timestamp (an undo of a restore)', () => {
    const s = apply(tree(), { type: 'entity.delete', entity: 'tie', id: 't-1' }, { type: 'entity.restore', entity: 'tie', id: 't-1' });
    const out = closes(s, { type: 'entity.delete', entity: 'tie', id: 't-1', at: NOW - 5 });
    expect(out['u-ed']).toEqual({ type: 'entity.delete', entity: 'tie', id: 't-1', at: NOW - 5 });
  });

  it('a record created and deleted in one batch never reaches a non-editor', () => {
    const out = closes(tree(), { type: 'batch', ops: [put('tie', { id: 't-2', fromId: 'gm', toId: 'bro', kind: 'sworn' }), { type: 'entity.delete', entity: 'tie', id: 't-2' }] });
    expect(out['u-v']).toBeNull();
  });
});

describe('(b) places follow the events that use them', () => {
  it('a new event at a place the viewer never received sends the place first', () => {
    const ev = put('event', event('e-new', 'bro', 'residence', gdate(2015), { placeId: 'goa' }));
    const out = closes(tree(), ev);
    expect(out['u-v']).toEqual({ type: 'batch', ops: [put('place', { id: 'goa', name: 'Goa' }), ev] });
    expect(out['u-ed']).toEqual(ev); // editors already hold unused places
  });

  it('moving an event sends the new place and forgets the old one', () => {
    const s = apply(tree(), { type: 'entity.delete', entity: 'union', id: 'u-p' }); // nashik now unused
    const out = closes(s, { type: 'entity.patch', entity: 'event', id: 'e-me-res', patch: { placeId: 'nashik' } });
    expect(out['u-v']).toEqual({
      type: 'batch',
      ops: [
        put('place', { id: 'nashik', name: 'Nashik' }),
        { type: 'entity.patch', entity: 'event', id: 'e-me-res', patch: { placeId: 'nashik' } },
        { type: 'entity.forget', entity: 'place', id: 'pune' },
      ],
    });
    closes(s, { type: 'entity.patch', entity: 'event', id: 'e-me-res', patch: {}, unset: ['placeId'] });
  });

  it('editors lose an unused place once only events hidden from them use it', () => {
    let s = apply(tree(), put('place', { id: 'free', name: 'Free' }));
    s = apply(s, { type: 'entity.patch', entity: 'person', id: 'bro', patch: { privacy: { places: 'admins' } } });
    const out = closes(deepFreeze(s), put('event', event('e-x', 'bro', 'residence', undefined, { placeId: 'free' })));
    expect(out['u-ed']).toEqual({
      type: 'batch',
      ops: [put('event', event('e-x', 'bro', 'residence')), { type: 'entity.forget', entity: 'place', id: 'free' }],
    });
  });

  it('a place edit inside a pending suggestion is re-sent to reviewers when the place leaves their view', () => {
    let s = apply(tree(), put('place', { id: 'free', name: 'Free' }));
    s = apply(s, { type: 'entity.patch', entity: 'person', id: 'bro', patch: { privacy: { places: 'admins' } } });
    s = apply(s, {
      type: 'suggestion.create',
      suggestion: { id: 's-1', authorUserId: 'u-me', ops: [{ type: 'entity.patch', entity: 'place', id: 'free', patch: { name: 'Renamed' } }], status: 'pending', createdAt: NOW },
    });
    expect(projectState(s, 'u-ed', TODAY).suggestions['s-1']?.ops).toHaveLength(1);
    const out = closes(deepFreeze(s), put('event', event('e-x', 'bro', 'residence', undefined, { placeId: 'free' })));
    expect(JSON.stringify(out['u-ed'])).toContain('"hiddenOps":1');
  });
});

describe('(c) suggestions whose ops are all redacted', () => {
  const sugg = (ops: OpBody[]): OpBody => ({ type: 'suggestion.create', suggestion: { id: 's-1', authorUserId: 'u-me', ops, status: 'pending', createdAt: NOW } });
  const secret = put('attribute', attr('a-k', 'me', 'india.kuldevi', 'Secret', { sensitivity: 'special' }));

  it('are projected with hiddenOps and stay valid records', () => {
    const s = apply(tree(), sugg([secret]));
    const p = projectState(s, 'u-ed', TODAY);
    expect(p.suggestions['s-1']).toMatchObject({ ops: [], hiddenOps: 1 });
    expect(validateState(p).filter((i) => i.ids.includes('s-1'))).toEqual([]);
    expect(JSON.stringify(p)).not.toContain('Secret');
  });

  it('can be created, decided and approved on a reviewer’s copy', () => {
    const out = closes(tree(), sugg([secret, put('name', name('n-x', 'bro', 'Extra', { primary: false }))]));
    expect(out['u-ed']).toMatchObject({ type: 'suggestion.create', suggestion: { hiddenOps: 1 } });
    const s = apply(tree(), sugg([secret]));
    closes(s, { type: 'suggestion.decide', id: 's-1', status: 'rejected', comment: 'no' });
    // Approving the projected copy applies only the ops the reviewer can see.
    const copy = projectState(s, 'u-ed', TODAY);
    const approved = applyOp(copy, { type: 'suggestion.decide', id: 's-1', status: 'approved' }, ctx('u-ed')).state;
    expect(approved.suggestions['s-1']?.status).toBe('approved');
  });

  it('a hiddenOps record is never accepted from a client', () => {
    const body: OpBody = { type: 'suggestion.create', suggestion: { id: 's-2', authorUserId: OWNER, ops: [], hiddenOps: 2, status: 'pending', createdAt: NOW } };
    expect(authorize(tree(), OWNER, body).kind).toBe('deny');
  });
});

describe('other gaps the closure property found', () => {
  it('edits of a person claimed by someone else apply on copies where claimedBy is hidden', () => {
    closes(tree(), { type: 'entity.patch', entity: 'person', id: 'me', patch: { sex: 'other' } });
  });

  it('founders the viewer cannot hold are left out of the projected settings', () => {
    let s = apply(tree(), put('person', person('old')), { type: 'settings.patch', patch: { founderIds: ['old', 'gf'] } });
    s = apply(s, { type: 'entity.delete', entity: 'person', id: 'old' });
    expect(projectState(s, 'u-v', TODAY).settings.founderIds).toEqual(['gf']);
    expect(projectState(s, 'u-ed', TODAY).settings.founderIds).toEqual(['old', 'gf']);
    closes(deepFreeze(s), { type: 'settings.patch', patch: { name: 'Renamed tree' } });
    closes(deepFreeze(s), { type: 'settings.patch', patch: { founderIds: ['old', 'dad'] } });
  });

  it('a reorder that lists no child still renumbers the ranked ones', () => {
    const s = apply(tree(), put('person', person('kid')), put('parentLink', link('l-kid', 'kid', 'dad', 'adoptive', { siblingRank: 4 })));
    closes(deepFreeze(s), { type: 'siblings.reorder', parentId: 'dad', childIds: [] });
  });

  it('a union put and other plain edits', () => {
    closes(tree(), put('union', union('u-2', 'bro', 'gm')));
    closes(tree(), { type: 'entity.patch', entity: 'name', id: 'n-bro', patch: { parts: [{ type: 'given', value: 'Vik' }] } });
  });
});

describe('(d) suggestions that name a record created later', () => {
  /** A pending suggestion by u-me whose ops refer to records that do not exist yet. */
  const pending = (ops: OpBody[]): TreeState =>
    deepFreeze(apply(tree(), { type: 'suggestion.create', suggestion: { id: 's-later', authorUserId: 'u-me', ops, status: 'pending', createdAt: NOW } }));

  it('a proposed edit of a record nobody has created yet is shown to reviewers once someone creates it', () => {
    const s = pending([{ type: 'entity.patch', entity: 'name', id: 'n-new', patch: { parts: [{ type: 'given', value: 'Mira' }] } }]);
    expect(projectState(s, 'u-ed', TODAY).suggestions['s-later']).toMatchObject({ ops: [], hiddenOps: 1 });
    const out = closes(s, put('name', name('n-new', 'bro', 'Meera', { primary: false })));
    expect(JSON.stringify(out['u-ed'])).toContain('"governance.restore"');
  });

  it('a proposed couple event for a union created later, and a proposed name for a person created later', () => {
    const s = pending([
      put('event', { id: 'e-later', unionId: 'u-new', type: 'marriage', date: gdate(2001) }),
      put('name', name('n-kid', 'kid', 'Asha')),
    ]);
    closes(s, put('union', union('u-new', 'bro', 'gm')));
    closes(s, put('person', person('kid')));
    closes(s, { type: 'batch', ops: [put('person', person('kid')), put('union', union('u-new', 'bro', 'kid'))] });
  });

  it('is announced only to reviewers whose view of the suggestion changed', () => {
    const s = pending([{ type: 'entity.patch', entity: 'name', id: 'n-new', patch: { parts: [{ type: 'given', value: 'Mira' }] } }]);
    const out = closes(s, put('tie', { id: 't-9', fromId: 'gf', toId: 'me', kind: 'godparent' }));
    expect(JSON.stringify(out)).not.toContain('"governance.restore"');
  });
});
