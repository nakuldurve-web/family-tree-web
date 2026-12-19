import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  ATTRIBUTE_GROUPS, FIELD_GROUPS, canSee, projectState, validateState,
  type Attribute, type Audience, type FieldGroup, type PrivacyDefaults, type TreeState,
} from '@ft/core';
import { attributeFor, fieldKey, groupForAttribute, groupsForAttribute, resolvePackVariant } from '../src/index';
import { NOW, OWNER, TreeBuilder, gdate, testPack } from './fixtures';

const TODAY = { year: 2023, month: 11, day: 14 };
const VIEWERS = [OWNER, 'u-admin', 'u-editor', 'u-viewer', 'u-self', 'u-guardian', 'u-other', 'u-stranger'];

/**
 * The groups core must find visible for an attribute of each test-pack field, written out by hand
 * from core's rule (the key and sensitivity imply 'contact', 'special' or 'attributes'; the stored
 * group is required as well) so the expectation does not come from the code under test.
 */
const EXPECTED_GROUPS: Record<string, FieldGroup[]> = {
  gotra: ['special'],
  'native-place': ['attributes'],
  kuldevi: ['special'],
  'us-only-hidden': ['attributes'],
  vow: ['attributes', 'notes'],
};

const VALUES: Record<string, Attribute['value']> = {
  gotra: 'kashyap',
  'native-place': 'place-pune',
  kuldevi: 'ekvira',
  'us-only-hidden': 'x',
  vow: true,
};

type Category = 'livingAdult' | 'minor' | 'deceased';

/**
 * p1 is the subject; u-self claims p1, u-other claims p3. A minor or deceased p1 is also managed by
 * p2 (claimed by u-guardian); core counts anyone with a guardian as a minor, so a living adult has none.
 */
function baseTree(category: Category, personPrivacy: Partial<Record<FieldGroup, Audience>> | undefined): TreeBuilder {
  const b = new TreeBuilder()
    .person('p2')
    .person('p3')
    .person('p1', {
      ...(category !== 'livingAdult' ? { managedBy: ['p2'] } : {}),
      ...(category === 'deceased' ? { living: 'deceased' as const } : {}),
      ...(personPrivacy ? { privacy: personPrivacy } : {}),
    })
    .member('u-admin', 'admin')
    .member('u-editor', 'editor')
    .member('u-viewer', 'viewer')
    .member('u-self', 'viewer')
    .member('u-guardian', 'viewer')
    .member('u-other', 'contributor')
    .claim('p1', 'u-self')
    .claim('p2', 'u-guardian')
    .claim('p3', 'u-other');
  if (category === 'minor') b.born('p1', gdate(2015, 3, 1));
  return b;
}

function withPrivacy(state: TreeState, privacy: PrivacyDefaults | undefined): TreeState {
  if (!privacy) return state;
  return { ...state, settings: { ...state.settings, privacy } };
}

const audienceArb: fc.Arbitrary<Audience> = fc.oneof(
  fc.constantFrom<Audience>('members', 'editors', 'admins', 'self'),
  fc.constantFrom<Audience>({ only: ['p3'] }, { only: ['p1'] }, { only: ['p2', 'p3'] }),
);
const tableArb = fc.record(Object.fromEntries(FIELD_GROUPS.map((g) => [g, audienceArb])) as Record<FieldGroup, fc.Arbitrary<Audience>>);
const privacyArb: fc.Arbitrary<PrivacyDefaults> = fc.record({ livingAdult: tableArb, minor: tableArb, deceased: tableArb });
const overrideArb = fc.option(fc.dictionary(fc.constantFrom(...FIELD_GROUPS), audienceArb) as fc.Arbitrary<Partial<Record<FieldGroup, Audience>>>, { nil: undefined });
const categoryArb = fc.constantFrom<Category>('livingAdult', 'minor', 'deceased');

describe('attributeFor', () => {
  const pack = testPack();

  it('takes key, group and sensitivity from the field definition', () => {
    expect(attributeFor(pack, 'gotra', 'kashyap', 'p1', { id: 'a1' })).toEqual({
      id: 'a1', personId: 'p1', key: 'testpack.gotra', value: 'kashyap', sensitivity: 'special', group: 'special',
    });
    expect(attributeFor(pack, 'vow', false, 'p1', { id: 'a2' })).toEqual({
      id: 'a2', personId: 'p1', key: 'testpack.vow', value: false, sensitivity: 'normal', group: 'notes',
    });
    expect(attributeFor(pack, 'native-place', 'place-pune', 'p1', { id: 'a3' })).toMatchObject({ key: 'testpack.native-place', sensitivity: 'normal', group: 'attributes' });
  });

  it('accepts the full attribute key and a resolved variant', () => {
    const a = attributeFor(resolvePackVariant(pack, 'hi'), 'testpack.kuldevi', 'ekvira', 'p1', { id: 'a1' });
    expect(a).toEqual({ id: 'a1', personId: 'p1', key: 'testpack.kuldevi', value: 'ekvira', sensitivity: 'special', group: 'special' });
  });

  it('gives a fresh id that core accepts when none is given', () => {
    const a = attributeFor(pack, 'gotra', 'kashyap', 'p1');
    const b = attributeFor(pack, 'gotra', 'kashyap', 'p1');
    expect(a.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(a.id).not.toBe(b.id);
  });

  it('carries consent when given', () => {
    const consent = { grantedBy: 'u-self', at: NOW };
    expect(attributeFor(pack, 'gotra', 'kashyap', 'p1', { id: 'a1', consent }).consent).toEqual(consent);
    expect(attributeFor(pack, 'gotra', 'kashyap', 'p1', { id: 'a1' })).not.toHaveProperty('consent');
  });

  it('throws for a field the pack does not define', () => {
    expect(() => attributeFor(pack, 'clan', 'x', 'p1')).toThrow('pack "testpack" has no field "clan"');
    expect(() => attributeFor(pack, 'other.gotra', 'x', 'p1')).toThrow('has no field "other.gotra"');
    expect(() => attributeFor(pack, 'contact.email', 'x', 'p1')).toThrow('has no field');
  });

  it('checks the value against the field type', () => {
    expect(() => attributeFor(pack, 'kuldevi', 'unknown-devi', 'p1')).toThrow('"testpack.kuldevi" must be one of tulja-bhavani, ekvira');
    expect(() => attributeFor(pack, 'vow', 'yes', 'p1')).toThrow('"testpack.vow" must be true or false');
    expect(() => attributeFor(pack, 'gotra', 5, 'p1')).toThrow('"testpack.gotra" must be non-blank text');
    expect(() => attributeFor(pack, 'gotra', '  ', 'p1')).toThrow('"testpack.gotra" must be non-blank text');
    expect(() => attributeFor(pack, 'native-place', null, 'p1')).toThrow('"testpack.native-place" must be a place id or name');
  });

  it('refuses a field that is not offered in the given region', () => {
    expect(() => attributeFor(pack, 'gotra', 'kashyap', 'p1', { region: 'DE' })).toThrow('"testpack.gotra" is not offered in DE');
    expect(attributeFor(pack, 'gotra', 'kashyap', 'p1', { id: 'a1', region: 'IN' }).key).toBe('testpack.gotra');
  });

  it('core accepts every attribute it builds', () => {
    let b = baseTree('livingAdult', undefined);
    for (const f of pack.fields) b = b.raw({ type: 'entity.put', entity: 'attribute', value: attributeFor(pack, f.key, VALUES[f.key]!, 'p1', { id: `a-${f.key}` }) });
    const state = b.build();
    expect(validateState(state)).toEqual([]);
    expect(Object.keys(state.attributes)).toHaveLength(pack.fields.length);
  });

  it('a misfiled field group that core would reject becomes special (fails closed)', () => {
    const p = testPack();
    p.fields[4]!.group = 'media';
    p.fields[1]!.group = 'relationships';
    expect(attributeFor(p, 'vow', true, 'p1', { id: 'a1' }).group).toBe('special');
    expect(attributeFor(p, 'native-place', 'x', 'p1', { id: 'a2' }).group).toBe('special');
    // ... and core accepts the result.
    const state = baseTree('livingAdult', undefined).raw({ type: 'entity.put', entity: 'attribute', value: attributeFor(p, 'vow', true, 'p1', { id: 'a1' }) }).build();
    expect(state.attributes.a1?.group).toBe('special');
  });
});

describe('groupForAttribute and groupsForAttribute agree with core', () => {
  const pack = testPack();

  it('groupForAttribute is the group attributeFor stores, and always one core accepts', () => {
    for (const f of pack.fields) {
      const a = attributeFor(pack, f.key, VALUES[f.key]!, 'p1', { id: 'a1' });
      expect(groupForAttribute([pack], fieldKey(pack, f), f.sensitivity)).toBe(a.group);
    }
    const p = testPack();
    p.fields[4]!.group = 'relationships';
    const g = groupForAttribute([p], 'testpack.vow', 'normal');
    expect(g).toBe('special');
    expect(ATTRIBUTE_GROUPS).toContain(g);
  });

  it('groupsForAttribute lists every group core requires for a field attribute', () => {
    for (const f of pack.fields) {
      const a = attributeFor(pack, f.key, VALUES[f.key]!, 'p1', { id: 'a1' });
      expect(groupsForAttribute(a)).toEqual(EXPECTED_GROUPS[f.key]);
      expect(groupsForAttribute(a)).toContain(groupForAttribute([pack], a.key, a.sensitivity));
    }
  });

  it('groupsForAttribute: key, sensitivity and stored group all count; an invalid group hides it from everyone', () => {
    expect(groupsForAttribute({ key: 'contact.email', sensitivity: 'normal' })).toEqual(['contact']);
    expect(groupsForAttribute({ key: 'contact.phone', sensitivity: 'special' })).toEqual(['contact', 'special']);
    expect(groupsForAttribute({ key: 'custom.food', sensitivity: 'normal' })).toEqual(['attributes']);
    expect(groupsForAttribute({ key: 'custom.food', sensitivity: 'normal', group: 'dates' })).toEqual(['attributes', 'dates']);
    expect(groupsForAttribute({ key: 'testpack.gotra', sensitivity: 'special', group: 'attributes' })).toEqual(['special', 'attributes']);
    expect(groupsForAttribute({ key: 'testpack.gotra', sensitivity: 'secret' as 'normal' })).toEqual(['special']);
    expect(groupsForAttribute({ key: 'testpack.vow', sensitivity: 'normal', group: 'media' as 'notes' })).toBeNull();
  });

  it('a stored group narrows: a viewer who sees attributes but not notes does not see the vow', () => {
    const privacy = structuredClone(baseTree('livingAdult', undefined).build().settings.privacy);
    privacy.livingAdult.attributes = 'members';
    privacy.livingAdult.notes = 'admins';
    const a = attributeFor(pack, 'vow', true, 'p1', { id: 'a-vow' });
    const state = withPrivacy(baseTree('livingAdult', undefined).raw({ type: 'entity.put', entity: 'attribute', value: a }).build(), privacy);
    expect(canSee(state, 'u-viewer', 'p1', 'attributes', TODAY)).toBe(true);
    expect(canSee(state, 'u-viewer', 'p1', 'notes', TODAY)).toBe(false);
    expect(projectState(state, 'u-viewer', TODAY).attributes['a-vow']).toBeUndefined();
    expect(projectState(state, 'u-admin', TODAY).attributes['a-vow']).toBeDefined();
  });

  it('for every field, an attribute built with attributeFor is visible exactly when canSee allows its expected groups (property)', () => {
    const seen = { visible: 0, hidden: 0, partlyVisible: 0 };
    fc.assert(
      fc.property(privacyArb, overrideArb, categoryArb, (privacy, override, category) => {
        let b = baseTree(category, override);
        for (const f of pack.fields) b = b.raw({ type: 'entity.put', entity: 'attribute', value: attributeFor(pack, f.key, VALUES[f.key]!, 'p1', { id: `a-${f.key}` }) });
        const state = withPrivacy(b.build(), privacy);
        for (const viewer of VIEWERS) {
          const projected = projectState(state, viewer, TODAY);
          for (const f of pack.fields) {
            const visibleGroups = EXPECTED_GROUPS[f.key]!.map((g) => canSee(state, viewer, 'p1', g, TODAY));
            const expected = visibleGroups.every(Boolean);
            expect(projected.attributes[`a-${f.key}`] !== undefined).toBe(expected);
            seen[expected ? 'visible' : 'hidden']++;
            if (!expected && visibleGroups.some(Boolean)) seen.partlyVisible++;
          }
        }
      }),
      { numRuns: 60 },
    );
    // Not vacuous: both outcomes occur, including the vow seen through 'attributes' but hidden by its 'notes' group.
    expect(seen.visible).toBeGreaterThan(0);
    expect(seen.hidden).toBeGreaterThan(0);
    expect(seen.partlyVisible).toBeGreaterThan(0);
  });

  it('for any attribute record, groupsForAttribute predicts core’s projection (property)', () => {
    const recordArb = fc.record({
      key: fc.constantFrom('contact.email', 'contact.phone', 'testpack.gotra', 'testpack.vow', 'custom.food', 'other.thing'),
      sensitivity: fc.constantFrom('normal', 'special', 'secret'),
      group: fc.option(fc.constantFrom(...FIELD_GROUPS, 'bogus'), { nil: undefined }),
    });
    fc.assert(
      fc.property(privacyArb, overrideArb, recordArb, (privacy, override, rec) => {
        const built = withPrivacy(baseTree('livingAdult', override).build(), privacy);
        // Injected without applyOps: invalid groups and sensitivities cannot be put through core.
        const raw = { id: 'a1', personId: 'p1', value: 'v', ...rec } as unknown as Attribute;
        if (rec.group === undefined) delete (raw as { group?: unknown }).group;
        const state: TreeState = { ...built, attributes: { a1: raw } };
        const groups = groupsForAttribute(raw);
        for (const viewer of VIEWERS) {
          const expected = groups !== null && groups.every((g) => canSee(state, viewer, 'p1', g, TODAY));
          expect(projectState(state, viewer, TODAY).attributes.a1 !== undefined).toBe(expected);
        }
      }),
      { numRuns: 150 },
    );
  });
});
