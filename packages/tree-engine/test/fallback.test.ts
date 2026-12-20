/**
 * The shadow check is the engine's safety net for closure gaps in core's projectOp (none is
 * known now). A simulated gap: projectOp is wrapped so that two marked puts project wrongly,
 * one to nothing (the viewer's copy would miss the record) and one to an op that does not
 * apply. With verification each viewer gets a snapshot instead; without it, the wrong op goes out.
 */
import { describe, expect, it, vi } from 'vitest';
import type * as Core from '@ft/core';
import { FakeClient, OWNER, EDITOR, converged, harness, op, putName } from './helpers';

vi.mock('@ft/core', async (importOriginal) => {
  const real = await importOriginal<typeof Core>();
  const projectOp: typeof real.projectOp = (body, after, viewer, today, before) => {
    const id = body.type === 'entity.put' ? body.value.id : undefined;
    if (id === 'n-gap') return null;
    if (id === 'n-bad') return { type: 'entity.delete', entity: 'name', id: 'n-missing' };
    return real.projectOp(body, after, viewer, today, before);
  };
  return { ...real, projectOp };
});

describe('shadow check (simulated closure gap)', () => {
  it('sends a snapshot when the projected op would not reproduce the projection', () => {
    // Verification on every commit is now opt-in ('always'); the default samples.
    const { engine } = harness({ limits: { verifyProjection: 'always' } });
    const owner = new FakeClient(engine, OWNER);
    const editor = new FakeClient(engine, EDITOR);
    owner.hello();
    editor.hello();
    owner.take();
    editor.take();
    owner.ops(op(putName('n-gap', 'p1', 'Mira')));
    expect(owner.take()[0]).toMatchObject({ t: 'snapshot', seq: 1 });
    expect(editor.take()[0]).toMatchObject({ t: 'snapshot', seq: 1 });
    expect(engine.stats.snapshots.mismatch).toBe(2);
    owner.ops(op(putName('n-bad', 'p1', 'Uma')));
    expect(owner.take()[0]).toMatchObject({ t: 'snapshot', seq: 2 });
    expect(engine.stats.snapshots['apply-failed']).toBe(2);
    expect(converged(engine, owner) && converged(engine, editor)).toBe(true);
    expect([...owner.problems, ...editor.problems]).toEqual([]);
  });

  it('without verification sends the projected op as is, and the viewer diverges', () => {
    const { engine } = harness({ verifyProjection: false });
    const editor = new FakeClient(engine, EDITOR);
    editor.hello();
    editor.take();
    engine.submit(op(putName('n-gap', 'p1', 'Mira')));
    expect(editor.take()).toEqual([{ t: 'ops', ops: [expect.objectContaining({ type: 'batch', ops: [], seq: 1 })] }]);
    expect(engine.stats.snapshots.mismatch).toBe(0);
    expect(converged(engine, editor)).toBe(false);
  });
});
