/**
 * Hibernation: a Durable Object may be evicted while its WebSockets stay open.
 * On wake the engine is rebuilt from storage and each connection is restored
 * from its small metadata (the WebSocket attachment); syncing must go on as if
 * nothing happened.
 */
import { describe, expect, it } from 'vitest';
import { TreeEngine, type ConnectionMeta } from '../src/index';
import { CONTRIB, EDITOR, FakeClient, NOW, OWNER, TODAY, VIEWER, converged, harness, op, patchPerson, putName, putPerson, uuidGen } from './helpers';
import { MemoryTreeStore } from '../src/index';

function wake(store: MemoryTreeStore, today = () => TODAY): TreeEngine {
  return new TreeEngine({ ...store.engineOptions(1000), store, loader: store, today, now: () => NOW + 50_000_000, newId: uuidGen(0xbeef) });
}

describe('hibernation', () => {
  it('keeps metadata small and serialisable', () => {
    const h = harness();
    const c = new FakeClient(h.engine, EDITOR);
    expect(c.conn.meta).toEqual({ connId: c.conn.id, userId: EDITOR, protocol: 0, sentSeq: null });
    c.hello();
    h.engine.submit(op(putPerson('p9')));
    const meta = c.conn.meta;
    expect(meta).toEqual({ connId: c.conn.id, userId: EDITOR, clientId: `c-${EDITOR}`, protocol: 2, sentSeq: 1, day: '2026-12-19' });
    expect(c.lastMeta).toEqual(meta);
    expect(JSON.stringify(meta).length).toBeLessThan(2048);
    expect(JSON.parse(JSON.stringify(meta))).toEqual(meta);
  });

  it('restores connections on a rebuilt engine and keeps syncing them with projected ops', () => {
    const h = harness();
    const clients = [OWNER, EDITOR, CONTRIB, VIEWER].map((u) => new FakeClient(h.engine, u));
    for (const c of clients) c.hello();
    h.engine.submit(op(putPerson('p9')));
    h.engine.submit(op({ type: 'entity.delete', entity: 'name', id: 'n1' }));
    for (const c of clients) expect(converged(h.engine, c)).toBe(true);

    // Evicted: only the store and the connections' metadata survive.
    const engine = wake(h.store);
    const restored = clients.map((c) => c.rehydrate(engine));
    expect(engine.connectionCount).toBe(4);
    const before = engine.stats.snapshots;
    engine.submit(op(putName('n9', 'p9', 'Nina')));
    engine.submit(op(patchPerson('p2', { sex: 'other' })));
    for (const c of restored) {
      expect(converged(engine, c)).toBe(true);
      expect(c.problems).toEqual([]);
      expect(c.take().every((m) => m.t === 'ops')).toBe(true);
    }
    // No snapshot was needed: the restored shadows equal what the clients hold.
    expect(Object.values(engine.stats.snapshots).reduce((a, b) => a + b, 0)).toBe(Object.values(before).reduce((a, b) => a + b, 0));
    // A restored connection still sends ops.
    const owner = restored[0]!;
    const o = op(putPerson('p10'));
    owner.ops(o);
    expect(owner.result(o.opId)).toEqual({ t: 'ack', opId: o.opId, seq: 5 });
    for (const c of restored) expect(converged(engine, c)).toBe(true);
  });

  it('catches a restored connection up when its metadata lags the log', () => {
    const h = harness();
    const e = new FakeClient(h.engine, EDITOR);
    e.hello();
    h.engine.submit(op(putPerson('p9')));
    const stale: ConnectionMeta = { ...(e.lastMeta as ConnectionMeta) };
    const copy = { state: e.state, seq: e.seq, role: e.role };
    // The host failed to save the attachment after these two (and the client lost them on the wire).
    h.engine.submit(op(putPerson('p10')));
    h.engine.submit(op(putPerson('p11')));
    const engine = wake(h.store);
    const back = new FakeClient(engine, EDITOR, stale, copy);
    expect(back.seq).toBe(3);
    engine.submit(op(putPerson('p12')));
    expect(converged(engine, back)).toBe(true);
    expect(back.problems).toEqual([]);
  });

  it('sends a snapshot to a restored connection whose projection day has passed, if its projection changed', () => {
    // p5 turns 18 on 2026-12-20: an editor sees their birth event only from then on.
    const h = harness();
    h.engine.submit(op(putPerson('p5')));
    h.engine.submit(op({ type: 'entity.put', entity: 'event', value: { id: 'e5', personId: 'p5', type: 'birth', date: { parts: { calendar: 'gregorian', year: 2008, month: 12, day: 20 } } } }));
    const e = new FakeClient(h.engine, EDITOR);
    const v = new FakeClient(h.engine, OWNER);
    e.hello();
    v.hello();
    expect(e.state?.events.e5).toBeUndefined();
    let day = TODAY;
    const engine = wake(h.store, () => day);
    const re = e.rehydrate(engine);
    const rv = v.rehydrate(engine);
    day = { year: 2026, month: 12, day: 20 };
    expect(engine.refreshDay()).toBe(1);
    expect(re.take()).toEqual([{ t: 'snapshot', seq: 2, state: engine.projectedState(EDITOR) }]);
    expect(rv.take()).toEqual([]);
    expect(re.state?.events.e5).toBeDefined();
    expect(re.lastMeta?.day).toBe('2026-12-20');
    expect(converged(engine, re, day) && converged(engine, rv, day)).toBe(true);
    expect(engine.stats.snapshots.day).toBe(1);
  });

  it('refuses metadata for a user who is no longer a member', () => {
    const h = harness();
    const e = new FakeClient(h.engine, EDITOR);
    e.hello();
    const meta = e.lastMeta as ConnectionMeta;
    h.engine.submit(op({ type: 'member.remove', userId: EDITOR }));
    const engine = wake(h.store);
    const back = new FakeClient(engine, EDITOR, meta);
    engine.submit(op(putPerson('p9')));
    expect(back.closedByServer).toBe(true);
    expect(back.take()).toEqual([{ t: 'error', code: 'forbidden', message: expect.any(String) }]);
  });

  it('replaces a connection restored twice under the same id', () => {
    const h = harness();
    const c = new FakeClient(h.engine, OWNER);
    c.hello();
    const meta = c.lastMeta as ConnectionMeta;
    const engine = wake(h.store);
    const first = new FakeClient(engine, OWNER, meta, c);
    const second = new FakeClient(engine, OWNER, meta, c);
    expect(engine.connectionCount).toBe(1);
    expect(first.conn.closed).toBe(true);
    engine.submit(op(putPerson('p9')));
    expect(first.take()).toEqual([]);
    expect(converged(engine, second)).toBe(true);
  });

  it('restores a connection that had not said hello yet; it still has to', () => {
    const h = harness();
    const c = new FakeClient(h.engine, OWNER);
    const engine = wake(h.store);
    const back = new FakeClient(engine, OWNER, c.conn.meta);
    back.ops(op(putPerson('p9')));
    expect(back.take()).toEqual([{ t: 'error', code: 'hello-required', message: expect.any(String) }]);
  });
});
