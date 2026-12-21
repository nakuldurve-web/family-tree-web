/**
 * What the engine tells core's authorize besides the op: the projection day it uses itself
 * (so authorize and the projections a client receives agree on who is a minor), and, for an
 * undo of the requester's own op, that the body is a stored inverse taken from the log
 * (AuthorizeOptions.storedInverse), so an editor can take back their own deletion of a person
 * even though it also removed records hidden from them.
 *
 * All people are fictional.
 */
import { describe, expect, it } from 'vitest';
import type { OpBody } from '@ft/core';
import { ADMIN, EDITOR, FakeClient, OWNER, converged, harness, op, putPerson, uuidGen } from './helpers';

const undoIds = uuidGen(0xa17);

/** p3 with an admins-only note, an admins-only photo and a special attribute: none visible to the editor. */
function withHiddenRecords(): OpBody[] {
  return [
    putPerson('p3'),
    { type: 'entity.put', entity: 'note', value: { id: 'no-hidden', personId: 'p3', body: 'FictionalAdminsNote', authorUserId: OWNER, createdAt: 1, audience: 'admins' } },
    {
      type: 'entity.put',
      entity: 'media',
      value: { id: 'm-hidden', kind: 'photo', storageKey: 'k/m-hidden', mime: 'image/jpeg', bytes: 10, personIds: ['p3', 'p1'], uploadedBy: OWNER, createdAt: 1, audience: 'admins' },
    },
    { type: 'entity.put', entity: 'attribute', value: { id: 'a-hidden', personId: 'p3', key: 'india.gotra', value: 'FictionalGotra', sensitivity: 'special' } },
  ];
}

describe('undo of a person deletion by the editor who made it', () => {
  it('restores the person with the records hidden from the editor, and everyone converges', () => {
    const h = harness();
    for (const b of withHiddenRecords()) expect(h.engine.submit(op(b))).toMatchObject({ kind: 'applied' });
    const editor = new FakeClient(h.engine, EDITOR);
    editor.hello();
    const admin = new FakeClient(h.engine, ADMIN);
    admin.hello();
    expect(JSON.stringify(editor.state)).not.toContain('FictionalAdminsNote');
    const before = h.engine.state;
    const del = op({ type: 'entity.delete', entity: 'person', id: 'p3' }, EDITOR);
    editor.ops(del);
    expect(editor.result(del.opId)).toMatchObject({ t: 'ack' });
    expect(h.engine.state.notes['no-hidden']?.deletedAt).toBeDefined();
    const u = undoIds();
    editor.undo(del.opId, u);
    expect(editor.result(u)).toMatchObject({ t: 'ack' });
    for (const coll of ['persons', 'notes', 'attributes', 'media'] as const) expect(h.engine.state[coll]).toStrictEqual(before[coll]);
    expect(JSON.stringify(editor.state)).not.toContain('FictionalAdminsNote');
    expect(converged(h.engine, editor)).toBe(true);
    expect(converged(h.engine, admin)).toBe(true);
    expect(editor.problems).toEqual([]);
  });

  it('does not extend the exception to the same bodies sent as ops by the editor', () => {
    const h = harness();
    for (const b of withHiddenRecords()) h.engine.submit(op(b));
    expect(h.engine.submit(op({ type: 'entity.delete', entity: 'person', id: 'p3' }, EDITOR))).toMatchObject({ kind: 'applied' });
    expect(h.engine.submit(op({ type: 'entity.restore', entity: 'attribute', id: 'a-hidden' }, EDITOR))).toMatchObject({ kind: 'rejected', code: 'forbidden' });
    expect(h.engine.submit(op({ type: 'entity.restore', entity: 'note', id: 'no-hidden' }, EDITOR))).toMatchObject({ kind: 'rejected', code: 'forbidden' });
  });

  it("lets an admin undo the editor's deletion as before", () => {
    const h = harness();
    for (const b of withHiddenRecords()) h.engine.submit(op(b));
    const del = op({ type: 'entity.delete', entity: 'person', id: 'p3' }, EDITOR);
    h.engine.submit(del);
    expect(h.engine.undo({ opId: del.opId, undoOpId: undoIds(), requester: ADMIN })).toMatchObject({ kind: 'applied' });
    expect(h.engine.state.attributes['a-hidden']?.deletedAt).toBeUndefined();
  });
});

describe('the day authorize judges on', () => {
  it("is the engine's projection day, not the host's real date", () => {
    // On the engine's day (2010) p3 is 15, a minor; on the real date they are an adult.
    const h = harness();
    h.clock.day = { year: 2010, month: 6, day: 1 };
    h.engine.submit(op(putPerson('p3')));
    h.engine.submit(op({ type: 'entity.put', entity: 'event', value: { id: 'e-b3', personId: 'p3', type: 'birth', date: { parts: { calendar: 'gregorian', year: 1995, month: 1, day: 1 } } } }));
    const privacy = op({ type: 'entity.patch', entity: 'person', id: 'p3', patch: { privacy: { names: 'members' } } }, EDITOR);
    expect(h.engine.submit(privacy)).toMatchObject({ kind: 'rejected', code: 'forbidden' });
    h.clock.day = { year: 2026, month: 6, day: 1 };
    const later = op({ type: 'entity.patch', entity: 'person', id: 'p3', patch: { privacy: { names: 'members' } } }, EDITOR);
    expect(h.engine.submit(later)).toMatchObject({ kind: 'applied' });
  });
});

describe('governance.restore only from the log', () => {
  it('an admin undoes a member removal (its stored inverse), but cannot send the same body, or a forged one, as an op', () => {
    const h = harness();
    const admin = new FakeClient(h.engine, ADMIN);
    admin.hello();
    admin.take();
    const before = h.engine.state;
    const remove = op({ type: 'member.remove', userId: EDITOR }, ADMIN);
    admin.ops(remove);
    expect(admin.result(remove.opId)).toMatchObject({ t: 'ack' });
    const removed = h.engine.state.members[EDITOR];
    expect(removed?.removedAt).toBeDefined();
    // The same body the undo would apply, sent by the client, is refused.
    const asOp = op({ type: 'governance.restore', members: [before.members[EDITOR]!] } as OpBody, ADMIN);
    admin.ops(asOp);
    expect(admin.result(asOp.opId)).toMatchObject({ t: 'reject', code: 'forbidden' });
    // So is handing oneself a role or someone's node.
    const forged = op({ type: 'governance.restore', members: [{ ...before.members[ADMIN]!, role: 'owner' }] } as OpBody, ADMIN);
    admin.ops(forged);
    expect(admin.result(forged.opId)).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(h.engine.submit(op({ type: 'governance.restore', members: [before.members[EDITOR]!] } as OpBody, OWNER))).toMatchObject({ kind: 'rejected', code: 'forbidden' });
    // The undo goes through.
    const u = undoIds();
    admin.undo(remove.opId, u);
    expect(admin.result(u)).toMatchObject({ t: 'ack' });
    expect(h.engine.state.members[EDITOR]).toEqual(before.members[EDITOR]);
    expect(converged(h.engine, admin)).toBe(true);
  });
});
