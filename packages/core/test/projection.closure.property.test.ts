/**
 * Projection closure: for random trees and random ops that applyOp accepts, for every member
 * viewer, when opAffectsVisibility(op) is false, applying projectOp(op, after, viewer, today,
 * before) (or nothing, when it returns null) to projectState(before, viewer, today) with the
 * op's apply context succeeds and yields exactly projectState(after, viewer, today).
 *
 * This is what lets a sync server send cheap projected ops instead of snapshots: the client's
 * copy stays equal to its projection. Ops are built by the model generators (model-gen.ts).
 */
import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { OpError, applyOp, opAffectsVisibility, projectOp, projectState, type OpBody, type TreeState, type UserId } from '../src/index';
import { NOW, OWNER, TODAY, apply, base, deepFreeze, person, put, withMember } from './helpers';
import { TABLE, commandBody } from './model-gen';

/** The model table, weighted towards the edits that must stay cheap (deletes, patches, places, suggestions). */
const CLOSURE_TABLE: string[] = [
  ...TABLE,
  ...Array<string>(4).fill('delete'),
  ...Array<string>(3).fill('patch'),
  ...Array<string>(3).fill('putEvent'),
  ...Array<string>(2).fill('putPlace'),
  'putAttribute',
  'putNote',
  'putMedia',
  'putTie',
  'reorder',
  ...Array<string>(2).fill('suggestionCreate'),
  'suggestionDecide',
  ...Array<string>(5).fill('suggestAhead'),
  ...Array<string>(3).fill('createAhead'),
  ...Array<string>(2).fill('batch'),
  ...Array<string>(2).fill('settings'),
  // Claims that start and end (revoked, member removed): later edits run with formerly claimed people.
  ...Array<string>(2).fill('claimCycle'),
  'claimDecide',
  'memberRemove',
];

/** Members of every role, two of them with claimed people, so 'self' and role audiences all occur. */
function start(): TreeState {
  let s = apply(
    base(),
    put('person', person('pa', { sex: 'female' })),
    put('person', person('pb', { sex: 'male' })),
    put('person', person('pc', { living: 'deceased' })),
  );
  s = withMember(s, 'u-admin', 'admin');
  s = withMember(s, 'u-ed', 'editor');
  s = withMember(s, 'u-con', 'contributor', 'pa');
  s = withMember(s, 'u-view', 'viewer', 'pb');
  return deepFreeze(s);
}

function tryApply(s: TreeState, body: OpBody, now: number): ReturnType<typeof applyOp> | null {
  try {
    return applyOp(s, body, { actor: OWNER, now });
  } catch (e) {
    if (!(e instanceof OpError)) throw e;
    return null;
  }
}

const checked = new Map<string, number>();
/** createAhead ops that re-sent a reviewer's redacted suggestion (the case suggestAhead sets up). */
let reannounced = 0;
const viewersOf = (s: TreeState): UserId[] =>
  Object.values(s.members)
    .filter((m) => m.removedAt === undefined)
    .map((m) => m.userId)
    .sort();

function checkClosure(kind: string, body: OpBody, before: TreeState, after: TreeState, now: number): void {
  for (const viewer of viewersOf(before)) {
    const mine = projectState(before, viewer, TODAY);
    const projected = projectOp(body, after, viewer, TODAY, before);
    let got = mine;
    if (projected) {
      try {
        got = applyOp(mine, projected, { actor: OWNER, now }).state;
      } catch (e) {
        throw new Error(`${viewer} cannot apply ${JSON.stringify(projected)}\n  for ${kind} ${JSON.stringify(body)}: ${(e as Error).message}`);
      }
      checked.set(kind, (checked.get(kind) ?? 0) + 1);
      if (kind === 'createAhead' && JSON.stringify(projected).includes('"governance.restore"')) reannounced++;
    }
    expect(got, `${viewer}: ${kind} ${JSON.stringify(body)}\n  projected as ${JSON.stringify(projected)}`).toEqual(projectState(after, viewer, TODAY));
  }
}

function runSequence(cmds: Array<{ k: number; seed: number }>): void {
  let s = start();
  let lastInverse: OpBody[] = [];
  cmds.forEach((c, step) => {
    const now = NOW + (step + 1) * 1000;
    const { kind, body } = commandBody(s, step, now, c, lastInverse, tryApply, CLOSURE_TABLE);
    if (!body) return;
    deepFreeze(body);
    const result = tryApply(s, body, now);
    if (!result) return;
    const next = deepFreeze(result.state);
    if (!opAffectsVisibility(body)) checkClosure(kind, body, s, next, now);
    s = next;
    lastInverse = result.inverse;
  });
}

const commands = fc.array(fc.record({ k: fc.nat(CLOSURE_TABLE.length - 1), seed: fc.integer() }), { minLength: 10, maxLength: 60, size: 'max' });

describe('projection closure', () => {
  // Found by the property below: the ranks were judged on the links left after the whole batch.
  it('a batch that reorders children and then removes one', () => {
    const link = (id: string, childId: string, siblingRank?: number) => put('parentLink', { id, childId, parentId: 'pc', kind: 'birth', ...(siblingRank ? { siblingRank } : {}) } as never);
    const s = deepFreeze(apply(start(), put('person', person('pd')), link('la', 'pa', 2), link('lb', 'pb', 1), link('ld', 'pd')));
    const reorder: OpBody = { type: 'siblings.reorder', parentId: 'pc', childIds: ['pa', 'pb', 'pd'] };
    const bodies: OpBody[] = ['la', 'lb', 'ld'].flatMap((id): OpBody[] => {
      const del: OpBody = { type: 'entity.delete', entity: 'parentLink', id };
      return [
        { type: 'batch', ops: [reorder, del] },
        { type: 'batch', ops: [del, { ...reorder, childIds: reorder.childIds.filter((c) => c !== `p${id[1]}`) }] },
        { type: 'batch', ops: [{ type: 'batch', ops: [reorder, del] }, { ...reorder, childIds: [] }] },
      ];
    });
    for (const body of bodies) {
      const r = applyOp(s, body, { actor: OWNER, now: NOW + 1 });
      expect(opAffectsVisibility(body)).toBe(false);
      checkClosure('batch', body, s, deepFreeze(r.state), NOW + 1);
    }
  });

  it('projectOp applied to the projected state gives the projection of the next state', () => {
    fc.assert(fc.property(commands, runSequence), { numRuns: Number(process.env.CLOSURE_RUNS ?? 150) });
  }, 180_000);

  afterAll(() => {
    if (process.env.MODEL_STATS) console.log(JSON.stringify([...checked].sort()), { reannounced });
    // The property must not hold vacuously: the edits it is about were projected and applied.
    for (const kind of ['delete', 'patch', 'putEvent', 'putName', 'putPlace', 'suggestionCreate', 'createAhead', 'batch']) {
      expect(checked.get(kind) ?? 0, `no projected ${kind} op was checked`).toBeGreaterThan(0);
    }
    expect(reannounced, 'no suggestion was re-sent because a record it names was created').toBeGreaterThan(0);
  });
});
