import { describe, expect, it } from 'vitest';
import { parseHlc, type Op, type OpBody, type SeqOp } from '@ft/core';
import {
  ADMIN,
  CONTRIB,
  EDITOR,
  FakeClient,
  OWNER,
  VIEWER,
  converged,
  harness,
  op,
  patchPerson,
  putPerson,
  uuidGen,
  type Harness,
} from './helpers';

const undoIds = uuidGen(0x0d0);

function online(h: Harness, ...users: string[]): FakeClient[] {
  return users.map((u) => {
    const c = new FakeClient(h.engine, u);
    c.hello();
    c.take();
    return c;
  });
}

describe('server-side undo', () => {
  it('replays the stored inverse as a new op by the requester, broadcast to everyone before the ack', () => {
    const h = harness();
    const [owner, editor] = online(h, OWNER, EDITOR) as [FakeClient, FakeClient];
    const target = op(patchPerson('p1', { sex: 'other' }));
    owner.ops(target);
    owner.take();
    editor.take();
    const u = undoIds();
    h.clock.now += 5000;
    owner.undo(target.opId, u);
    const msgs = owner.take();
    expect(msgs).toEqual([
      { t: 'ops', ops: [expect.objectContaining({ type: 'entity.patch', id: 'p1', patch: { sex: 'male' }, opId: u, actor: OWNER, seq: 2 })] },
      { t: 'ack', opId: u, seq: 2 },
    ]);
    expect(editor.take()).toEqual([{ t: 'ops', ops: [expect.objectContaining({ opId: u, seq: 2 })] }]);
    const entry = h.store.log()[1] as SeqOp;
    expect(parseHlc(entry.hlc)).toMatchObject({ time: h.clock.now, node: 'server' });
    expect(h.engine.state.persons.p1?.sex).toBe('male');
    expect(h.engine.outcome(u)).toEqual({ kind: 'applied', seq: 2 });
    expect(h.store.outcomes.get(u)).toEqual({ actor: OWNER, outcome: { kind: 'applied', seq: 2 }, undoOf: target.opId });
    expect(converged(h.engine, owner) && converged(h.engine, editor)).toBe(true);
  });

  it('wraps a multi-body inverse in one batch', () => {
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    const target = op({ type: 'batch', ops: [patchPerson('p1', { sex: 'other' }), patchPerson('p2', { living: 'deceased' })] });
    owner.ops(target);
    const u = undoIds();
    owner.undo(target.opId, u);
    expect(h.store.log()[1]).toMatchObject({ type: 'batch', opId: u, ops: [{ id: 'p2' }, { id: 'p1' }] });
    expect(h.engine.state.persons.p2?.living).toBe('living');
  });

  it('deduplicates on undoOpId and refuses an undoOpId used by another request', () => {
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    const target = op(patchPerson('p1', { sex: 'other' }));
    owner.ops(target);
    const u = undoIds();
    owner.undo(target.opId, u);
    owner.take();
    owner.undo(target.opId, u);
    expect(owner.take()).toEqual([{ t: 'ack', opId: u, seq: 2 }]);
    // The same undoOpId for another op, or as an op id, is a conflict.
    const other = op(putPerson('p9'));
    owner.ops(other);
    owner.take();
    owner.undo(other.opId, u);
    expect(owner.take()).toEqual([{ t: 'reject', opId: u, code: 'conflict', message: expect.any(String) }]);
    owner.ops({ ...op(putPerson('p10')), opId: u } as Op);
    expect(owner.take()).toEqual([{ t: 'reject', opId: u, code: 'conflict', message: expect.any(String) }]);
    // An op id reused as an undoOpId too.
    owner.undo(target.opId, other.opId);
    expect(owner.take()).toEqual([{ t: 'reject', opId: other.opId, code: 'conflict', message: expect.any(String) }]);
    expect(h.engine.seq).toBe(3);
  });

  it("answers 'not-found' for an op that changed nothing, instead of logging empty undos again and again", () => {
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    const empty = op({ type: 'batch', ops: [] });
    owner.ops(empty);
    expect(h.engine.seq).toBe(1);
    owner.take();
    const [u1, u2] = [undoIds(), undoIds()];
    owner.undo(empty.opId, u1);
    owner.undo(empty.opId, u2);
    expect(owner.take()).toEqual([
      { t: 'reject', opId: u1, code: 'not-found', message: expect.stringMatching(/nothing/) },
      { t: 'reject', opId: u2, code: 'not-found', message: expect.stringMatching(/nothing/) },
    ]);
    expect(h.engine.seq).toBe(1);
  });

  it("answers 'not-found' for unknown and rejected ops and for ops outside the history window", () => {
    const h = harness({ limits: { historyWindow: 2 } });
    const [owner] = online(h, OWNER) as [FakeClient];
    const unknown = undoIds();
    const u1 = undoIds();
    owner.undo(unknown, u1);
    expect(owner.take()).toEqual([{ t: 'reject', opId: u1, code: 'not-found', message: expect.any(String) }]);
    const bad = op(putPerson('p1'));
    owner.ops(bad);
    const u2 = undoIds();
    owner.undo(bad.opId, u2);
    expect(owner.result(u2)).toMatchObject({ t: 'reject', code: 'not-found' });
    const old = op(putPerson('p9'));
    owner.ops(old, op(putPerson('p10')), op(putPerson('p11')));
    const u3 = undoIds();
    owner.undo(old.opId, u3);
    expect(owner.result(u3)).toMatchObject({ t: 'reject', code: 'not-found' });
    // The rejection is final for that undoOpId.
    expect(h.store.outcomes.get(u3)).toMatchObject({ actor: OWNER, undoOf: old.opId, outcome: { kind: 'rejected', code: 'not-found' } });
  });

  it('lets only the actor or an admin/owner undo', () => {
    const h = harness();
    const [owner, editor, admin] = online(h, OWNER, EDITOR, ADMIN) as [FakeClient, FakeClient, FakeClient];
    const target = op(patchPerson('p1', { sex: 'other' }));
    owner.ops(target);
    const u = undoIds();
    editor.undo(target.opId, u);
    expect(editor.result(u)).toMatchObject({ t: 'reject', code: 'forbidden' });
    const byEditor = op(patchPerson('p2', { sex: 'other' }), EDITOR);
    editor.ops(byEditor);
    const ua = undoIds();
    admin.undo(byEditor.opId, ua);
    expect(admin.result(ua)).toEqual({ t: 'ack', opId: ua, seq: 3 });
    expect(h.store.log()[2]).toMatchObject({ actor: ADMIN });
  });

  it('runs authorize on the inverse now: a demoted editor can no longer undo their edit, and an undo is never a suggestion', () => {
    const h = harness();
    const [owner, editor] = online(h, OWNER, EDITOR) as [FakeClient, FakeClient];
    const del = op({ type: 'entity.delete', entity: 'name', id: 'n1' }, EDITOR);
    editor.ops(del);
    owner.ops(op({ type: 'member.patch', userId: EDITOR, patch: { role: 'contributor' } }));
    const fresh = new FakeClient(h.engine, EDITOR);
    fresh.hello();
    const u = undoIds();
    fresh.undo(del.opId, u);
    expect(fresh.result(u)).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(h.engine.state.names.n1?.deletedAt).toBeDefined();
  });

  it("answers 'undo-conflict' when a later op touched a record the inverse touches, and on a second undo", () => {
    const h = harness();
    const [owner, editor] = online(h, OWNER, EDITOR) as [FakeClient, FakeClient];
    const first = op(patchPerson('p1', { sex: 'other' }));
    owner.ops(first);
    editor.ops(op(patchPerson('p2', { sex: 'other' }), EDITOR)); // unrelated record: no conflict
    const settingsA = op({ type: 'settings.patch', patch: { name: 'A' } });
    owner.ops(settingsA);
    editor.ops(op(patchPerson('p1', { placeholder: true }), EDITOR));
    const u1 = undoIds();
    owner.undo(first.opId, u1);
    expect(owner.result(u1)).toMatchObject({ t: 'reject', code: 'undo-conflict' });
    owner.ops(op({ type: 'settings.patch', patch: { name: 'B' } }));
    const u2 = undoIds();
    owner.undo(settingsA.opId, u2);
    expect(owner.result(u2)).toMatchObject({ t: 'reject', code: 'undo-conflict' });

    const lone = op(putPerson('p9'));
    owner.ops(lone);
    const u3 = undoIds();
    owner.undo(lone.opId, u3);
    expect(owner.result(u3)).toMatchObject({ t: 'ack' });
    const u4 = undoIds();
    owner.undo(lone.opId, u4);
    expect(owner.result(u4)).toMatchObject({ t: 'reject', code: 'undo-conflict' });
  });

  it('redoes an op by undoing its undo', () => {
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    const target = op(patchPerson('p1', { sex: 'other' }));
    owner.ops(target);
    const u = undoIds();
    owner.undo(target.opId, u);
    expect(h.engine.state.persons.p1?.sex).toBe('male');
    const redo = undoIds();
    owner.undo(u, redo);
    expect(owner.result(redo)).toMatchObject({ t: 'ack', seq: 3 });
    expect(h.engine.state.persons.p1?.sex).toBe('other');
    expect(converged(h.engine, owner)).toBe(true);
  });

  it("undoes a contributor's suggested op by withdrawing the suggestion", () => {
    const h = harness();
    const [contrib, editor] = online(h, CONTRIB, EDITOR) as [FakeClient, FakeClient];
    const o = op(putPerson('p9', { createdBy: CONTRIB }), CONTRIB);
    contrib.ops(o);
    const suggested = contrib.result(o.opId);
    expect(suggested).toMatchObject({ t: 'suggested' });
    const sid = suggested && suggested.t === 'suggested' ? suggested.suggestionId : '';
    const ue = undoIds();
    editor.undo(o.opId, ue);
    expect(editor.result(ue)).toMatchObject({ t: 'reject', code: 'forbidden' });
    const u = undoIds();
    contrib.undo(o.opId, u);
    expect(contrib.result(u)).toMatchObject({ t: 'ack', seq: 2 });
    expect(h.engine.state.suggestions[sid]?.status).toBe('withdrawn');
    expect(h.store.log()[1]).toMatchObject({ type: 'suggestion.decide', id: sid, status: 'withdrawn', actor: CONTRIB });
  });

  it("trusts the server's own governance.restore inverse: an editor can undo their approval", () => {
    const h = harness();
    const [contrib, editor] = online(h, CONTRIB, EDITOR) as [FakeClient, FakeClient];
    const o = op(patchPerson('p2', { sex: 'other' }), CONTRIB);
    contrib.ops(o);
    const sid = (contrib.result(o.opId) as { suggestionId: string }).suggestionId;
    const approve = op({ type: 'suggestion.decide', id: sid, status: 'approved' }, EDITOR);
    editor.ops(approve);
    expect(h.engine.state.persons.p2?.sex).toBe('other');
    // The same restore sent by the editor as an op is refused...
    const restore = op({ type: 'governance.restore', suggestions: [{ ...h.engine.state.suggestions[sid]!, status: 'pending' }] } as never, EDITOR);
    expect(h.engine.submit(restore)).toMatchObject({ kind: 'rejected', code: 'forbidden' });
    // ...but undoing the approval replays the stored inverse.
    const u = undoIds();
    editor.undo(approve.opId, u);
    expect(editor.result(u)).toMatchObject({ t: 'ack' });
    expect(h.engine.state.suggestions[sid]?.status).toBe('pending');
    expect(h.engine.state.persons.p2?.sex).toBe('female');
    expect(converged(h.engine, editor) && converged(h.engine, contrib)).toBe(true);
  });

  it('lets the editor who merged undo the merge (authorize allows their own unmerge)', () => {
    const h = harness();
    const [editor] = online(h, EDITOR) as [FakeClient];
    editor.ops(op(putPerson('p3', { createdBy: EDITOR }), EDITOR), op(putPerson('p4', { createdBy: EDITOR }), EDITOR));
    const merge = op({ type: 'person.merge', keepId: 'p3', mergeId: 'p4' }, EDITOR);
    editor.ops(merge);
    expect(h.engine.state.persons.p4?.deletedAt).toBeDefined();
    const u = undoIds();
    editor.undo(merge.opId, u);
    expect(editor.result(u)).toMatchObject({ t: 'ack' });
    expect(h.engine.state.persons.p4?.deletedAt).toBeUndefined();
  });

  it('does not let an editor undo a merge once one of the merged people became protected (a minor) since', () => {
    // Core no longer lets an editor merge a minor or a guarded person at all (a person with
    // guardians counts as a minor), so the protection here arises after the merge: a birth event
    // makes the kept person a minor. The event is a new record, nothing the merge touched, so
    // there is no undo-conflict; the unmerge itself now needs an admin.
    const h = harness();
    h.engine.submit(op(putPerson('p3')));
    h.engine.submit(op(putPerson('p4')));
    const [editor] = online(h, EDITOR) as [FakeClient];
    const guarded = op(putPerson('p5', { managedBy: ['p3'] }));
    h.engine.submit(guarded);
    expect(h.engine.submit(op({ type: 'person.merge', keepId: 'p4', mergeId: 'p5' }, EDITOR))).toMatchObject({ kind: 'rejected', code: 'forbidden' });
    const merge = op({ type: 'person.merge', keepId: 'p3', mergeId: 'p4' }, EDITOR);
    editor.ops(merge);
    expect(editor.result(merge.opId)).toMatchObject({ t: 'ack' });
    expect(h.engine.state.persons.p4?.deletedAt).toBeDefined();
    const birth = { type: 'entity.put', entity: 'event', value: { id: 'e-b3', personId: 'p3', type: 'birth', date: { parts: { calendar: 'gregorian', year: 2015 } } } } as OpBody;
    expect(h.engine.submit(op(birth))).toMatchObject({ kind: 'applied' });
    const u = undoIds();
    editor.undo(merge.opId, u);
    expect(editor.result(u)).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(h.engine.state.persons.p4?.deletedAt).toBeDefined();
    expect(h.engine.undo({ opId: merge.opId, undoOpId: undoIds(), requester: ADMIN })).toMatchObject({ kind: 'applied' });
    expect(h.engine.state.persons.p4?.deletedAt).toBeUndefined();
  });

  it('never lets a demoted owner take ownership back by undoing the transfer', () => {
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    const transfer = op({
      type: 'batch',
      ops: [
        { type: 'member.patch', userId: ADMIN, patch: { role: 'owner' } },
        { type: 'member.patch', userId: OWNER, patch: { role: 'admin' } },
      ],
    });
    owner.ops(transfer);
    expect(h.engine.state.members[OWNER]?.role).toBe('admin');
    const again = new FakeClient(h.engine, OWNER);
    again.hello();
    const u = undoIds();
    again.undo(transfer.opId, u);
    expect(again.result(u)).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(h.engine.state.members[ADMIN]?.role).toBe('owner');
    // The new owner may undo it.
    const newOwner = new FakeClient(h.engine, ADMIN);
    newOwner.hello();
    const u2 = undoIds();
    newOwner.undo(transfer.opId, u2);
    expect(newOwner.result(u2)).toMatchObject({ t: 'ack' });
    expect(h.engine.state.members[OWNER]?.role).toBe('owner');
  });

  it('is available without a connection, and refuses viewers', () => {
    const h = harness();
    const target = op(patchPerson('p1', { sex: 'other' }));
    h.engine.submit(target);
    expect(h.engine.undo({ opId: target.opId, undoOpId: undoIds(), requester: VIEWER })).toMatchObject({ kind: 'rejected', code: 'forbidden' });
    expect(h.engine.undo({ opId: target.opId, undoOpId: undoIds(), requester: OWNER })).toEqual({ kind: 'applied', seq: 2 });
  });
});
