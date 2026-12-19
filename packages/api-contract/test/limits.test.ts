/**
 * Item 5: @ft/core copies the wire limits into RECORD_LIMITS and reports
 * violations in validateState. The numbers must stay equal, and core and the
 * wire must accept and refuse the same values at every boundary.
 */
import { describe, expect, it } from 'vitest';
import { applyOp, emptyTree, RECORD_LIMITS, validateState, type OpBody, type TreeState } from '@ft/core';
import {
  MAX_ID,
  MAX_MILLIS,
  MAX_NAME,
  MAX_OP_DEPTH,
  MAX_STORAGE_KEY,
  MAX_STRING,
  MAX_TOKEN,
  MediaItemSchema,
  MediaUploadResponseSchema,
  MillisSchema,
  TreeStateSchema,
} from '../src/index';
import { media, NOW, OWNER, wire } from './fixtures';

describe('RECORD_LIMITS', () => {
  it('equal the wire limits', () => {
    expect(RECORD_LIMITS.id).toBe(MAX_ID);
    expect(RECORD_LIMITS.text).toBe(MAX_STRING);
    expect(RECORD_LIMITS.displayName).toBe(MAX_NAME);
    expect(RECORD_LIMITS.token).toBe(MAX_TOKEN);
    expect(RECORD_LIMITS.storageKey).toBe(MAX_STORAGE_KEY);
    expect(RECORD_LIMITS.millis).toBe(MAX_MILLIS);
    // The wire is deliberately looser: the projection of a suggestion approval re-wraps its ops two levels deeper.
    expect(RECORD_LIMITS.opDepth + 2).toBeLessThanOrEqual(MAX_OP_DEPTH);
  });

  it('are all compared here (a new core limit fails this test until it is)', () => {
    expect(Object.keys(RECORD_LIMITS).sort()).toEqual(['displayName', 'id', 'millis', 'opDepth', 'storageKey', 'text', 'token']);
  });

  it('are the bounds the wire schemas apply', () => {
    expect(MillisSchema.safeParse(MAX_MILLIS).success).toBe(true);
    expect(MillisSchema.safeParse(MAX_MILLIS + 1).success).toBe(false);
    expect(MediaItemSchema.safeParse({ ...media, storageKey: 'k'.repeat(MAX_STORAGE_KEY) }).success).toBe(true);
    expect(MediaItemSchema.safeParse({ ...media, storageKey: 'k'.repeat(MAX_STORAGE_KEY + 1) }).success).toBe(false);
    const upload = { mediaId: 'm1', uploadUrl: 'https://r2.example/put', storageKey: 'k'.repeat(MAX_STORAGE_KEY), expiresAt: NOW };
    expect(MediaUploadResponseSchema.safeParse(upload).success).toBe(true);
    expect(MediaUploadResponseSchema.safeParse({ ...upload, storageKey: 'k'.repeat(MAX_STORAGE_KEY + 1) }).success).toBe(false);
  });
});

/** A small state core finds valid: one record of each kind a limit applies to. */
function base(): TreeState {
  let s = emptyTree({ name: 'Limits' }, OWNER, NOW, 'Owner');
  const ops: OpBody[] = [
    { type: 'entity.put', entity: 'person', value: { id: 'p1', sex: 'female', living: 'living', createdBy: OWNER, createdAt: NOW } },
    { type: 'entity.put', entity: 'note', value: { id: 'no1', personId: 'p1', body: 'Hello', authorUserId: OWNER, createdAt: NOW } },
    { type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'p1', key: 'custom.x', value: 'v', sensitivity: 'normal' } },
    { type: 'entity.put', entity: 'media', value: { ...media, personIds: ['p1'] } },
    { type: 'member.put', member: { userId: 'u-1', role: 'viewer', displayName: 'Ann', joinedAt: NOW } },
  ];
  for (const b of ops) s = applyOp(s, b, { actor: OWNER, now: NOW }).state;
  return s;
}

type Mutation = (s: TreeState, n: number) => void;

const BOUNDARIES: [string, number, Mutation][] = [
  ['free text (note body)', MAX_STRING, (s, n) => (s.notes.no1!.body = 'x'.repeat(n))],
  ['display name (member)', MAX_NAME, (s, n) => (s.members['u-1']!.displayName = 'x'.repeat(n))],
  ['display name (tree)', MAX_NAME, (s, n) => (s.settings.name = 'x'.repeat(n))],
  ['token (attribute key)', MAX_TOKEN, (s, n) => (s.attributes.a1!.key = `custom.${'x'.repeat(n - 7)}`)],
  ['storage key', MAX_STORAGE_KEY, (s, n) => (s.media.m1!.storageKey = 'k'.repeat(n))],
  ['millis', MAX_MILLIS, (s, n) => (s.persons.p1!.createdAt = n)],
  ['byte size (safe integer)', Number.MAX_SAFE_INTEGER, (s, n) => (s.media.m1!.bytes = n)],
  [
    'id',
    MAX_ID,
    (s, n) => {
      const id = 'n'.repeat(n);
      const { no1, ...rest } = s.notes;
      s.notes = { ...rest, [id]: { ...no1!, id } };
    },
  ],
];

describe('core validateState and the wire agree at every limit', () => {
  it('the base state is valid on both sides', () => {
    expect(validateState(base())).toEqual([]);
    expect(TreeStateSchema.safeParse(wire(base())).success).toBe(true);
  });

  it.each(BOUNDARIES)('%s: %d is valid on both sides, one more on neither', (_what, limit, mutate) => {
    const at = base();
    mutate(at, limit);
    expect(validateState(at)).toEqual([]);
    expect(TreeStateSchema.safeParse(wire(at)).success).toBe(true);
    const over = base();
    mutate(over, limit + 1);
    expect(validateState(over).length).toBeGreaterThan(0);
    expect(TreeStateSchema.safeParse(wire(over)).success).toBe(false);
  });
});
