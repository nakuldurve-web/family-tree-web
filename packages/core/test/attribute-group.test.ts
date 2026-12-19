/**
 * Attribute.group: an optional pack field group that only narrows who may see an attribute.
 * 'media' and 'relationships' are rejected: they describe files and links, never one value.
 */
import { describe, expect, it } from 'vitest';
import { ATTRIBUTE_GROUPS, FIELD_GROUPS, applyOp, authorize, opAffectsVisibility, projectState, validateState, type OpBody, type TreeState } from '../src/index';
import { OWNER, TODAY, apply, attr, ctx, expectOpError, family, put, withMember } from './helpers';

/** bro's contact details are admins-only; u-ed (editor), u-con (contributor claiming me), u-v (viewer). */
function tree(): TreeState {
  let s = apply(
    family(),
    { type: 'entity.patch', entity: 'person', id: 'bro', patch: { privacy: { contact: 'admins', dates: 'members' } } },
    put('attribute', attr('a-bro-occ', 'bro', 'occupation', 'Potter')),
    put('attribute', attr('a-bro-phone', 'bro', 'india.whatsapp', 'PhoneValue', { group: 'contact' })),
    put('attribute', attr('a-bro-dated', 'bro', 'india.thread', 'ThreadValue', { group: 'dates' })),
    put('attribute', attr('a-me-g', 'me', 'india.gotra', 'GotraValue', { group: 'attributes' })),
  );
  s = withMember(s, 'u-admin', 'admin');
  s = withMember(s, 'u-ed', 'editor');
  s = withMember(s, 'u-con', 'contributor', 'me');
  s = withMember(s, 'u-v', 'viewer');
  return s;
}

describe('Attribute.group', () => {
  it('accepts the documented groups and rejects the rest', () => {
    expect([...ATTRIBUTE_GROUPS].sort()).toEqual(FIELD_GROUPS.filter((g) => g !== 'media' && g !== 'relationships').sort());
    for (const group of ATTRIBUTE_GROUPS) applyOp(family(), put('attribute', attr('a-x', 'me', 'k', 'v', { group })), ctx());
    for (const group of ['relationships', 'media', 'bogus', '', 7]) {
      expectOpError(() => applyOp(family(), put('attribute', attr('a-x', 'me', 'k', 'v', { group } as never)), ctx()), 'invalid');
      expectOpError(() => applyOp(tree(), { type: 'entity.patch', entity: 'attribute', id: 'a-bro-occ', patch: { group } } as OpBody, ctx()), 'invalid');
    }
    const bad = structuredClone(tree());
    (bad.attributes['a-bro-occ'] as { group?: unknown }).group = 'relationships';
    expect(validateState(bad).map((i) => i.code)).toEqual(['invalid-record']);
    expect(validateState(tree())).toEqual([]);
  });

  it('only narrows: the attribute needs its group on top of contact/special/attributes', () => {
    const seen = (viewer: string): string[] => Object.keys(projectState(tree(), viewer, TODAY).attributes).sort();
    // u-v: bro's contact group is admins-only, so the 'contact' attribute is hidden; 'dates' is members.
    expect(seen('u-v')).toEqual(['a-bro-dated', 'a-bro-occ', 'a-me-g']);
    expect(seen('u-admin')).toEqual(['a-bro-dated', 'a-bro-occ', 'a-bro-phone', 'a-me-g']);
    // A group never widens: a special attribute stays special whatever its group.
    const s = apply(tree(), put('attribute', attr('a-bro-sp', 'bro', 'india.kuldevi', 'SpecialValue', { sensitivity: 'special', group: 'attributes' })));
    expect(JSON.stringify(projectState(s, 'u-v', TODAY))).not.toContain('SpecialValue');
    expect(projectState(s, 'u-v', TODAY).attributes['a-bro-dated']).toEqual(tree().attributes['a-bro-dated']);
  });

  it('a stored record with an invalid group is hidden from every viewer', () => {
    const bad = structuredClone(tree());
    (bad.attributes['a-bro-occ'] as { group?: unknown }).group = 'media';
    for (const viewer of [OWNER, 'u-admin', 'u-v']) expect(projectState(bad, viewer, TODAY).attributes['a-bro-occ']).toBeUndefined();
  });

  it('changing the group affects visibility like changing the sensitivity', () => {
    const patch = (p: object, unset?: string[]): OpBody => ({ type: 'entity.patch', entity: 'attribute', id: 'a-me-g', patch: p, ...(unset ? { unset } : {}) }) as OpBody;
    expect(opAffectsVisibility(patch({ group: 'contact' }))).toBe(true);
    expect(opAffectsVisibility(patch({}, ['group']))).toBe(true);
    expect(opAffectsVisibility(patch({ sensitivity: 'special' }))).toBe(true);
    expect(opAffectsVisibility(patch({ value: 'Other' }))).toBe(false);
  });

  it('editors may not move the attributes of someone else’s person to another group', () => {
    const s = tree();
    const patch = (p: object, unset?: string[]): OpBody => ({ type: 'entity.patch', entity: 'attribute', id: 'a-me-g', patch: p, ...(unset ? { unset } : {}) }) as OpBody;
    expect(authorize(s, 'u-ed', patch({ value: 'Other' })).kind).toBe('allow');
    expect(authorize(s, 'u-ed', patch({ group: 'contact' })).kind).toBe('deny');
    expect(authorize(s, 'u-ed', patch({}, ['group'])).kind).toBe('deny');
    // Unclaimed people, and the claimant or admins, are unrestricted.
    expect(authorize(s, 'u-ed', { type: 'entity.patch', entity: 'attribute', id: 'a-bro-occ', patch: { group: 'contact' } }).kind).toBe('allow');
    expect(authorize(s, 'u-con', patch({ group: 'contact' })).kind).toBe('allow');
    expect(authorize(s, 'u-admin', patch({ group: 'contact' })).kind).toBe('allow');
  });
});
