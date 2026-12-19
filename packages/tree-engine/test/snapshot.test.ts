import { describe, expect, it } from 'vitest';
import { applyOps, projectState, type OpBody, type TreeState } from '@ft/core';
import { MAX_MESSAGE_BYTES, utf8ByteLength, type ServerMessage } from '@ft/api-contract';
import { ADMIN, EDITOR, FakeClient, NOW, OWNER, TODAY, converged, harness, initialTree, op, patchPerson, putNote, putPerson, type Harness } from './helpers';

/** initialTree() plus ~1.5 MB of notes (ASCII, so characters = bytes), optionally for admins only. */
function bigTree(audience?: 'admins'): TreeState {
  const notes: OpBody[] = Array.from({ length: 150 }, (_, i): OpBody => {
    const put = putNote(`big${i}`, i % 2 ? 'p1' : 'p2', `${i}:`.padEnd(10_000, 'x'));
    return audience && put.type === 'entity.put' ? ({ ...put, value: { ...put.value, audience } } as OpBody) : put;
  });
  return applyOps(initialTree(), notes, { actor: OWNER, now: NOW }).state;
}

function chunkRun(msgs: ServerMessage[]): Array<Extract<ServerMessage, { t: 'snapshot-chunk' }>> {
  return msgs.filter((m): m is Extract<ServerMessage, { t: 'snapshot-chunk' }> => m.t === 'snapshot-chunk');
}

describe('chunked snapshots', () => {
  let h: Harness;

  it('sends a projected tree over 1 MB as snapshot-chunk messages back to back, which assemble to projectState', () => {
    h = harness({ initial: bigTree() });
    const stateBytes = utf8ByteLength(JSON.stringify(projectState(h.engine.state, OWNER, TODAY)));
    expect(stateBytes).toBeGreaterThan(MAX_MESSAGE_BYTES);
    const c = new FakeClient(h.engine, OWNER);
    c.hello();
    const msgs = c.take();
    expect(msgs[0]).toMatchObject({ t: 'welcome' });
    const chunks = chunkRun(msgs);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    // Nothing else between the chunks, all with the same seq and count, indexes in order.
    expect(msgs.slice(1).map((m) => m.t)).toEqual(chunks.map(() => 'snapshot-chunk'));
    expect(chunks.map((m) => m.index)).toEqual(chunks.map((_, i) => i));
    expect(new Set(chunks.map((m) => `${m.seq}/${m.count}`)).size).toBe(1);
    expect(c.problems).toEqual([]);
    expect(converged(h.engine, c)).toBe(true);
    expect(h.engine.stats.chunkedSnapshots).toBe(1);
    expect(h.engine.stats.snapshotChunks).toBe(chunks.length);
  });

  it('sends a chunked snapshot after a visibility change, and ops before and after it still line up', () => {
    h = harness({ initial: bigTree() });
    const owner = new FakeClient(h.engine, OWNER);
    const admin = new FakeClient(h.engine, ADMIN);
    owner.hello();
    admin.hello();
    owner.ops(op(putPerson('p9')));
    owner.ops(op(patchPerson('p9', { privacy: { names: 'admins' } })));
    owner.ops(op(putPerson('p10')));
    for (const c of [owner, admin]) {
      expect(c.problems).toEqual([]);
      expect(converged(h.engine, c)).toBe(true);
    }
    expect(h.engine.stats.chunkedSnapshots).toBe(4); // two hellos, then the privacy patch for both
  });

  it('sends a small projection of a big tree as one snapshot message', () => {
    // The notes are for admins only: an editor's projection is small.
    h = harness({ initial: bigTree('admins') });
    expect(utf8ByteLength(JSON.stringify(projectState(h.engine.state, EDITOR, TODAY)))).toBeLessThan(MAX_MESSAGE_BYTES / 10);
    const e = new FakeClient(h.engine, EDITOR);
    const a = new FakeClient(h.engine, ADMIN);
    e.hello();
    a.hello();
    expect(e.take()[1]).toMatchObject({ t: 'snapshot' });
    expect(a.take()[1]).toMatchObject({ t: 'snapshot-chunk' });
    expect(converged(h.engine, e) && converged(h.engine, a)).toBe(true);
  });

  it("answers 'snapshot-too-large' and closes when the projected tree exceeds the snapshot limit", () => {
    h = harness({ limits: { maxSnapshotBytes: 1000 } });
    const c = new FakeClient(h.engine, OWNER);
    c.hello();
    expect(c.take()).toEqual([
      { t: 'welcome', seq: 0, role: 'owner', userId: OWNER },
      { t: 'error', code: 'snapshot-too-large', message: expect.any(String) },
    ]);
    expect(c.closedByServer).toBe(true);
  });
});
