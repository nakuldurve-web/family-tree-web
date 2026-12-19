import { describe, expect, it } from 'vitest';
import {
  applyOp,
  audienceFor,
  canSee,
  opAffectsVisibility,
  projectOp,
  projectState,
  visibleGroups,
  type OpBody,
  type TreeState,
} from '../src/index';
import { NOW, OWNER, TODAY, apply, attr, ctx, deepFreeze, event, family, gdate, link, name, person, put, union, withMember } from './helpers';

/**
 * me (claimed by u-me), kid (minor managed by me), bro (unclaimed), gf (deceased).
 * Members: u-admin, u-ed (editor), u-me (contributor), u-v (viewer), u-gone (removed).
 */
function tree(): TreeState {
  let s = apply(
    family(),
    put('person', person('kid', { managedBy: ['me'] })),
    put('name', name('n-kid', 'kid', 'KidName')),
    put('event', event('e-kid', 'kid', 'birth', gdate(2015, 3, 3))),
    put('place', { id: 'pune', name: 'Pune' }),
    put('place', { id: 'unused', name: 'Unused' }),
    put('event', event('e-me-res', 'me', 'residence', undefined, { placeId: 'pune', description: 'MyResidence' })),
    put('attribute', attr('a-me-email', 'me', 'contact.email', 'me@example.com')),
    put('attribute', attr('a-me-gotra', 'me', 'india.gotra', 'MyGotra', { sensitivity: 'special' })),
    put('attribute', attr('a-me-native', 'me', 'india.native', 'MyNative')),
    put('attribute', attr('a-bro-gotra', 'bro', 'india.gotra', 'BroGotra', { sensitivity: 'special' })),
    put('attribute', attr('a-gf-email', 'gf', 'contact.email', 'gf@example.com')),
    put('parentLink', link('l-kid-me', 'kid', 'me')),
    put('note', { id: 'note-admin', personId: 'me', body: 'AdminOnlyNote', authorUserId: 'u-admin', createdAt: NOW, audience: 'admins' }),
    put('note', { id: 'note-bro', personId: 'bro', body: 'BroNote', authorUserId: OWNER, createdAt: NOW }),
    put('note', { id: 'note-tree', body: 'TreeNote', authorUserId: OWNER, createdAt: NOW }),
    put('media', { id: 'm-me', kind: 'photo', storageKey: 'k-me', mime: 'image/jpeg', bytes: 1, personIds: ['me'], uploadedBy: OWNER, createdAt: NOW, caption: 'MePhoto' }),
    put('media', { id: 'm-kid', kind: 'photo', storageKey: 'k-kid', mime: 'image/jpeg', bytes: 1, personIds: ['kid', 'bro'], uploadedBy: OWNER, createdAt: NOW, caption: 'KidPhoto' }),
    put('termOverride', { id: 'to-fam', scope: 'family', path: 'F', variant: 'india/mr', term: 'FamTerm' }),
    put('termOverride', { id: 'to-me', scope: { userId: 'u-me' }, path: 'M', variant: 'india/mr', term: 'MyTerm' }),
  );
  s = withMember(s, 'u-admin', 'admin');
  s = withMember(s, 'u-ed', 'editor');
  s = withMember(s, 'u-me', 'contributor', 'me');
  s = withMember(s, 'u-v', 'viewer');
  s = withMember(s, 'u-gone', 'editor');
  s = apply(
    s,
    { type: 'member.remove', userId: 'u-gone' },
    put('person', person('ghost')),
    put('name', name('n-ghost', 'ghost', 'GhostName')),
    { type: 'entity.delete', entity: 'person', id: 'ghost' },
    { type: 'claim.request', claim: { id: 'c-v', personId: 'bro', userId: 'u-v', status: 'pending', requestedAt: NOW } },
    {
      type: 'suggestion.create',
      suggestion: { id: 's-me', authorUserId: 'u-me', ops: [put('attribute', attr('a-sugg', 'me', 'india.kuldevi', 'SuggestedKuldevi', { sensitivity: 'special' }))], status: 'pending', createdAt: NOW },
    },
  );
  return deepFreeze(s);
}

const json = (s: TreeState, viewer: string): string => JSON.stringify(projectState(s, viewer, TODAY));

describe('projectState: membership', () => {
  it('non-members and removed members get an empty tree with only the name', () => {
    const s = tree();
    for (const v of ['u-nobody', 'u-gone']) {
      const p = projectState(s, v, TODAY);
      expect(p.settings.name).toBe('Test tree');
      expect(Object.keys(p.persons)).toHaveLength(0);
      expect(Object.keys(p.members)).toHaveLength(0);
      expect(JSON.stringify(p)).not.toMatch(/Asha|Ravi|example|Gotra/);
    }
  });

  it('members keep every non-deleted person as a node', () => {
    const p = projectState(tree(), 'u-v', TODAY);
    expect(Object.keys(p.persons).sort()).toEqual(['bro', 'dad', 'gf', 'gm', 'kid', 'me', 'mum']);
    expect(p.members['u-gone']).toBeUndefined();
    expect(p.members['u-me']).toEqual({ userId: 'u-me', role: 'contributor', displayName: 'u-me', personId: 'me', joinedAt: NOW });
  });
});

describe('projectState: field groups', () => {
  it('living adult defaults: contact admins, special self', () => {
    const s = tree();
    const v = json(s, 'u-v');
    expect(v).toContain('Asha');
    expect(v).toContain('MyNative');
    expect(v).not.toContain('me@example.com');
    expect(v).not.toContain('MyGotra');
    expect(v).not.toContain('BroGotra'); // unclaimed: self falls back to admins
    const a = json(s, 'u-admin');
    expect(a).toContain('me@example.com');
    expect(a).not.toContain('MyGotra'); // admins never see 'self' fields of claimed people
    expect(a).toContain('BroGotra');
    const me = json(s, 'u-me');
    expect(me).toContain('MyGotra');
    expect(me).toContain('me@example.com'); // own fields always visible
    expect(me).toContain('AdminOnlyNote');
  });

  it('minors: names visible, the rest admins, guardians see everything', () => {
    const s = tree();
    const v = json(s, 'u-v');
    expect(v).toContain('KidName');
    expect(v).not.toContain('2015');
    expect(json(s, 'u-ed')).not.toContain('2015');
    expect(json(s, 'u-admin')).toContain('2015');
    expect(json(s, 'u-me')).toContain('2015');
    expect(v).not.toContain('KidPhoto'); // every linked person must allow media
    expect(json(s, 'u-ed')).not.toContain('KidPhoto');
    expect(json(s, 'u-me')).toContain('KidPhoto'); // u-me guards kid, and bro's media is open to members
    expect(json(s, 'u-admin')).toContain('KidPhoto');
  });

  it('deceased defaults hide contact from non-admins', () => {
    const s = tree();
    expect(json(s, 'u-ed')).not.toContain('gf@example.com');
    expect(json(s, 'u-admin')).toContain('gf@example.com');
  });

  it('person overrides apply, including { only }', () => {
    const s = apply(tree(), { type: 'entity.patch', entity: 'person', id: 'bro', patch: { privacy: { special: { only: ['me'] }, names: 'admins' } } });
    expect(json(s, 'u-me')).toContain('BroGotra');
    expect(json(s, 'u-v')).not.toContain('BroGotra');
    expect(json(s, 'u-admin')).toContain('BroGotra'); // bro unclaimed: self coverage = admins
    expect(projectState(s, 'u-v', TODAY).names['n-bro']).toBeUndefined();
  });

  it('places: event placeId removed when places hidden; only referenced places are listed', () => {
    const s = apply(tree(), { type: 'entity.patch', entity: 'person', id: 'me', patch: { privacy: { places: 'admins' } } });
    const pv = projectState(s, 'u-v', TODAY);
    expect(pv.events['e-me-res']).toBeDefined();
    expect(pv.events['e-me-res']?.placeId).toBeUndefined();
    expect(pv.places.pune).toBeUndefined();
    expect(pv.places.unused).toBeUndefined();
    const pe = projectState(s, 'u-ed', TODAY);
    expect(pe.places.unused).toBeDefined();
    expect(pe.places.pune).toBeUndefined();
    expect(projectState(tree(), 'u-v', TODAY).places.pune).toBeDefined();
  });

  it('relationships: links, unions, ties and union refs need both endpoints visible', () => {
    const s = apply(
      tree(),
      put('tie', { id: 't1', fromId: 'gf', toId: 'me', kind: 'godparent' }),
      { type: 'entity.patch', entity: 'person', id: 'mum', patch: { privacy: { relationships: 'admins' } } },
    );
    const p = projectState(s, 'u-v', TODAY);
    expect(p.unions['u-p']).toBeUndefined();
    expect(p.parentLinks['l-me-mum']).toBeUndefined();
    expect(p.parentLinks['l-me-dad']).toBeDefined();
    expect(p.parentLinks['l-me-dad']?.unionId).toBeUndefined();
    expect(p.ties.t1).toBeDefined();
    expect(JSON.stringify(p)).not.toContain('u-p"');
  });

  it('notes: author, audience, person audience; media: audience and uploader', () => {
    const s = apply(
      tree(),
      put('note', { id: 'note-v', personId: 'bro', body: 'ViewerNote', authorUserId: 'u-v', createdAt: NOW, audience: 'admins' }),
      put('media', { id: 'm-up', kind: 'photo', storageKey: 'k', mime: 'image/png', bytes: 1, personIds: ['kid'], uploadedBy: 'u-v', createdAt: NOW, caption: 'UploadedByViewer' }),
      put('media', { id: 'm-aud', kind: 'photo', storageKey: 'k', mime: 'image/png', bytes: 1, personIds: ['kid'], uploadedBy: OWNER, createdAt: NOW, audience: 'members', caption: 'OpenKid' }),
    );
    const v = json(s, 'u-v');
    expect(v).toContain('ViewerNote');
    expect(v).toContain('UploadedByViewer');
    expect(v).toContain('OpenKid');
    expect(v).toContain('TreeNote');
    expect(v).toContain('BroNote');
    expect(v).not.toContain('AdminOnlyNote');
    expect(json(s, 'u-ed')).not.toContain('ViewerNote');
  });

  it('person privacy/managedBy/claimedBy only for admins and self', () => {
    const s = tree();
    expect(projectState(s, 'u-v', TODAY).persons.kid?.managedBy).toBeUndefined();
    expect(projectState(s, 'u-v', TODAY).persons.me?.claimedBy).toBeUndefined();
    expect(projectState(s, 'u-me', TODAY).persons.kid?.managedBy).toEqual(['me']);
    expect(projectState(s, 'u-me', TODAY).persons.me?.claimedBy).toBe('u-me');
    expect(projectState(s, 'u-admin', TODAY).persons.me?.claimedBy).toBe('u-me');
  });

  it('deleted records only for editors and above; claims, suggestions, term overrides', () => {
    const s = tree();
    expect(projectState(s, 'u-v', TODAY).persons.ghost).toBeUndefined();
    expect(projectState(s, 'u-ed', TODAY).persons.ghost?.deletedAt).toBe(NOW);
    expect(json(s, 'u-ed')).toContain('GhostName');
    expect(Object.keys(projectState(s, 'u-v', TODAY).claims)).toEqual(['c-v']);
    expect(Object.keys(projectState(s, 'u-me', TODAY).claims)).toEqual(['claim-u-me-me']);
    expect(Object.keys(projectState(s, 'u-admin', TODAY).claims).sort()).toEqual(['c-v', 'claim-u-me-me']);
    expect(projectState(s, 'u-v', TODAY).suggestions['s-me']).toBeUndefined();
    expect(projectState(s, 'u-me', TODAY).suggestions['s-me']?.ops).toHaveLength(1);
    const forEditor = projectState(s, 'u-ed', TODAY).suggestions['s-me'];
    expect(forEditor).toBeDefined();
    expect(forEditor?.ops).toEqual([]); // the proposed special attribute is 'self' data of me
    expect(json(s, 'u-ed')).not.toContain('SuggestedKuldevi');
    expect(projectState(s, 'u-v', TODAY).termOverrides['to-me']).toBeUndefined();
    expect(projectState(s, 'u-me', TODAY).termOverrides['to-me']).toBeDefined();
    expect(projectState(s, 'u-v', TODAY).termOverrides['to-fam']).toBeDefined();
  });

  it('does not mutate its input and drops unknown fields', () => {
    const s = structuredClone(tree()) as TreeState;
    (s.persons.me as unknown as Record<string, unknown>).secret = 'SneakyField';
    deepFreeze(s);
    expect(json(s, OWNER)).not.toContain('SneakyField');
  });
});

describe('audienceFor / canSee / visibleGroups', () => {
  it('uses overrides, then the category default', () => {
    const s = tree();
    expect(audienceFor(s, 'me', 'contact', TODAY)).toBe('admins');
    expect(audienceFor(s, 'kid', 'dates', TODAY)).toBe('admins');
    expect(audienceFor(s, 'gf', 'special', TODAY)).toBe('admins');
    expect(audienceFor(s, 'ghost-nope', 'names', TODAY)).toBe('admins');
    const s2 = apply(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: { privacy: { contact: 'members' } } });
    expect(audienceFor(s2, 'me', 'contact', TODAY)).toBe('members');
    expect(canSee(s2, 'u-v', 'me', 'contact', TODAY)).toBe(true);
    expect(canSee(s, 'u-v', 'me', 'contact', TODAY)).toBe(false);
    expect(canSee(s, 'u-v', 'ghost', 'names', TODAY)).toBe(false);
    expect(canSee(s, 'u-ed', 'ghost', 'names', TODAY)).toBe(true);
    expect(canSee(s, 'u-nobody', 'me', 'names', TODAY)).toBe(false);
    expect(visibleGroups(s, 'u-v', 'kid', TODAY)).toMatchObject({ names: true, relationships: true, dates: false, special: false });
  });
});

describe('projectOp', () => {
  const after = (s: TreeState, body: OpBody): TreeState => applyOp(s, body, ctx()).state;

  it('redacts entity puts and patches to what the viewer may see', () => {
    const s = tree();
    const body = put('attribute', attr('a-new', 'me', 'contact.phone', '555'));
    const a = after(s, body);
    expect(projectOp(body, a, 'u-v', TODAY)).toBeNull();
    expect(projectOp(body, a, 'u-admin', TODAY)).toEqual(body);
    expect(projectOp(body, a, 'u-nobody', TODAY)).toBeNull();
    const ev = put('event', event('e2', 'me', 'residence', gdate(2001), { placeId: 'pune' }));
    const s2 = apply(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: { privacy: { places: 'admins' } } });
    expect(projectOp(ev, after(s2, ev), 'u-v', TODAY)).toEqual(put('event', event('e2', 'me', 'residence', gdate(2001))));
    const patch: OpBody = { type: 'entity.patch', entity: 'event', id: 'e-me-res', patch: { description: 'New', placeId: 'pune' } };
    expect(projectOp(patch, after(s2, patch), 'u-v', TODAY)).toEqual({ type: 'entity.patch', entity: 'event', id: 'e-me-res', patch: { description: 'New' } });
    const unsetPlace: OpBody = { type: 'entity.patch', entity: 'event', id: 'e-me-res', patch: {}, unset: ['placeId'] };
    expect(projectOp(unsetPlace, after(s2, unsetPlace), 'u-v', TODAY)).toBeNull();
    expect(projectOp(unsetPlace, after(s, unsetPlace), 'u-v', TODAY)).toEqual(unsetPlace);
    const priv: OpBody = { type: 'entity.patch', entity: 'person', id: 'me', patch: { privacy: { names: 'admins' } } };
    expect(projectOp(priv, after(s, priv), 'u-v', TODAY)).toBeNull();
    expect(projectOp(priv, after(s, priv), 'u-me', TODAY)).toEqual(priv);
  });

  it('deletes go to viewers who could see the record; batches drop hidden parts', () => {
    const s = tree();
    const del: OpBody = { type: 'entity.delete', entity: 'attribute', id: 'a-me-gotra' };
    expect(projectOp(del, after(s, del), 'u-v', TODAY)).toBeNull();
    // Non-editors never keep tombstones: the delete is followed by a forget.
    expect(projectOp(del, after(s, del), 'u-me', TODAY)).toEqual({ type: 'batch', ops: [del, { type: 'entity.forget', entity: 'attribute', id: 'a-me-gotra' }] });
    expect(projectOp(del, after(s, del), 'u-admin', TODAY)).toBeNull(); // admins never see 'self' fields of claimed people
    const batch: OpBody = { type: 'batch', ops: [put('attribute', attr('x1', 'bro', 'custom.a', 'Open')), put('attribute', attr('x2', 'me', 'contact.fax', 'Hidden'))] };
    const out = projectOp(batch, after(s, batch), 'u-v', TODAY);
    expect(out).toEqual({ type: 'batch', ops: [put('attribute', attr('x1', 'bro', 'custom.a', 'Open'))] });
  });

  it('governance ops: claims to admins and the claimant only', () => {
    const s = tree();
    const dec: OpBody = { type: 'claim.decide', id: 'c-v', status: 'rejected' };
    expect(projectOp(dec, after(s, dec), 'u-v', TODAY)).toEqual(dec);
    expect(projectOp(dec, after(s, dec), 'u-ed', TODAY)).toBeNull();
    const rm: OpBody = { type: 'member.remove', userId: 'u-ed' };
    expect(projectOp(rm, after(s, rm), 'u-v', TODAY)).toEqual(rm);
  });

  it('siblings.reorder with hidden siblings becomes rank patches of visible links', () => {
    const s = apply(tree(), { type: 'entity.patch', entity: 'person', id: 'bro', patch: { privacy: { relationships: 'admins' } } });
    const body: OpBody = { type: 'siblings.reorder', parentId: 'dad', childIds: ['me', 'bro'] };
    const out = projectOp(body, after(s, body), 'u-v', TODAY);
    expect(out).toEqual({ type: 'batch', ops: [{ type: 'entity.patch', entity: 'parentLink', id: 'l-me-dad', patch: { siblingRank: 1 } }] });
    expect(projectOp(body, after(s, body), 'u-admin', TODAY)).toEqual(body);
  });

  it('person.unmerge carries only visible records', () => {
    const s = apply(tree(), put('person', person('me2')), put('attribute', attr('a-me2', 'me2', 'contact.mobile', 'Mobile2')));
    const m = applyOp(s, { type: 'person.merge', keepId: 'me', mergeId: 'me2' }, ctx());
    const un = m.inverse[0] as OpBody;
    const back = applyOp(m.state, un, ctx()).state;
    expect(JSON.stringify(projectOp(un, back, 'u-v', TODAY))).not.toContain('Mobile2');
  });
});

describe('opAffectsVisibility', () => {
  it('flags privacy-relevant ops', () => {
    const yes: OpBody[] = [
      { type: 'entity.patch', entity: 'person', id: 'x', patch: { privacy: {} } },
      { type: 'entity.patch', entity: 'person', id: 'x', patch: { living: 'deceased' } },
      { type: 'entity.patch', entity: 'person', id: 'x', patch: {}, unset: ['managedBy'] },
      put('event', event('e', 'x', 'birth')),
      put('event', event('e', 'x', 'death')),
      { type: 'entity.patch', entity: 'event', id: 'e', patch: { date: gdate(2000) } },
      { type: 'entity.patch', entity: 'name', id: 'n', patch: { personId: 'y' } },
      { type: 'entity.patch', entity: 'media', id: 'm', patch: { audience: 'members' } },
      { type: 'entity.delete', entity: 'person', id: 'x' },
      { type: 'entity.restore', entity: 'name', id: 'n' },
      { type: 'settings.patch', patch: { minorAge: 16 } },
      { type: 'settings.patch', patch: { privacy: structuredClone(family().settings.privacy) } },
      { type: 'member.put', member: { userId: 'u', role: 'viewer', joinedAt: 1 } },
      { type: 'member.patch', userId: 'u', patch: { role: 'admin' } },
      { type: 'member.remove', userId: 'u' },
      { type: 'claim.decide', id: 'c', status: 'approved' },
      { type: 'person.merge', keepId: 'a', mergeId: 'b' },
      { type: 'person.unmerge', keepId: 'a', mergeId: 'b', restore: {} },
      { type: 'governance.restore' },
      { type: 'suggestion.decide', id: 's', status: 'approved' },
      { type: 'batch', ops: [put('person', person('z')), { type: 'member.remove', userId: 'u' }] },
    ];
    const no: OpBody[] = [
      put('person', person('z')),
      put('event', event('e', 'x', 'graduation')),
      { type: 'entity.patch', entity: 'person', id: 'x', patch: { sex: 'male' } },
      { type: 'entity.patch', entity: 'name', id: 'n', patch: { primary: false } },
      { type: 'entity.delete', entity: 'name', id: 'n' },
      { type: 'settings.patch', patch: { name: 'x' } },
      { type: 'siblings.reorder', parentId: 'p', childIds: [] },
      { type: 'claim.request', claim: { id: 'c', personId: 'p', userId: 'u', status: 'pending', requestedAt: 1 } },
      { type: 'suggestion.decide', id: 's', status: 'rejected' },
      put('union', union('u', 'a', 'b')),
    ];
    for (const b of yes) expect(opAffectsVisibility(b), JSON.stringify(b)).toBe(true);
    for (const b of no) expect(opAffectsVisibility(b), JSON.stringify(b)).toBe(false);
  });
});
