import { describe, expect, it } from 'vitest';
import { authorize, type OpBody, type TreeState } from '../src/index';
import { NOW, OWNER, apply, attr, event, family, name, person, put, withMember } from './helpers';

function tree(): TreeState {
  let s = apply(family(), put('person', person('kid', { managedBy: ['me'] })), put('person', person('loose')));
  s = withMember(s, 'u-admin', 'admin');
  s = withMember(s, 'u-ed', 'editor', 'dad');
  s = withMember(s, 'u-con', 'contributor', 'me');
  s = withMember(s, 'u-view', 'viewer', 'bro');
  s = withMember(s, 'u-gone', 'editor');
  s = apply(
    s,
    { type: 'member.remove', userId: 'u-gone' },
    { type: 'suggestion.create', suggestion: { id: 's-con', authorUserId: 'u-con', ops: [put('person', person('p-new', { createdBy: 'u-con' }))], status: 'pending', createdAt: NOW } },
    { type: 'suggestion.create', suggestion: { id: 's-gov', authorUserId: 'u-con', ops: [{ type: 'settings.patch', patch: { name: 'X' } }], status: 'pending', createdAt: NOW } },
    { type: 'claim.request', claim: { id: 'c-pending', personId: 'loose', userId: 'u-admin', status: 'pending', requestedAt: NOW } },
  );
  return s;
}

const kind = (s: TreeState, actor: string, body: OpBody): string => authorize(s, actor, body).kind;

/** The ops table for one actor: new records name their creator (authorship, security review item 1). */
const opsFor = (actor: string) => ({
  putPerson: put('person', person('n1', { createdBy: actor })),
  patchOther: { type: 'entity.patch', entity: 'person', id: 'loose', patch: { sex: 'male' } } as OpBody,
  reorder: { type: 'siblings.reorder', parentId: 'dad', childIds: ['me', 'bro'] } as OpBody,
  // Both unprotected: merging a person claimed or guarded by someone else is admin-only for editors (tested below).
  merge: { type: 'person.merge', keepId: 'loose', mergeId: 'gm' } as OpBody,
  unmerge: { type: 'person.unmerge', keepId: 'a', mergeId: 'b', restore: {} } as OpBody,
  settings: { type: 'settings.patch', patch: { name: 'New name' } } as OpBody,
  blankName: { type: 'settings.patch', patch: { name: '  ' } } as OpBody,
  memberPut: { type: 'member.put', member: { userId: 'u-new', role: 'viewer', joinedAt: NOW } } as OpBody,
  memberPutOwner: { type: 'member.put', member: { userId: 'u-new', role: 'owner', joinedAt: NOW } } as OpBody,
  promoteOwner: { type: 'member.patch', userId: 'u-ed', patch: { role: 'owner' } } as OpBody,
  patchOwner: { type: 'member.patch', userId: OWNER, patch: { displayName: 'x' } } as OpBody,
  removeOwner: { type: 'member.remove', userId: OWNER } as OpBody,
  removeEditor: { type: 'member.remove', userId: 'u-ed' } as OpBody,
  claimDecide: { type: 'claim.decide', id: 'c-pending', status: 'approved' } as OpBody,
  govRestore: { type: 'governance.restore', members: [{ userId: 'u-ed', role: 'editor', joinedAt: NOW }] } as OpBody,
  govRestoreOwner: { type: 'governance.restore', members: [{ userId: OWNER, role: 'owner', joinedAt: 1 }] } as OpBody,
  approveEntity: { type: 'suggestion.decide', id: 's-con', status: 'approved' } as OpBody,
  approveGov: { type: 'suggestion.decide', id: 's-gov', status: 'approved' } as OpBody,
  rejectSug: { type: 'suggestion.decide', id: 's-con', status: 'rejected' } as OpBody,
  withdrawSug: { type: 'suggestion.decide', id: 's-con', status: 'withdrawn' } as OpBody,
});
const ops = opsFor(OWNER);
const claimReq = (userId: string): OpBody => ({ type: 'claim.request', claim: { id: `c-${userId}`, personId: 'loose', userId, status: 'pending', requestedAt: NOW } });
const sugCreate = (author: string): OpBody => ({
  type: 'suggestion.create',
  suggestion: { id: `s-${author}-2`, authorUserId: author, ops: [opsFor(author).putPerson], status: 'pending', createdAt: NOW },
});

describe('authorize: non-members', () => {
  it('denies unknown and removed users', () => {
    const s = tree();
    for (const actor of ['u-x', 'u-gone']) {
      for (const body of [ops.putPerson, claimReq(actor), sugCreate(actor)]) expect(kind(s, actor, body)).toBe('deny');
    }
  });
});

describe('authorize: owner', () => {
  it('allows everything but governance.restore, which only a stored inverse (an undo) may use', () => {
    const s = tree();
    const clientDenied = new Set(['govRestore', 'govRestoreOwner']);
    for (const [k, body] of Object.entries(opsFor(OWNER))) expect(kind(s, OWNER, body), k).toBe(clientDenied.has(k) ? 'deny' : 'allow');
    for (const k of clientDenied) expect(authorize(s, OWNER, opsFor(OWNER)[k as 'govRestore'], undefined, { fromLog: true }).kind, k).toBe('allow');
  });
});

describe('authorize: admin', () => {
  it('allows everything except owner changes and blanking the name', () => {
    const s = tree();
    const denied = new Set(['memberPutOwner', 'promoteOwner', 'patchOwner', 'removeOwner', 'blankName', 'govRestoreOwner', 'govRestore']);
    for (const [k, body] of Object.entries(opsFor('u-admin'))) expect(kind(s, 'u-admin', body), k).toBe(denied.has(k) ? 'deny' : 'allow');
    // governance.restore only as a stored inverse (an undo), and still never touching the owner.
    expect(authorize(s, 'u-admin', opsFor('u-admin').govRestore, undefined, { fromLog: true }).kind).toBe('allow');
    expect(authorize(s, 'u-admin', opsFor('u-admin').govRestoreOwner, undefined, { fromLog: true }).kind).toBe('deny');
  });
});

describe('authorize: editor', () => {
  it('entity and structural ops, own claims/suggestions, deciding suggestions it could apply', () => {
    const s = tree();
    const allowed = new Set(['putPerson', 'patchOther', 'reorder', 'merge', 'unmerge', 'approveEntity', 'rejectSug', 'withdrawSug']);
    for (const [k, body] of Object.entries(opsFor('u-ed'))) expect(kind(s, 'u-ed', body), k).toBe(allowed.has(k) ? 'allow' : 'deny');
    expect(kind(s, 'u-ed', claimReq('u-ed'))).toBe('allow');
    expect(kind(s, 'u-ed', claimReq('u-other'))).toBe('deny');
    expect(kind(s, 'u-ed', sugCreate('u-ed'))).toBe('allow');
    expect(kind(s, 'u-ed', sugCreate('u-con'))).toBe('deny');
    // kid is guarded by me (claimed by u-con); bro is claimed by u-view; dad is the editor's own node.
    expect(kind(s, 'u-ed', { type: 'person.merge', keepId: 'loose', mergeId: 'kid' })).toBe('deny');
    expect(kind(s, 'u-ed', { type: 'person.merge', keepId: 'bro', mergeId: 'loose' })).toBe('deny');
    expect(kind(s, 'u-ed', { type: 'person.merge', keepId: 'dad', mergeId: 'loose' })).toBe('allow');
    expect(kind(s, 'u-admin', { type: 'person.merge', keepId: 'loose', mergeId: 'kid' })).toBe('allow');
  });

  it("cannot change a claimed person's privacy controls unless it is them", () => {
    const s = tree();
    const priv = (id: string): OpBody => ({ type: 'entity.patch', entity: 'person', id, patch: { privacy: { names: 'members' } } });
    expect(kind(s, 'u-ed', priv('me'))).toBe('deny');
    expect(kind(s, 'u-ed', priv('kid'))).toBe('deny'); // guarded by me (claimed by u-con)
    expect(kind(s, 'u-ed', priv('dad'))).toBe('allow');
    expect(kind(s, 'u-ed', priv('loose'))).toBe('allow');
    expect(kind(s, 'u-ed', { type: 'entity.patch', entity: 'person', id: 'me', patch: {}, unset: ['managedBy'] })).toBe('deny');
    const photo = { id: 'ph', kind: 'photo' as const, storageKey: 'k', mime: 'image/jpeg', bytes: 1, personIds: ['me'], uploadedBy: 'u-ed', createdAt: NOW };
    expect(kind(s, 'u-ed', put('media', { ...photo, audience: 'members' }))).toBe('deny');
    expect(kind(s, 'u-ed', put('media', photo))).toBe('allow');
    expect(kind(s, OWNER, priv('me'))).toBe('allow');
    expect(kind(s, 'u-con', priv('me'))).toBe('allow');
  });
});

describe('authorize: contributor', () => {
  it('self edits are allowed; everything else becomes a suggestion', () => {
    const s = tree();
    const me = 'u-con';
    const selfEdits: OpBody[] = [
      { type: 'entity.patch', entity: 'person', id: 'me', patch: { privacy: { dates: 'admins' } } },
      put('name', name('n-x', 'me', 'Ash', { primary: false })),
      { type: 'entity.patch', entity: 'name', id: 'n-me', patch: { primary: true } },
      { type: 'entity.delete', entity: 'name', id: 'n-me' },
      put('event', event('e-x', 'me', 'graduation')),
      put('attribute', attr('a-x', 'me', 'contact.phone', '1')),
      put('note', { id: 'nt', personId: 'me', body: 'b', authorUserId: me, createdAt: NOW }),
      put('media', { id: 'm', kind: 'photo', storageKey: 'k', mime: 'image/jpeg', bytes: 1, personIds: ['me'], uploadedBy: me, createdAt: NOW }),
      put('termOverride', { id: 'to', scope: { userId: me }, path: 'F', variant: 'india/mr', term: 'Baba' }),
      put('name', name('n-kid', 'kid', 'Kiddo')), // guardian of kid
      { type: 'entity.patch', entity: 'person', id: 'kid', patch: { privacy: { names: 'admins' } } },
      claimReq(me),
      sugCreate(me),
      ops.withdrawSug,
    ];
    for (const b of selfEdits) expect(kind(s, me, b), JSON.stringify(b)).toBe('allow');
    const suggested: OpBody[] = [
      opsFor(me).putPerson,
      ops.patchOther,
      ops.reorder,
      ops.merge,
      ops.settings,
      ops.memberPut,
      ops.claimDecide,
      { type: 'entity.patch', entity: 'person', id: 'me', patch: { managedBy: ['dad'] } },
      { type: 'entity.delete', entity: 'person', id: 'me' },
      put('name', name('n-y', 'dad', 'X', { primary: false })),
      { type: 'entity.patch', entity: 'name', id: 'n-me', patch: { personId: 'dad' } },
      put('media', { id: 'm2', kind: 'photo', storageKey: 'k', mime: 'image/jpeg', bytes: 1, personIds: ['me', 'bro'], uploadedBy: me, createdAt: NOW }),
      put('event', { id: 'e-u', unionId: 'u-p', type: 'marriage' }),
      put('termOverride', { id: 'to2', scope: 'family', path: 'F', variant: 'india/mr', term: 'Baba' }),
      claimReq('u-other'),
    ];
    for (const b of suggested) expect(kind(s, me, b), JSON.stringify(b)).toBe('suggest');
    // A note in someone else's name is forged authorship: denied outright, not suggested.
    const forged = put('note', { id: 'nt2', personId: 'me', body: 'b', authorUserId: 'someone-else', createdAt: NOW });
    for (const b of [ops.unmerge, ops.govRestore, ops.approveEntity, ops.rejectSug, sugCreate('u-ed'), forged]) expect(kind(s, me, b), JSON.stringify(b)).toBe('deny');
  });

  it('batches: deny wins, then suggest, then allow', () => {
    const s = tree();
    const self = put('name', name('n-x', 'me', 'Ash', { primary: false }));
    expect(kind(s, 'u-con', { type: 'batch', ops: [self, self] })).toBe('allow');
    const putPerson = opsFor('u-con').putPerson;
    expect(kind(s, 'u-con', { type: 'batch', ops: [self, putPerson] })).toBe('suggest');
    expect(kind(s, 'u-con', { type: 'batch', ops: [self, putPerson, ops.govRestore] })).toBe('deny');
    expect(kind(s, 'u-con', { type: 'batch', ops: [] })).toBe('allow');
  });
});

describe('authorize: viewer', () => {
  it('self edits and own claims only', () => {
    const s = tree();
    expect(kind(s, 'u-view', { type: 'entity.patch', entity: 'person', id: 'bro', patch: { privacy: { media: 'self' } } })).toBe('allow');
    expect(kind(s, 'u-view', put('attribute', attr('a', 'bro', 'custom.x', 'y')))).toBe('allow');
    expect(kind(s, 'u-view', claimReq('u-view'))).toBe('allow');
    for (const b of [opsFor('u-view').putPerson, ops.patchOther, ops.settings, sugCreate('u-view'), ops.reorder, put('attribute', attr('a', 'me', 'k', 1))]) {
      expect(kind(s, 'u-view', b), JSON.stringify(b)).toBe('deny');
    }
  });
});
