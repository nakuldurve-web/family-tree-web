/**
 * Per-viewer projection on the wire: a value only admins may see (a living
 * adult's contact attribute, DEFAULT_PRIVACY.livingAdult.contact = 'admins')
 * appears in no frame a viewer receives, whether it arrives in a snapshot, a
 * live op, a catch-up after reconnecting, or a chunked snapshot of a tree over
 * 1 MB. Every value here is fictional.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OpBody } from '@ft/core';
import { MAX_MESSAGE_BYTES } from '@ft/api-contract';
import { MemoryStorage } from '@ft/sync';
import { jsonEqual } from '@ft/sync/testing';
import { signIn } from './helpers';
import { WAIT, addMember, createTree, frameBytes, headSeq, liveClient, projectedFor, settled } from './tree-helpers';

// One attribute per key and person: each secret gets its own "contact.*" key.
const contact = (id: string, personId: string, value: string): OpBody => ({
  type: 'entity.put',
  entity: 'attribute',
  value: { id, personId, key: `contact.phone-${id}`, value, sensitivity: 'normal' },
});

function notes(prefix: string, personId: string, author: string, count: number): OpBody {
  const body = 'Fictional family story. '.repeat(375); // 9,000 characters
  return {
    type: 'batch',
    ops: Array.from({ length: count }, (_, i) => ({
      type: 'entity.put' as const,
      entity: 'note' as const,
      value: { id: `${prefix}-${i}`, personId, body, authorUserId: author, createdAt: Date.now() },
    })),
  };
}

const kinds = (frames: string[]): string[] => frames.map((f) => (JSON.parse(f) as { t: string }).t);

describe('a viewer never receives a hidden value', () => {
  it('in snapshots, live ops, catch-up and chunked snapshots', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    const secrets = Array.from({ length: 6 }, () => `SECRET-${crypto.randomUUID()}`);
    const leaked = (frames: string[]) => secrets.filter((s) => frames.some((f) => f.includes(s)));

    const a = await liveClient(id, owner);
    await settled(a);
    a.client.submit({ type: 'entity.put', entity: 'person', value: { id: 'p1', sex: 'female', living: 'living', createdBy: owner.user.id, createdAt: Date.now() } });
    a.client.submit({ type: 'entity.put', entity: 'name', value: { id: 'n1', personId: 'p1', kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: 'Sunita' }], primary: true } });
    a.client.submit(contact('c1', 'p1', secrets[0] as string));
    await settled(a);

    // 1. Snapshot on first connect.
    const storage = new MemoryStorage();
    const v = await liveClient(id, viewer, { storage });
    await settled(v, await headSeq(id));
    expect(kinds(v.frames)).toContain('snapshot');
    expect(v.client.state.names.n1).toBeDefined();
    expect(v.client.state.attributes.c1).toBeUndefined();
    expect(leaked(v.frames)).toEqual([]);

    // 2. Live ops while connected.
    const before = v.frames.length;
    a.client.submit(contact('c2', 'p1', secrets[1] as string));
    a.client.submit({ type: 'entity.patch', entity: 'attribute', id: 'c1', patch: { value: secrets[2] as string } });
    a.client.submit({ type: 'entity.patch', entity: 'name', id: 'n1', patch: { parts: [{ type: 'given', value: 'Sunita Tai' }] } });
    await settled(a);
    await settled(v, await headSeq(id));
    expect(kinds(v.frames.slice(before))).toContain('ops');
    expect(v.client.state.names.n1?.parts[0]?.value).toBe('Sunita Tai');
    expect(leaked(v.frames)).toEqual([]);

    // 3. Catch-up after reconnecting with a stored copy.
    v.stop();
    a.client.submit(contact('c3', 'p1', secrets[3] as string));
    a.client.submit({ type: 'entity.patch', entity: 'person', id: 'p1', patch: { sex: 'unknown' } });
    await settled(a);
    await v.client.flush();
    const v2 = await liveClient(id, viewer, { storage });
    await settled(v2, await headSeq(id));
    expect(kinds(v2.frames)).toEqual(['welcome', 'ops']); // no snapshot: caught up with projected ops
    expect(v2.client.state.persons.p1?.sex).toBe('unknown');
    expect(leaked(v2.frames)).toEqual([]);
    v2.stop();

    // 4. A tree over 1 MB: the snapshot is chunked.
    a.client.submit(notes('note-a', 'p1', owner.user.id, 95));
    a.client.submit(notes('note-b', 'p1', owner.user.id, 95));
    a.client.submit(contact('c4', 'p1', secrets[4] as string));
    await vi.waitFor(() => expect(a.client.pending).toEqual([]), { timeout: 20_000, interval: 20 });
    const fresh = await liveClient(id, viewer);
    await vi.waitFor(async () => expect(fresh.client.seq).toBe(await headSeq(id)), { timeout: 20_000, interval: 20 });
    const chunks = kinds(fresh.frames).filter((k) => k === 'snapshot-chunk');
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const f of fresh.frames) expect(frameBytes(f)).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
    expect(Object.keys(fresh.client.confirmed.notes)).toHaveLength(190);
    expect(leaked(fresh.frames)).toEqual([]);
    // A secret could straddle two chunks: check the assembled state too.
    const assembled = JSON.stringify(fresh.client.confirmed);
    expect(secrets.filter((s) => assembled.includes(s))).toEqual([]);
    expect(jsonEqual(fresh.client.confirmed, await projectedFor(id, viewer.user.id))).toBe(true);

    // The owner (an admin) does see them: the secrets were really there.
    expect(a.client.state.attributes.c4?.value).toBe(secrets[4]);
    expect(a.client.state.attributes.c1?.value).toBe(secrets[2]);
    a.stop();
    fresh.stop();
  }, 60_000);
});
