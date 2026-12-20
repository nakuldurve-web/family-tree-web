import { describe, expect, it } from 'vitest';
import type { CommitProposal, GovernanceEvent, SnapshotInfo } from '../src/index';
import { ADMIN, CONTRIB, EDITOR, FakeClient, NOW, OWNER, VIEWER, harness, op, patchPerson, putPerson, uuidGen } from './helpers';

describe('policy hook', () => {
  it('sees every commit before it happens and can reject it with a code (e.g. a plan limit on editors)', () => {
    const seen: CommitProposal[] = [];
    const MAX_EDITORS = 2;
    const h = harness({
      hooks: {
        policy: (p) => {
          seen.push(p);
          const editors = Object.values(p.after.members).filter((m) => m.removedAt === undefined && m.role === 'editor').length;
          return editors > MAX_EDITORS ? { code: 'limit-exceeded', message: 'the free plan allows 2 editors' } : null;
        },
      },
    });
    const owner = new FakeClient(h.engine, OWNER);
    owner.hello();
    owner.take();
    const ok = op({ type: 'member.patch', userId: VIEWER, patch: { role: 'editor' } });
    owner.ops(ok);
    expect(owner.result(ok.opId)).toMatchObject({ t: 'ack' });
    const tooMany = op({ type: 'member.patch', userId: CONTRIB, patch: { role: 'editor' } });
    owner.ops(tooMany);
    expect(owner.result(tooMany.opId)).toEqual({ t: 'reject', opId: tooMany.opId, code: 'limit-exceeded', message: 'the free plan allows 2 editors' });
    expect(h.engine.state.members[CONTRIB]?.role).toBe('contributor');
    expect(h.store.outcomes.get(tooMany.opId)).toMatchObject({ outcome: { kind: 'rejected', code: 'limit-exceeded' } });
    expect(seen[0]).toMatchObject({ source: 'op', actor: OWNER, entry: { opId: ok.opId, seq: 1 } });
    expect(seen[0]?.changes).toEqual([
      { entity: 'member', id: VIEWER, value: expect.objectContaining({ role: 'editor' }), previous: expect.objectContaining({ role: 'viewer' }) },
    ]);
  });

  it('sees suggestions, undos and server ops with their source', () => {
    const sources: string[] = [];
    const h = harness({ hooks: { policy: (p) => void sources.push(p.source) } });
    const c = new FakeClient(h.engine, CONTRIB);
    const o = new FakeClient(h.engine, OWNER);
    c.hello();
    o.hello();
    c.ops(op(putPerson('p9', { createdBy: CONTRIB }), CONTRIB));
    const target = op(patchPerson('p1', { sex: 'other' }));
    o.ops(target);
    o.undo(target.opId, uuidGen(5)());
    h.engine.submitServerOp(putPerson('p10'), { actor: OWNER });
    expect(sources).toEqual(['suggestion', 'op', 'undo', 'server']);
  });

  it('can limit media bytes using the changed records', () => {
    const LIMIT = 1000;
    const h = harness({
      hooks: {
        policy: (p) => {
          const added = p.changes
            .filter((ch) => ch.entity === 'media' && ch.previous === null && ch.value !== null)
            .reduce((n, ch) => n + ((ch.value as { bytes: number }).bytes ?? 0), 0);
          return added > LIMIT ? { code: 'limit-exceeded', message: 'media quota' } : undefined;
        },
      },
    });
    const media = (id: string, bytes: number) =>
      op({ type: 'entity.put', entity: 'media', value: { id, kind: 'photo', storageKey: `k/${id}`, mime: 'image/jpeg', bytes, personIds: ['p1'], uploadedBy: OWNER, createdAt: NOW } });
    expect(h.engine.submit(media('m1', 500))).toMatchObject({ kind: 'applied' });
    expect(h.engine.submit(media('m2', 5000))).toMatchObject({ kind: 'rejected', code: 'limit-exceeded' });
  });

  it('treats an exception in the hook as an internal error and rejects the op', () => {
    const h = harness({
      hooks: {
        policy: () => {
          throw new Error('hook bug');
        },
      },
    });
    expect(h.engine.submit(op(putPerson('p9')))).toMatchObject({ kind: 'rejected', code: 'invalid' });
    expect(h.engine.internalErrors).toHaveLength(1);
    expect(h.engine.seq).toBe(0);
  });
});

describe('governance events', () => {
  it('reports member, role, claim and settings changes after the commit, and nothing for other ops', () => {
    const events: GovernanceEvent[] = [];
    const h = harness({ hooks: { onGovernanceChange: (e) => events.push(e) } });
    h.engine.submit(op(putPerson('p9')));
    expect(events).toEqual([]);
    h.engine.submit(op({ type: 'member.patch', userId: EDITOR, patch: { role: 'admin' } }));
    expect(events[0]).toMatchObject({ seq: 2, source: 'op', members: [{ entity: 'member', id: EDITOR, value: { role: 'admin' }, previous: { role: 'editor' } }], claims: [] });
    expect(h.store.seq).toBe(2); // already stored when the event fires
    h.engine.submit(op({ type: 'settings.patch', patch: { name: 'Renamed' } }));
    expect(events[1]?.settings).toMatchObject({ value: { name: 'Renamed' }, previous: { name: 'Test tree' } });
    // A claim request and its approval (which also points the member at the person).
    h.engine.submit(op({ type: 'claim.request', claim: { id: 'c1', personId: 'p9', userId: VIEWER, status: 'pending', requestedAt: NOW } }, VIEWER));
    expect(events[2]).toMatchObject({ claims: [{ id: 'c1', value: { status: 'pending' }, previous: null }], members: [] });
    h.engine.submit(op({ type: 'claim.decide', id: 'c1', status: 'approved' }, ADMIN));
    expect(events[3]).toMatchObject({ claims: [{ id: 'c1', value: { status: 'approved' } }], members: [{ id: VIEWER, value: { personId: 'p9' } }] });
    // A server op (an invite accepted) too.
    h.engine.submitServerOp({ type: 'member.put', member: { userId: 'u-new', role: 'viewer', joinedAt: NOW } }, { actor: OWNER });
    expect(events[4]).toMatchObject({ source: 'server', members: [{ id: 'u-new', previous: null }] });
    expect(events).toHaveLength(5);
  });

  it('keeps going when the event hook throws', () => {
    const h = harness({
      hooks: {
        onGovernanceChange: () => {
          throw new Error('mirror down');
        },
      },
    });
    expect(h.engine.submit(op({ type: 'member.remove', userId: VIEWER }))).toMatchObject({ kind: 'applied' });
    expect(h.engine.internalErrors).toHaveLength(1);
  });
});

describe('snapshot hook', () => {
  it('reports every snapshot with its reason', () => {
    const infos: SnapshotInfo[] = [];
    const h = harness({ hooks: { onSnapshot: (i) => infos.push(i) } });
    const e = new FakeClient(h.engine, EDITOR);
    e.hello();
    h.engine.submit(op(patchPerson('p1', { privacy: { names: 'admins' } })));
    expect(infos.map((i) => i.reason)).toEqual(['hello', 'visibility']);
    expect(infos[1]).toMatchObject({ connId: e.conn.id, userId: EDITOR, seq: 1, messages: 1, entry: { seq: 1 } });
  });
});
