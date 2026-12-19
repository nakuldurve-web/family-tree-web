/**
 * Untrusted input never crashes the public entry points: applyOp/applyOps throw only OpError,
 * authorize/projectOp/validateState return a value for any JSON-like body or state.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { OpError, applyOp, applyOps, authorize, projectOp, projectState, validateState, type OpBody, type TreeState } from '../src/index';
import { OWNER, TODAY, deepFreeze, family, withMember } from './helpers';

const TYPES = [
  'entity.put', 'entity.patch', 'entity.delete', 'entity.restore', 'entity.forget', 'siblings.reorder', 'person.merge', 'person.unmerge',
  'settings.patch', 'member.put', 'member.patch', 'member.remove', 'claim.request', 'claim.decide', 'suggestion.create',
  'suggestion.decide', 'governance.restore', 'batch',
];
const KEYS = ['entity', 'id', 'value', 'patch', 'unset', 'at', 'hiddenOps', 'parentId', 'childIds', 'keepId', 'mergeId', 'restore', 'claims', 'members', 'founderIds', 'member', 'userId', 'claim', 'status', 'suggestion', 'comment', 'suggestions', 'persons', 'ops'];
const IDS = ['me', 'dad', 'mum', 'bro', 'gf', 'n-me', 'u-p', 'l-me-dad', OWNER, 'u-ed', 'nope'];

const leaf = fc.oneof(
  fc.constantFrom(...IDS, 'person', 'name', 'union', 'parentLink', 'approved', 'pending', 'owner', 'admin'),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
);
const { value } = fc.letrec((tie) => ({
  value: fc.oneof({ depthSize: 'small', withCrossShrink: true }, leaf, fc.array(tie('value'), { maxLength: 3 }), fc.dictionary(fc.constantFrom(...KEYS, 'personId', 'role', 'name'), tie('value'), { maxKeys: 4 })),
}));
const body = fc.record({ type: fc.constantFrom(...TYPES), extra: fc.dictionary(fc.constantFrom(...KEYS), value, { maxKeys: 5 }) }).map(
  ({ type, extra }) => ({ ...extra, type }) as unknown as OpBody,
);

function tree(): TreeState {
  let s = family();
  s = withMember(s, 'u-ed', 'editor');
  s = withMember(s, 'u-con', 'contributor', 'me');
  return deepFreeze(s);
}

describe('robustness against malformed input', () => {
  const s = tree();
  it('applyOp throws only OpError; authorize and projectOp never throw', () => {
    fc.assert(
      fc.property(body, (b) => {
        for (const actor of [OWNER, 'u-ed', 'u-con', 'stranger']) expect(() => authorize(s, actor, b)).not.toThrow();
        for (const viewer of [OWNER, 'u-ed', 'u-con']) expect(() => JSON.stringify(projectOp(b, s, viewer, TODAY))).not.toThrow();
        for (const run of [() => applyOp(s, b, { actor: OWNER, now: 1 }), () => applyOps(s, [b], { actor: OWNER, now: 1 })]) {
          try {
            run();
          } catch (e) {
            expect(e, String(e)).toBeInstanceOf(OpError);
          }
        }
      }),
      { numRuns: 3000 },
    );
  });

  it('validateState and projectState never throw on corrupted states', () => {
    const colls = ['persons', 'names', 'parentLinks', 'unions', 'events', 'attributes', 'members', 'claims', 'suggestions', 'settings'] as const;
    fc.assert(
      fc.property(fc.constantFrom(...colls), fc.constantFrom(...IDS), value, (coll, id, junk) => {
        const corrupt = { ...s, [coll]: coll === 'settings' ? junk : { ...(s[coll] as object), [id]: junk } } as unknown as TreeState;
        expect(() => validateState(corrupt)).not.toThrow();
        expect(() => JSON.stringify(projectState(corrupt, OWNER, TODAY))).not.toThrow();
      }),
      { numRuns: 2000 },
    );
  });
});
