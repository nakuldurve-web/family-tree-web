/**
 * Projection depends on the calendar day (minors come of age). The engine
 * tracks the day each connection's copy was projected for.
 */
import { describe, expect, it } from 'vitest';
import { applyOps, type TreeState } from '@ft/core';
import { EDITOR, FakeClient, NOW, OWNER, TODAY, converged, harness, initialTree, op, patchPerson, putPerson } from './helpers';

const DAY2 = { year: 2026, month: 12, day: 20 };
const DAY3 = { year: 2026, month: 12, day: 21 };

/** p5 turns 18 on 2026-12-20: until then an editor may not see their birth event (minor defaults). */
function withMinor(): TreeState {
  return applyOps(
    initialTree(),
    [
      putPerson('p5'),
      { type: 'entity.put', entity: 'event', value: { id: 'e5', personId: 'p5', type: 'birth', date: { parts: { calendar: 'gregorian', year: 2008, month: 12, day: 20 } } } },
    ],
    { actor: OWNER, now: NOW },
  ).state;
}

describe('day changes', () => {
  it('refreshDay sends a snapshot only to connections whose projection changed', () => {
    const h = harness({ initial: withMinor() });
    const e = new FakeClient(h.engine, EDITOR);
    const o = new FakeClient(h.engine, OWNER);
    e.hello();
    o.hello();
    e.take();
    o.take();
    expect(e.state?.events.e5).toBeUndefined();
    expect(h.engine.refreshDay()).toBe(0);
    h.clock.day = DAY2;
    expect(h.engine.refreshDay()).toBe(1);
    expect(e.take()).toEqual([{ t: 'snapshot', seq: 0, state: h.engine.projectedState(EDITOR) }]);
    expect(o.take()).toEqual([]);
    expect(converged(h.engine, e, DAY2) && converged(h.engine, o, DAY2)).toBe(true);
    expect(h.engine.stats.snapshots.day).toBe(1);
    expect(h.engine.refreshDay()).toBe(0);
  });

  it('notices a new day at the next commit when refreshDay was not called', () => {
    const h = harness({ initial: withMinor() });
    const e = new FakeClient(h.engine, EDITOR);
    const o = new FakeClient(h.engine, OWNER);
    e.hello();
    o.hello();
    h.clock.day = DAY2;
    h.engine.submit(op(patchPerson('p1', { sex: 'other' })));
    expect(converged(h.engine, e, DAY2) && converged(h.engine, o, DAY2)).toBe(true);
    expect(h.engine.stats.snapshots.day).toBe(1); // the editor's projection changed; the owner's did not
    expect(h.engine.stats.snapshots.mismatch).toBe(0);
    expect(e.problems).toEqual([]);
  });

  it('does not catch a client up from a projection made for another day', () => {
    const h = harness({ initial: withMinor() });
    const e = new FakeClient(h.engine, EDITOR);
    e.hello();
    e.conn.close();
    h.engine.submit(op(patchPerson('p1', { sex: 'other' })));
    h.clock.day = DAY2;
    const back = new FakeClient(h.engine, EDITOR, undefined, e);
    back.hello();
    expect(back.take()[1]).toMatchObject({ t: 'snapshot', seq: 1 });
    expect(converged(h.engine, back, DAY2)).toBe(true);

    // Entries that became the head on the client's day catch up with ops.
    h.engine.submit(op(putPerson('p9')));
    back.conn.close();
    h.engine.submit(op(putPerson('p10')));
    const again = new FakeClient(h.engine, EDITOR, undefined, back);
    again.hello();
    expect(again.take().map((m) => m.t)).toEqual(['welcome', 'ops']);
    expect(converged(h.engine, again, DAY2)).toBe(true);

    // On a later day too, when the viewer's projection of that entry is the same on both days
    // (minors only ever come of age, so it was the same on every day in between).
    again.conn.close();
    h.clock.day = DAY3;
    const later = new FakeClient(h.engine, EDITOR, undefined, again);
    later.hello();
    expect(later.take().map((m) => m.t)).toEqual(['welcome']);
    expect(converged(h.engine, later, DAY3)).toBe(true);
    expect(later.problems).toEqual([]);
  });

  it('uses the injected day for projectedState', () => {
    const h = harness({ initial: withMinor() });
    expect(h.engine.projectedState(EDITOR).events.e5).toBeUndefined();
    h.clock.day = DAY2;
    expect(h.engine.projectedState(EDITOR).events.e5).toBeDefined();
    expect(TODAY.day).toBe(19);
  });
});
