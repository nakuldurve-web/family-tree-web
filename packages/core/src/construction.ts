import type { Audience, FieldGroup, Millis, PrivacyDefaults, TreeSettings, TreeState, UserId } from './model';

function table(base: Audience, overrides: Partial<Record<FieldGroup, Audience>>): Record<FieldGroup, Audience> {
  return {
    names: base,
    dates: base,
    places: base,
    contact: base,
    attributes: base,
    special: base,
    media: base,
    notes: base,
    relationships: base,
    ...overrides,
  };
}

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

/**
 * Tree-wide visibility defaults (frozen; copy before editing):
 * - living adults: everything members, contact admins, special-category self;
 * - minors: names and relationships members, special self, everything else admins;
 * - deceased: everything members, contact and special admins.
 */
export const DEFAULT_PRIVACY: PrivacyDefaults = deepFreeze({
  livingAdult: table('members', { contact: 'admins', special: 'self' }),
  minor: table('admins', { names: 'members', relationships: 'members', special: 'self' }),
  deceased: table('members', { contact: 'admins', special: 'admins' }),
});

export function clonePrivacy(p: PrivacyDefaults): PrivacyDefaults {
  return structuredClone(p);
}

/** A random UUID (v4) from the platform's Web Crypto. */
export function newId(): string {
  return globalThis.crypto.randomUUID();
}

/** A new, empty tree whose only member is the owner. */
export function emptyTree(
  settings: Partial<TreeSettings> & { name: string },
  owner: UserId,
  now: Millis,
  ownerName?: string,
): TreeState {
  // Explicit `undefined` values fall back to the defaults (spreading them would erase required keys).
  const s: TreeSettings = {
    ...settings,
    packs: settings.packs ?? [],
    defaultVariant: settings.defaultVariant ?? '',
    minorAge: settings.minorAge ?? 18,
    createdAt: settings.createdAt ?? now,
    privacy: settings.privacy ?? clonePrivacy(DEFAULT_PRIVACY),
  };
  for (const k of Object.keys(s) as Array<keyof TreeSettings>) if (s[k] === undefined) delete s[k];
  return {
    persons: {},
    names: {},
    parentLinks: {},
    unions: {},
    ties: {},
    events: {},
    attributes: {},
    places: {},
    media: {},
    notes: {},
    termOverrides: {},
    members: {
      [owner]: { userId: owner, role: 'owner', joinedAt: now, ...(ownerName !== undefined ? { displayName: ownerName } : {}) },
    },
    claims: {},
    suggestions: {},
    settings: s,
  };
}
