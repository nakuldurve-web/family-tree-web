/**
 * Projection cost: verification modes ('always' | 'sample' | 'never', with a
 * sample rate) and the per-(user, day) cache that lets several sockets of one
 * user share one projection per commit. Core is wrapped to count projectState /
 * projectOp calls and to simulate a closure gap (as in fallback.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Core from '@ft/core';
import { FakeClient, OWNER, EDITOR, VIEWER, converged, harness, op, patchPerson, putName } from './helpers';

const calls = { projectState: 0, projectOp: 0 };

vi.mock('@ft/core', async (importOriginal) => {
  const real = await importOriginal<typeof Core>();
  const projectOp: typeof real.projectOp = (body, after, viewer, today, before) => {
    calls.projectOp++;
    const id = body.type === 'entity.put' ? body.value.id : undefined;
    if (id === 'n-gap') return null;
    return real.projectOp(body, after, viewer, today, before);
  };
  const projectState: typeof real.projectState = (state, viewer, today) => {
    calls.projectState++;
    return real.projectState(state, viewer, today);
  };
  return { ...real, projectOp, projectState };
});

beforeEach(() => {
  calls.projectState = 0;
  calls.projectOp = 0;
});

function sockets(h: ReturnType<typeof harness>, users: string[]): FakeClient[] {
  return users.map((u) => {
    const c = new FakeClient(h.engine, u);
    c.hello();
    c.take();
    return c;
  });
}

describe('verification modes', () => {
  it("'always' checks every projected op and falls back to a snapshot on a gap", () => {
    const h = harness({ limits: { verifyProjection: 'always' } });
    const [editor] = sockets(h, [EDITOR]) as [FakeClient];
    h.engine.submit(op(putName('n-gap', 'p1', 'Mira')));
    expect(editor.take()[0]).toMatchObject({ t: 'snapshot', seq: 1 });
    expect(h.engine.stats.snapshots.mismatch).toBe(1);
    expect(converged(h.engine, editor)).toBe(true);
  });

  it("'never' sends projected ops unchecked", () => {
    const h = harness({ limits: { verifyProjection: 'never' } });
    const [editor] = sockets(h, [EDITOR]) as [FakeClient];
    calls.projectState = 0;
    h.engine.submit(op(putName('n-gap', 'p1', 'Mira')));
    expect(editor.take()).toEqual([{ t: 'ops', ops: [expect.objectContaining({ type: 'batch', ops: [], seq: 1 })] }]);
    expect(calls.projectState).toBe(0);
    expect(converged(h.engine, editor)).toBe(false);
  });

  it("'sample' checks a commit for a viewer when random() falls under the rate", () => {
    let r = 0.5;
    const h = harness({ limits: { verifyProjection: 'sample', verifySampleRate: 0.25 }, random: () => r });
    const [editor] = sockets(h, [EDITOR]) as [FakeClient];
    calls.projectState = 0;
    h.engine.submit(op(patchPerson('p1', { sex: 'other' })));
    expect(calls.projectState).toBe(0);
    r = 0.2;
    h.engine.submit(op(putName('n-gap', 'p1', 'Mira')));
    expect(editor.take().at(-1)).toMatchObject({ t: 'snapshot', seq: 2 });
    expect(converged(h.engine, editor)).toBe(true);
  });

  it("defaults to 'sample' at 5%", () => {
    let r = 0.06;
    const h = harness({ random: () => r });
    const [editor] = sockets(h, [EDITOR]) as [FakeClient];
    h.engine.submit(op(putName('n-gap', 'p1', 'Mira')));
    expect(editor.take().at(-1)).toMatchObject({ t: 'ops' });
    r = 0.04;
    h.engine.submit(op(putName('n-gap2', 'p1', 'Uma')));
    expect(h.engine.stats.snapshots.mismatch).toBe(1);
    expect(converged(h.engine, editor)).toBe(true);
  });

  it('keeps the boolean option: true is always, false is never; limits.verifyProjection wins', () => {
    const on = harness({ verifyProjection: true, random: () => 0.99 });
    const [a] = sockets(on, [EDITOR]) as [FakeClient];
    on.engine.submit(op(putName('n-gap', 'p1', 'Mira')));
    expect(a.take()[0]).toMatchObject({ t: 'snapshot' });
    const off = harness({ verifyProjection: false, random: () => 0 });
    const [b] = sockets(off, [EDITOR]) as [FakeClient];
    off.engine.submit(op(putName('n-gap', 'p1', 'Mira')));
    expect(b.take()[0]).toMatchObject({ t: 'ops' });
    const both = harness({ verifyProjection: false, limits: { verifyProjection: 'always' } });
    const [c] = sockets(both, [EDITOR]) as [FakeClient];
    both.engine.submit(op(putName('n-gap', 'p1', 'Mira')));
    expect(c.take()[0]).toMatchObject({ t: 'snapshot' });
  });

  it('validates the mode and the rate', () => {
    expect(() => harness({ limits: { verifyProjection: 'sometimes' as never } })).toThrow(RangeError);
    expect(() => harness({ limits: { verifySampleRate: 1.5 } })).toThrow(RangeError);
    expect(() => harness({ limits: { verifySampleRate: -0.1 } })).toThrow(RangeError);
    expect(() => harness({ limits: { verifySampleRate: Number.NaN } })).toThrow(RangeError);
  });
});

describe('shared projection per (user, day)', () => {
  it('projects and verifies once per user per commit, however many sockets the user has', () => {
    const h = harness({ limits: { verifyProjection: 'always' } });
    const clients = sockets(h, [EDITOR, EDITOR, EDITOR, EDITOR, OWNER]);
    calls.projectState = 0;
    calls.projectOp = 0;
    h.engine.submit(op(patchPerson('p1', { sex: 'other' })));
    expect(calls.projectOp).toBe(2);
    expect(calls.projectState).toBe(2);
    for (const c of clients) expect(converged(h.engine, c)).toBe(true);
    for (const c of clients) expect(c.problems).toEqual([]);
  });

  it('builds one snapshot per user for an op that changes visibility', () => {
    const h = harness();
    const clients = sockets(h, [VIEWER, VIEWER, VIEWER, EDITOR]);
    calls.projectState = 0;
    h.engine.submit(op(patchPerson('p2', { privacy: { names: 'admins' } })));
    expect(calls.projectState).toBe(2);
    for (const c of clients) expect(c.take()).toEqual([expect.objectContaining({ t: 'snapshot', seq: 1 })]);
    for (const c of clients) expect(converged(h.engine, c)).toBe(true);
  });

  it('shares the projection between hellos at the same head and day', () => {
    // Never sampled: an unverified projection is never reused for a snapshot.
    const h = harness({ random: () => 0.99 });
    sockets(h, [VIEWER]);
    calls.projectState = 0;
    sockets(h, [VIEWER, VIEWER]);
    expect(calls.projectState).toBe(0);
    h.engine.submit(op(patchPerson('p1', { sex: 'other' })));
    calls.projectState = 0;
    sockets(h, [VIEWER]);
    expect(calls.projectState).toBe(1);
  });

  it('a restored connection (no shadow yet) joins its group without extra projections of the old state', () => {
    const h = harness({ limits: { verifyProjection: 'never' } });
    const [a, b] = sockets(h, [EDITOR, EDITOR]) as [FakeClient, FakeClient];
    const restoredA = a.rehydrate(h.engine);
    const restoredB = b.rehydrate(h.engine);
    calls.projectState = 0;
    h.engine.submit(op(patchPerson('p1', { sex: 'other' })));
    // One projection of the state before the commit for both (their shadows were dropped).
    expect(calls.projectState).toBe(1);
    expect(converged(h.engine, restoredA) && converged(h.engine, restoredB)).toBe(true);
  });
});
