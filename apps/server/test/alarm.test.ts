/**
 * The TreeDO alarm: the daily projection refresh (minors come of age), the
 * nightly JSON backup to R2 (last 30 kept), and rescheduling. Fictional data.
 */
import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { freezeTime, restoreTime, signIn } from './helpers';
import { BACKUPS_KEPT } from '../src/tree/backup';
import { RawSocket, addMember, createTree, engineOf, inside, serverOp, stubOf } from './tree-helpers';

afterEach(() => restoreTime());

const DAY = 24 * 3600_000;

async function keys(prefix: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA.list({ prefix, cursor });
    out.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out.sort();
}

// Frozen dates lie in the future: an alarm whose time has passed on the real clock fires on its
// own (the runtime's alarm timer uses real time), which would race the alarms these tests run.
describe('alarm', () => {
  it('is scheduled for the next day when the tree is created, and always rescheduled', async () => {
    const t0 = freezeTime(Date.UTC(2032, 11, 19, 15, 0, 0));
    const owner = await signIn();
    const id = await createTree(owner);
    const alarm = (await inside(id, (d) => d.ctx.storage.getAlarm())) as number;
    const midnight = Date.UTC(2032, 11, 20);
    expect(alarm).toBeGreaterThanOrEqual(midnight);
    expect(alarm).toBeLessThan(midnight + 3600_000);
    expect(alarm).toBeGreaterThan(t0);

    freezeTime(alarm + 1000);
    expect(await runDurableObjectAlarm(stubOf(id))).toBe(true);
    const next = (await inside(id, (d) => d.ctx.storage.getAlarm())) as number;
    expect(next).toBeGreaterThanOrEqual(Date.UTC(2032, 11, 21));
    expect(next).toBeLessThan(Date.UTC(2032, 11, 21) + 3600_000);
  });

  it('writes a nightly JSON backup of the whole tree to R2 and keeps the last 30', async () => {
    freezeTime(Date.UTC(2032, 11, 19, 12));
    const owner = await signIn();
    const id = await createTree(owner);
    const other = await createTree(owner);
    await serverOp(id, owner.user.id, { type: 'entity.put', entity: 'person', value: { id: 'p1', sex: 'female', living: 'living', createdBy: owner.user.id, createdAt: Date.now() } });
    // Older backups: 35 days' worth, plus another tree's.
    for (let i = 1; i <= 35; i++) await env.MEDIA.put(`backups/${id}/${new Date(Date.UTC(2032, 10, i)).toISOString().slice(0, 10)}.json`, '{}');
    await env.MEDIA.put(`backups/${other}/2026-01-01.json`, '{}');

    freezeTime(Date.UTC(2032, 11, 20, 1, 30)); // after the alarm's jitter (under an hour past midnight)
    await runDurableObjectAlarm(stubOf(id));
    const kept = await keys(`backups/${id}/`);
    expect(kept).toHaveLength(BACKUPS_KEPT);
    expect(BACKUPS_KEPT).toBe(30);
    expect(kept.at(-1)).toBe(`backups/${id}/2032-12-20.json`);
    expect(kept[0]).toBe(`backups/${id}/2032-11-07.json`); // the oldest six are gone
    expect(await keys(`backups/${other}/`)).toEqual([`backups/${other}/2026-01-01.json`]);

    const obj = await env.MEDIA.get(`backups/${id}/2032-12-20.json`);
    expect(obj?.httpMetadata?.contentType).toBe('application/json');
    const backup = (await obj?.json()) as { format: string; version: number; treeId: string; seq: number; takenAt: number; state: unknown };
    const state = await engineOf(id, (e) => ({ seq: e.seq, state: e.state }));
    expect(backup).toMatchObject({ format: 'ft-tree-backup', version: 2, treeId: id, seq: state.seq, takenAt: Date.UTC(2032, 11, 20, 1, 30) });
    expect(backup.state).toEqual(JSON.parse(JSON.stringify(state.state)));
  });

  it('refreshes projections when the day changes (a minor comes of age)', async () => {
    freezeTime(Date.UTC(2032, 11, 19, 20));
    const owner = await signIn();
    const editor = await signIn();
    const id = await createTree(owner);
    await addMember(id, editor, 'editor');
    await serverOp(id, owner.user.id, {
      type: 'batch',
      ops: [
        { type: 'entity.put', entity: 'person', value: { id: 'p5', sex: 'female', living: 'living', createdBy: owner.user.id, createdAt: Date.now() } },
        { type: 'entity.put', entity: 'event', value: { id: 'e5', personId: 'p5', type: 'birth', date: { parts: { calendar: 'gregorian', year: 2014, month: 12, day: 20 } } } },
      ],
    });
    const sock = await RawSocket.open(id, editor);
    const first = await sock.hello();
    expect(first.state?.persons.p5).toBeDefined();
    expect(first.state?.events.e5).toBeUndefined(); // a minor's dates: admins only

    freezeTime(Date.UTC(2032, 11, 20, 1, 5));
    await runDurableObjectAlarm(stubOf(id));
    const snap = await sock.next((m) => m.t === 'snapshot');
    expect(snap).toMatchObject({ t: 'snapshot', seq: first.seq });
    expect((snap as { state: { events: Record<string, unknown> } }).state.events.e5).toBeDefined();
    expect(await engineOf(id, (e) => e.stats.snapshots.day)).toBe(1);
    sock.close();
  });
});
