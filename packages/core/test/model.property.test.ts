/**
 * Model-based property test: random op sequences against a growing tree.
 *
 * Each command carries a seed that is interpreted against the current state to build an op
 * that is usually valid (ids are picked from existing records). For every op that applies:
 *   (a) validateState(next) is empty,
 *   (b) applying the returned inverse yields the previous state (modulo inactive tombstones of
 *       records the op created, see withoutNewRecords), and re-applying the inverse of that
 *       undo yields `next` again,
 *   (c) inputs are deep-frozen, so any mutation of the previous state or the body throws,
 *   (d) every inverse survives a JSON round trip unchanged in effect.
 * Ops that are rejected must throw OpError (never another exception).
 */
import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { OpError, applyOp, applyOps, projectOp, projectState, validateState, type OpBody, type TreeState } from '../src/index';
import { NOW, OWNER, TODAY, base, deepFreeze, withoutNewRecords } from './helpers';
import { TABLE, commandBody } from './model-gen';

const stats = new Map<string, { ok: number; rejected: number }>();
function tally(kind: string, ok: boolean): void {
  const e = stats.get(kind) ?? { ok: 0, rejected: 0 };
  if (ok) e.ok++;
  else e.rejected++;
  stats.set(kind, e);
}

const rejections = new Map<string, number>();
function tryApply(s: TreeState, body: OpBody, now: number): ReturnType<typeof applyOp> | null {
  try {
    return applyOp(s, body, { actor: OWNER, now });
  } catch (e) {
    if (!(e instanceof OpError)) throw e;
    const key = `${body.type}: ${e.code}: ${e.message.replace(/\b[a-z]+\d+(\.5)?\b/g, '#')}`;
    rejections.set(key, (rejections.get(key) ?? 0) + 1);
    return null;
  }
}

function runSequence(cmds: Array<{ k: number; seed: number }>): void {
  let s = deepFreeze(base());
  let lastInverse: OpBody[] = [];
  cmds.forEach((c, step) => {
    const now = NOW + (step + 1) * 1000;
    const { kind, body } = commandBody(s, step, now, c, lastInverse, tryApply);
    if (!body) return;
    deepFreeze(body);
    const prev = s;
    const result = tryApply(prev, body, now);
    tally(kind, result !== null);
    if (!result) return;

    const next = deepFreeze(result.state);
    expect(validateState(next), `${kind}: ${JSON.stringify(body)}`).toEqual([]);
    if (body.type === 'member.remove') {
      // Removal releases the member's approved claims (their nodes can be claimed again).
      expect(Object.values(next.claims).some((c) => c.userId === body.userId && c.status === 'approved')).toBe(false);
      expect(Object.values(next.persons).some((p) => p.claimedBy === body.userId)).toBe(false);
    }

    deepFreeze(result.inverse);
    const undo = applyOps(next, result.inverse, { actor: OWNER, now: now + 1 });
    deepFreeze(undo.state);
    expect(withoutNewRecords(undo.state, prev), `undo of ${kind}: ${JSON.stringify(body)}`).toStrictEqual(prev);
    expect(validateState(undo.state)).toEqual([]);

    const redo = applyOps(undo.state, deepFreeze(undo.inverse), { actor: OWNER, now: now + 2 });
    expect(redo.state, `redo of ${kind}: ${JSON.stringify(body)}`).toStrictEqual(next);

    // Inverses travel as JSON (undo stacks are persisted, ops are sent over the wire): they must
    // not rely on undefined values or other things JSON drops.
    const undoViaJson = applyOps(next, JSON.parse(JSON.stringify(result.inverse)) as OpBody[], { actor: OWNER, now: now + 1 });
    expect(undoViaJson.state, `JSON round trip of the inverse of ${kind}: ${JSON.stringify(body)}`).toStrictEqual(undo.state);
    const redoViaJson = applyOps(undo.state, JSON.parse(JSON.stringify(undo.inverse)) as OpBody[], { actor: OWNER, now: now + 2 });
    expect(redoViaJson.state, `JSON round trip of the inverse of the undo of ${kind}`).toStrictEqual(redo.state);

    // Projection must cope with every reachable state and op (smoke check; leaks are covered by
    // privacy.property.test.ts).
    const viewers = Object.keys(next.members).sort();
    const viewer = viewers[step % viewers.length] as string;
    expect(() => JSON.stringify(projectState(next, viewer, TODAY))).not.toThrow();
    expect(() => JSON.stringify(projectOp(body, next, viewer, TODAY))).not.toThrow();

    s = next;
    lastInverse = result.inverse;
  });
}

// size 'max' makes lengths uniform up to maxLength (the default biases towards ~10 commands).
const commands = fc.array(fc.record({ k: fc.nat(TABLE.length - 1), seed: fc.integer() }), { minLength: 10, maxLength: 80, size: 'max' });

describe('model-based op sequences', () => {
  it('invariants hold, inverses restore the previous state, inputs are never mutated', () => {
    fc.assert(fc.property(commands, runSequence), { numRuns: Number(process.env.MODEL_RUNS ?? 400) });
  }, 120_000);

  afterAll(() => {
    if (process.env.MODEL_STATS) console.log(JSON.stringify([...stats]), [...rejections].sort((a, b) => b[1] - a[1]).slice(0, 25));
    // Guard against a generator that silently stops producing valid ops for some kind.
    for (const kind of new Set(TABLE)) {
      expect(stats.get(kind)?.ok ?? 0, `no successful ${kind} op was generated`).toBeGreaterThan(0);
    }
  });
});
