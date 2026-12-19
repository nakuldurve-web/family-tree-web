/**
 * Persistence round trip: a stream of ops goes through an engine over a
 * recording store; a second engine is rebuilt from nothing but what the store
 * received, and must hold the same state, seq and outcomes, and behave the same
 * for undo, resends and catch-up.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { type Op, type OpBody, type UserId } from '@ft/core';
import { MemoryTreeStore, TreeEngine, type Outcome } from '../src/index';
import {
  CONTRIB,
  EDITOR,
  FakeClient,
  NOW,
  OWNER,
  TODAY,
  converged,
  harness,
  initialTree,
  jsonEqual,
  op,
  patchPerson,
  putName,
  putNote,
  putPerson,
  uuidGen,
} from './helpers';

const bodies: Array<[UserId, OpBody]> = [
  [OWNER, putPerson('p3')],
  [EDITOR, putName('n3', 'p3', 'Kiran')],
  [CONTRIB, patchPerson('p1', { sex: 'other' })], // suggested
  [OWNER, { type: 'entity.delete', entity: 'name', id: 'n2' }],
  [OWNER, { type: 'settings.patch', patch: { name: 'Renamed' } }],
  [EDITOR, putPerson('p1')], // rejected: already exists
  [OWNER, { type: 'member.patch', userId: CONTRIB, patch: { role: 'editor' } }],
  [CONTRIB, putNote('no1', 'p3', 'hello', CONTRIB)],
  [OWNER, { type: 'person.merge', keepId: 'p2', mergeId: 'p3' }],
];

/** An engine rebuilt from `store`, writing to a store of its own (so probes never change `store`). */
function rebuild(store: MemoryTreeStore, window = 1000): TreeEngine {
  return new TreeEngine({
    ...store.engineOptions(window),
    store: new MemoryTreeStore(store.state(), store.seq),
    today: () => TODAY,
    now: () => NOW + 10_000_000,
    newId: uuidGen(0x5eed),
  });
}

describe('persistence round trip', () => {
  it('rebuilds the same state, seq and outcomes from what the store received', () => {
    const h = harness();
    const sent: Op[] = [];
    const outcomes: Outcome[] = [];
    for (const [actor, body] of bodies) {
      const o = op(body, actor);
      sent.push(o);
      outcomes.push(h.engine.submit(o));
    }
    expect(outcomes.map((o) => o.kind)).toEqual(['applied', 'applied', 'suggested', 'applied', 'applied', 'rejected', 'applied', 'applied', 'applied']);
    const rebuilt = rebuild(h.store);
    expect(rebuilt.seq).toBe(h.engine.seq);
    expect(jsonEqual(rebuilt.state, h.engine.state)).toBe(true);
    // The store's records are copies (JSON), never the engine's own objects.
    expect(rebuilt.state).not.toBe(h.engine.state);
    for (const [i, o] of sent.entries()) {
      expect(rebuilt.outcome(o.opId)).toEqual(outcomes[i]);
      // A resend after the rebuild gets the original answer and changes nothing.
      expect(rebuilt.submit(o)).toEqual(outcomes[i]);
    }
    expect(rebuilt.seq).toBe(h.engine.seq);
  });

  it('undoes the same way before and after a rebuild', () => {
    const h = harness();
    const sent = bodies.map(([actor, body]) => op(body, actor));
    for (const o of sent) h.engine.submit(o);
    const rebuilt = rebuild(h.store);
    const undoIds = uuidGen(0x77);
    // The same sequence of undos on the original and on the rebuilt engine: same verdicts, same state.
    const seqA: Outcome[] = [];
    const seqB: Outcome[] = [];
    for (const [i, o] of [...sent.entries()].reverse()) {
      const id = undoIds();
      seqA.push(h.engine.undo({ opId: o.opId, undoOpId: id, requester: bodies[i]![0] }));
      seqB.push(rebuilt.undo({ opId: o.opId, undoOpId: id, requester: bodies[i]![0] }));
    }
    expect(seqB).toEqual(seqA);
    expect(seqA.some((o) => o.kind === 'applied')).toBe(true);
    expect(jsonEqual(rebuilt.state, h.engine.state)).toBe(true);
  });

  it('keeps undo answers across a rebuild: a resent undo gets its first outcome', () => {
    const h = harness();
    const target = op(patchPerson('p1', { sex: 'other' }));
    h.engine.submit(target);
    const u = uuidGen(0x99)();
    expect(h.engine.undo({ opId: target.opId, undoOpId: u, requester: OWNER })).toEqual({ kind: 'applied', seq: 2 });
    const rebuilt = rebuild(h.store);
    expect(rebuilt.undo({ opId: target.opId, undoOpId: u, requester: OWNER })).toEqual({ kind: 'applied', seq: 2 });
    expect(rebuilt.seq).toBe(2);
    // History limited to the last commit: the undo itself can still be undone (redo), the target cannot.
    const small = rebuild(h.store, 1);
    expect(small.undo({ opId: u, undoOpId: uuidGen(0x98)(), requester: OWNER })).toMatchObject({ kind: 'applied' });
    expect(rebuild(h.store, 1).undo({ opId: target.opId, undoOpId: uuidGen(0x97)(), requester: OWNER })).toMatchObject({ kind: 'rejected', code: 'not-found' });
  });

  it('catches clients up across a rebuild from the stored history', () => {
    const h = harness();
    const e = new FakeClient(h.engine, EDITOR);
    e.hello();
    for (const [actor, body] of bodies.slice(0, 4)) h.engine.submit(op(body, actor));
    expect(converged(h.engine, e)).toBe(true);
    e.conn.close();
    for (const [actor, body] of bodies.slice(4, 6)) h.engine.submit(op(body, actor));
    const rebuilt = rebuild(h.store);
    const back = new FakeClient(rebuilt, EDITOR, undefined, e);
    back.hello();
    expect(back.take().map((m) => m.t)).toEqual(['welcome', 'ops']);
    expect(converged(rebuilt, back)).toBe(true);
    expect(back.problems).toEqual([]);
  });

  it('holds for random op streams (property)', () => {
    const actors = [OWNER, EDITOR, CONTRIB] as const;
    const leaf = fc.oneof(
      fc.record({ k: fc.constant('put' as const), id: fc.constantFrom('p3', 'p4', 'p5') }),
      fc.record({ k: fc.constant('patch' as const), id: fc.constantFrom('p1', 'p2', 'p3'), sex: fc.constantFrom('male', 'female', 'other') }),
      fc.record({ k: fc.constant('name' as const), id: fc.constantFrom('n3', 'n4'), pid: fc.constantFrom('p1', 'p3', 'p4') }),
      fc.record({ k: fc.constant('del' as const), entity: fc.constantFrom('person', 'name'), id: fc.constantFrom('p3', 'n1', 'n3') }),
      fc.record({ k: fc.constant('settings' as const), name: fc.constantFrom('A', 'B') }),
      fc.record({ k: fc.constant('undo' as const), pick: fc.nat() }),
    );
    fc.assert(
      fc.property(fc.array(fc.record({ who: fc.constantFrom(...actors), cmd: leaf }), { maxLength: 25 }), fc.integer({ min: 1, max: 30 }), (cmds, window) => {
        const h = harness({ limits: { historyWindow: window } });
        const ids: Array<[string, UserId]> = [];
        const undoIds = uuidGen(0x31);
        for (const { who, cmd } of cmds) {
          let body: OpBody;
          switch (cmd.k) {
            case 'put':
              body = putPerson(cmd.id);
              break;
            case 'patch':
              body = patchPerson(cmd.id, { sex: cmd.sex as 'male' });
              break;
            case 'name':
              body = putName(cmd.id, cmd.pid, 'Mira');
              break;
            case 'del':
              body = { type: 'entity.delete', entity: cmd.entity as 'person', id: cmd.id };
              break;
            case 'settings':
              body = { type: 'settings.patch', patch: { name: cmd.name } };
              break;
            case 'undo': {
              const target = ids[cmd.pick % Math.max(ids.length, 1)];
              if (target) {
                const u = undoIds();
                h.engine.undo({ opId: target[0], undoOpId: u, requester: who });
                ids.push([u, who]);
              }
              continue;
            }
          }
          const o = op(body, who);
          h.engine.submit(o);
          ids.push([o.opId, who]);
        }
        const rebuilt = new TreeEngine({
          ...h.store.engineOptions(window),
          store: new MemoryTreeStore(h.store.state(), h.store.seq),
          today: () => TODAY,
          now: () => h.clock.now,
          limits: { historyWindow: window },
        });
        expect(rebuilt.seq).toBe(h.engine.seq);
        expect(jsonEqual(rebuilt.state, h.engine.state)).toBe(true);
        for (const [id] of ids) expect(rebuilt.outcome(id)).toEqual(h.engine.outcome(id));
        // Same undo verdicts on both, for every id.
        const probe = uuidGen(0x41);
        for (const [id, who] of ids) {
          const u = probe();
          const a = h.engine.undo({ opId: id, undoOpId: u, requester: who });
          const b = rebuilt.undo({ opId: id, undoOpId: u, requester: who });
          expect(b).toEqual(a);
        }
        expect(jsonEqual(rebuilt.state, h.engine.state)).toBe(true);
      }),
      { numRuns: 60 },
    );
  });

  it('keeps a bounded outcome cache when the loader can look outcomes up, and still answers resends', () => {
    const h = harness({ limits: { outcomeCache: 2 } });
    const sent = [putPerson('p7'), putPerson('p8'), putPerson('p9'), putPerson('p1')].map((b) => op(b));
    const outcomes = sent.map((o) => h.engine.submit(o));
    expect(outcomes.map((o) => o.kind)).toEqual(['applied', 'applied', 'applied', 'rejected']);
    // The oldest outcomes left memory but come back from the store.
    for (const [i, o] of sent.entries()) expect(h.engine.submit(o)).toEqual(outcomes[i]);
    expect(h.engine.seq).toBe(3);
    // Without a loader nothing is evicted (memory is then the only copy).
    const plain = new TreeEngine({ state: initialTree(), seq: 0, limits: { outcomeCache: 1 } });
    const a = op(putPerson('p7'));
    const b = op(putPerson('p8'));
    plain.submit(a);
    plain.submit(b);
    expect(plain.outcome(a.opId)).toEqual({ kind: 'applied', seq: 1 });
  });

  it('rebuilds the state from records alone', () => {
    const store = new MemoryTreeStore(initialTree());
    expect(jsonEqual(store.state(), initialTree())).toBe(true);
    expect(store.seq).toBe(0);
  });
});
