/**
 * Attribute.group on import: an attribute whose key names a pack field gets
 * that field's privacy group (what a pack-aware client stores through
 * @ft/packs' attributeFor), and a group written to a GEDCOM file comes back.
 */
import { describe, expect, it } from 'vitest';
import { TreeStateSchema } from '@ft/api-contract';
import { validateState, type Attribute, type TreeState } from '@ft/core';
import { indiaPack } from '@ft/pack-india';
import { groupForAttribute } from '@ft/packs';
import { exportGedcom, exportJson, importGedcom, importJson, importLegacy, type LegacyData } from '../src';
import { NOW, OWNER, counterIds, richTree } from './helpers';

const opts = () => ({ owner: OWNER, now: NOW, treeName: 'Imported', newId: counterIds('x') });

const gedcom = (attrs: string): string => `0 HEAD
1 GEDC
2 VERS 7.0
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Asha /Kale/
1 SEX F
${attrs}
0 TRLR
`;

const byKey = (state: TreeState, key: string): Attribute | undefined => Object.values(state.attributes).find((a) => a.key === key);

const valid = (state: TreeState): void => {
  expect(validateState(state)).toEqual([]);
  expect(TreeStateSchema.safeParse(state).success).toBe(true);
};

describe('GEDCOM import sets Attribute.group from the pack field', () => {
  it('gives a known pack field its group, and leaves other keys without one', () => {
    const { state } = importGedcom(
      gedcom(`1 _ATTR Kashyap
2 TYPE india.gotra
2 _SENS special
2 _CONSENT ${OWNER}
3 _AT ${NOW}
1 _ATTR Ratnagiri
2 TYPE india.native-place
1 _ATTR 160
2 TYPE custom.height-cm
2 _VTYPE number
1 _ATTR a@example.org
2 TYPE contact.email`),
      opts(),
    );
    valid(state);
    expect(byKey(state, 'india.gotra')?.group).toBe('special');
    expect(byKey(state, 'india.native-place')?.group).toBe('attributes');
    expect(byKey(state, 'custom.height-cm')?.group).toBeUndefined();
    expect(byKey(state, 'contact.email')?.group).toBeUndefined();
    // The same group the packs helper gives.
    expect(byKey(state, 'india.gotra')?.group).toBe(groupForAttribute([indiaPack], 'india.gotra', 'special'));
  });

  it('keeps a special pack field special when the file stored it as normal', () => {
    // Another tool (or a hand edit) dropped _SENS: without a group the gotra would be shown as a plain attribute.
    const { state } = importGedcom(gedcom(`1 _ATTR Kashyap\n2 TYPE india.gotra`), opts());
    valid(state);
    const a = byKey(state, 'india.gotra');
    expect(a?.sensitivity).toBe('normal');
    expect(a?.group).toBe('special');
  });

  it('lets the pack field decide over a group written in the file', () => {
    const { state } = importGedcom(gedcom(`1 _ATTR Kashyap\n2 TYPE india.gotra\n2 _GROUP attributes`), opts());
    expect(byKey(state, 'india.gotra')?.group).toBe('special');
  });

  it('uses only the packs it is given', () => {
    const { state } = importGedcom(gedcom(`1 _ATTR Kashyap\n2 TYPE india.gotra`), { ...opts(), packs: [] });
    valid(state);
    expect(byKey(state, 'india.gotra')?.group).toBeUndefined();
  });
});

describe('GEDCOM keeps Attribute.group through a round trip', () => {
  it('writes the group and reads it back for keys no pack defines', () => {
    const s = richTree();
    (s.attributes.a3 as Attribute).group = 'notes';
    (s.attributes.a1 as Attribute).group = 'special';
    const text = exportGedcom(s, { version: '7.0', now: NOW });
    expect(text).toContain('_GROUP notes');
    const { state } = importGedcom(text, opts());
    valid(state);
    expect(byKey(state, 'custom.height-cm')?.group).toBe('notes');
    expect(byKey(state, 'india.gotra')?.group).toBe('special');
    expect(byKey(state, 'custom.vegetarian')?.group).toBeUndefined();
  });

  it('stores a group it does not know as special, and says so', () => {
    const { state, report } = importGedcom(gedcom(`1 _ATTR 160\n2 TYPE custom.height-cm\n2 _GROUP media`), opts());
    valid(state);
    expect(byKey(state, 'custom.height-cm')?.group).toBe('special');
    expect(report.warnings.some((w) => w.includes('privacy group'))).toBe(true);
  });
});

describe('JSON backup', () => {
  it('keeps Attribute.group as stored', () => {
    const s = richTree();
    (s.attributes.a3 as Attribute).group = 'notes';
    const back = importJson(exportJson(s, NOW));
    expect(back.attributes.a3?.group).toBe('notes');
    expect(back.attributes.a1?.group).toBe('special');
    expect(back.attributes.a4?.group).toBeUndefined();
  });
});

describe('legacy import', () => {
  it('stores contact details without a pack group (no pack field names them)', () => {
    const data: LegacyData = {
      main: [{ row: 2, person: 'P1', personFull: 'Asha Kale', parent: '', tooltip: 'asha@example.org', spouse: '', spouseFull: '' }],
      images: [],
      links: [],
      gdrives: [],
      warnings: [],
    };
    const { state } = importLegacy(data, { ...opts(), variant: 'india/mr' });
    valid(state);
    const contact = byKey(state, 'contact.email');
    expect(contact).toBeDefined();
    expect(contact?.group).toBeUndefined();
  });
});
