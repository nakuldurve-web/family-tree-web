import { describe, expect, it } from 'vitest';
import { DEFAULT_PRIVACY, FIELD_GROUPS, emptyTree, newId, validateState } from '../src/index';

describe('DEFAULT_PRIVACY', () => {
  it('living adults: members except contact (admins) and special (self)', () => {
    for (const g of FIELD_GROUPS) {
      const expected = g === 'contact' ? 'admins' : g === 'special' ? 'self' : 'members';
      expect(DEFAULT_PRIVACY.livingAdult[g]).toBe(expected);
    }
  });
  it('minors: names and relationships members, special self, else admins', () => {
    for (const g of FIELD_GROUPS) {
      const expected = g === 'names' || g === 'relationships' ? 'members' : g === 'special' ? 'self' : 'admins';
      expect(DEFAULT_PRIVACY.minor[g]).toBe(expected);
    }
  });
  it('deceased: members except contact and special (admins)', () => {
    for (const g of FIELD_GROUPS) {
      expect(DEFAULT_PRIVACY.deceased[g]).toBe(g === 'contact' || g === 'special' ? 'admins' : 'members');
    }
  });
  it('is frozen', () => {
    expect(Object.isFrozen(DEFAULT_PRIVACY)).toBe(true);
    expect(Object.isFrozen(DEFAULT_PRIVACY.livingAdult)).toBe(true);
  });
});

describe('newId', () => {
  it('returns distinct UUIDs', () => {
    const a = newId();
    const b = newId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
});

describe('emptyTree', () => {
  it('has defaults, one owner, and is valid', () => {
    const t = emptyTree({ name: 'Joshi family' }, 'u1', 123, 'Asha');
    expect(t.settings).toEqual({
      name: 'Joshi family',
      packs: [],
      defaultVariant: '',
      privacy: DEFAULT_PRIVACY,
      minorAge: 18,
      createdAt: 123,
    });
    expect(t.settings.privacy).not.toBe(DEFAULT_PRIVACY);
    expect(t.members).toEqual({ u1: { userId: 'u1', role: 'owner', joinedAt: 123, displayName: 'Asha' } });
    expect(Object.keys(t.persons)).toHaveLength(0);
    expect(validateState(t)).toEqual([]);
  });
  it('keeps supplied settings and omits the display name when absent', () => {
    const t = emptyTree({ name: 'X', packs: ['india'], defaultVariant: 'india/mr', minorAge: 16 }, 'u1', 5);
    expect(t.settings.packs).toEqual(['india']);
    expect(t.settings.defaultVariant).toBe('india/mr');
    expect(t.settings.minorAge).toBe(16);
    expect(t.members.u1).toEqual({ userId: 'u1', role: 'owner', joinedAt: 5 });
  });
});
