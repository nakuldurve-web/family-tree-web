import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyTree } from '@ft/core';
import type { PersistedTree } from '@ft/sync';
import { clearUserData, deviceNodeId, IdbSyncStorage, resetDbCache } from '../src/sync/storage';

const tree = (name: string): PersistedTree => ({ confirmed: emptyTree({ name }, 'u1', 1), seq: 3, pending: [], hlc: null, userId: 'u1' });

describe('IdbSyncStorage', () => {
  beforeEach(async () => {
    resetDbCache();
    await new Promise<void>((resolve) => {
      const r = indexedDB.deleteDatabase('ft-sync');
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    });
  });

  it('saves and loads per user and tree', async () => {
    const a = new IdbSyncStorage('u1');
    const b = new IdbSyncStorage('u2');
    expect(await a.load('t1')).toBeNull();
    await a.save('t1', tree('Kulkarni family'));
    await a.save('t2', tree('Deshpande family'));
    expect((await a.load('t1'))?.confirmed.settings.name).toBe('Kulkarni family');
    expect((await a.load('t2'))?.confirmed.settings.name).toBe('Deshpande family');
    expect(await b.load('t1')).toBeNull();
    expect(a.inMemory).toBe(false);
  });

  it('clears one user without touching another', async () => {
    const a = new IdbSyncStorage('u1');
    const a2 = new IdbSyncStorage('u10');
    await a.save('t1', tree('A'));
    await a2.save('t1', tree('B'));
    await clearUserData('u1');
    expect(await a.load('t1')).toBeNull();
    expect((await a2.load('t1'))?.confirmed.settings.name).toBe('B');
  });

  it('removes one tree of one user', async () => {
    const a = new IdbSyncStorage('u1');
    await a.save('t1', tree('A'));
    await a.save('t2', tree('B'));
    await new IdbSyncStorage('u2').save('t1', tree('C'));
    await a.remove('t1');
    expect(await a.load('t1')).toBeNull();
    expect((await a.load('t2'))?.confirmed.settings.name).toBe('B');
    expect((await new IdbSyncStorage('u2').load('t1'))?.confirmed.settings.name).toBe('C');
  });

  it('falls back to memory without IndexedDB', async () => {
    const s = new IdbSyncStorage('u1', null);
    await s.save('t1', tree('Memory'));
    expect((await s.load('t1'))?.confirmed.settings.name).toBe('Memory');
    expect(s.inMemory).toBe(true);
  });

  it('falls back to memory when IndexedDB cannot open', async () => {
    const broken = { open: () => { throw new Error('denied'); } } as unknown as IDBFactory;
    resetDbCache();
    const s = new IdbSyncStorage('u1', broken);
    await s.save('t1', tree('X'));
    expect(s.inMemory).toBe(true);
  });
});

describe('deviceNodeId', () => {
  it('is stable per storage and valid as an HLC node and client id', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    const id = deviceNodeId(store);
    expect(id).toMatch(/^w[0-9a-f]{24}$/);
    expect(deviceNodeId(store)).toBe(id);
    m.set('ft.nodeId', 'garbage!');
    expect(deviceNodeId(store)).not.toBe('garbage!');
    expect(deviceNodeId(undefined)).toMatch(/^w[0-9a-f]{24}$/);
  });
});
