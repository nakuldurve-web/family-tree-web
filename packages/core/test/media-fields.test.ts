/**
 * MediaItem.thumb, profileFor and sourceHash: shape and invariants, the person-deletion and
 * merge cascades, authorization of a profile choice, and that a hidden photo's thumbnail and
 * profile choice never reach a viewer who cannot see the photo. Fictional people only.
 */
import { describe, expect, it } from 'vitest';
import { applyOp, authorize, projectOp, projectState, validateState, type MediaItem, type OpBody, type TreeState } from '../src/index';
import { NOW, OWNER, TODAY, apply, claim, ctx, expectOpError, family, put, withMember } from './helpers';

const HASH = `sha256:${'ab'.repeat(32)}`;

function photo(id: string, personIds: string[], extra: Partial<MediaItem> = {}): MediaItem {
  return {
    id,
    kind: 'photo',
    storageKey: `k-${id}`,
    mime: 'image/jpeg',
    bytes: 100,
    personIds,
    uploadedBy: OWNER,
    createdAt: NOW,
    thumb: { storageKey: `k-${id}-t`, mime: 'image/jpeg', bytes: 10 },
    ...extra,
  };
}

function tree(): TreeState {
  let s = apply(family(), put('media', photo('m1', ['me', 'bro'], { profileFor: ['me'], sourceHash: HASH })));
  s = withMember(s, 'u-ed', 'editor');
  s = withMember(s, 'u-v', 'viewer');
  s = withMember(s, 'u-me', 'viewer');
  return s;
}

describe('shape and invariants', () => {
  it('accepts the new fields', () => {
    expect(validateState(tree())).toEqual([]);
  });

  it('refuses a profile person who is not on the item', () => {
    expectOpError(() => applyOp(family(), put('media', photo('m2', ['me'], { profileFor: ['bro'] })), ctx()), 'invalid');
  });

  it('refuses dropping a profile person from personIds without dropping the choice', () => {
    expectOpError(() => applyOp(tree(), { type: 'entity.patch', entity: 'media', id: 'm1', patch: { personIds: ['bro'] } }, ctx()), 'invalid');
    const r = applyOp(tree(), { type: 'entity.patch', entity: 'media', id: 'm1', patch: { personIds: ['bro'] }, unset: ['profileFor'] }, ctx());
    expect(r.state.media.m1?.profileFor).toBeUndefined();
  });

  it('refuses malformed thumbs and source hashes', () => {
    expectOpError(() => applyOp(family(), put('media', photo('m2', ['me'], { sourceHash: 'https://example.com/x.jpg' })), ctx()), 'invalid');
    expectOpError(() => applyOp(family(), put('media', photo('m2', ['me'], { sourceHash: `sha256:${'AB'.repeat(32)}` })), ctx()), 'invalid');
    const badThumb = { storageKey: 'k', mime: 'image/jpeg', bytes: -1 };
    expectOpError(() => applyOp(family(), put('media', photo('m2', ['me'], { thumb: badThumb })), ctx()), 'invalid');
    const extra = { storageKey: 'k', mime: 'image/jpeg', bytes: 1, url: 'https://example.com' } as unknown as MediaItem['thumb'];
    expectOpError(() => applyOp(family(), put('media', photo('m2', ['me'], { thumb: extra })), ctx()), 'invalid');
  });
});

describe('cascades', () => {
  it('deleting a profile person drops them from the choice, and undo brings it back', () => {
    const s = tree();
    const r = applyOp(s, { type: 'entity.delete', entity: 'person', id: 'me' }, ctx());
    expect(r.state.media.m1?.personIds).toEqual(['bro']);
    expect(r.state.media.m1?.profileFor).toBeUndefined();
    expect(validateState(r.state)).toEqual([]);
    let back = r.state;
    for (const inv of r.inverse) back = applyOp(back, inv, ctx()).state;
    expect(back.media.m1).toEqual(s.media.m1);
  });

  it('keeps the choice of the remaining people when one is deleted', () => {
    const s = apply(tree(), { type: 'entity.patch', entity: 'media', id: 'm1', patch: { profileFor: ['me', 'bro'] } });
    const r = applyOp(s, { type: 'entity.delete', entity: 'person', id: 'me' }, ctx());
    expect(r.state.media.m1?.profileFor).toEqual(['bro']);
  });

  it('a merge re-points the choice', () => {
    const s = apply(family(), put('media', photo('m2', ['bro'], { profileFor: ['bro'] })));
    const r = applyOp(s, { type: 'person.merge', keepId: 'me', mergeId: 'bro' }, ctx());
    expect(r.state.media.m2?.personIds).toEqual(['me']);
    expect(r.state.media.m2?.profileFor).toEqual(['me']);
    expect(validateState(r.state)).toEqual([]);
  });
});

describe('authorization of a profile choice', () => {
  const choose: OpBody = { type: 'entity.patch', entity: 'media', id: 'm1', patch: { profileFor: ['me', 'bro'] } };

  it('editors may choose a visible photo as profile photo; viewers may not choose for others', () => {
    const s = tree();
    expect(authorize(s, 'u-ed', choose, TODAY).kind).toBe('allow');
    expect(authorize(s, 'u-v', choose, TODAY).kind).toBe('deny');
  });

  it("a member may choose a photo of only themselves as their own profile photo", () => {
    let s = apply(tree(), put('media', photo('m-self', ['me'])));
    s = claim(s, 'u-me', 'me');
    const own: OpBody = { type: 'entity.patch', entity: 'media', id: 'm-self', patch: { profileFor: ['me'] } };
    expect(authorize(s, 'u-me', own, TODAY).kind).toBe('allow');
  });
});

describe('privacy', () => {
  /** m1 shows only "me" (claimed by u-me) to admins; u-v (viewer) must not see it at all. */
  function hidden(): TreeState {
    let s = apply(tree(), { type: 'entity.patch', entity: 'media', id: 'm1', patch: { audience: 'admins' } });
    s = claim(s, 'u-me', 'me');
    return s;
  }

  it('a viewer who cannot see the photo sees neither its thumbnail nor that it is a profile photo', () => {
    const s = hidden();
    const v = projectState(s, 'u-v', TODAY);
    expect(v.media.m1).toBeUndefined();
    expect(JSON.stringify(v)).not.toContain('k-m1-t');
    expect(JSON.stringify(v)).not.toContain(HASH);
    // The person record carries nothing about the photo.
    expect(Object.keys(v.persons.me ?? {})).not.toContain('photoId');
  });

  it('an admin who sees the photo sees its thumbnail and profile choice', () => {
    const a = projectState(withMember(hidden(), 'u-admin', 'admin'), 'u-admin', TODAY);
    expect(a.media.m1?.thumb?.storageKey).toBe('k-m1-t');
    expect(a.media.m1?.profileFor).toEqual(['me']);
    expect(a.media.m1?.sourceHash).toBe(HASH);
  });

  it('choosing a hidden photo as profile photo is not forwarded to a viewer who cannot see it', () => {
    const before = hidden();
    const body: OpBody = { type: 'entity.patch', entity: 'media', id: 'm1', patch: { profileFor: ['me', 'bro'] } };
    const after = applyOp(before, body, ctx()).state;
    const forwarded = projectOp(body, after, 'u-v', TODAY, before);
    expect(JSON.stringify(forwarded ?? null)).not.toContain('profileFor');
  });
});
