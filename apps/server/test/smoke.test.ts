import { env, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { emptyTree } from '@ft/core';

describe('harness', () => {
  it('serves the Worker', async () => {
    const res = await SELF.fetch('http://example.com/health');
    expect(await res.json()).toEqual({ ok: true });
  });
  it('runs a Durable Object with SQLite', async () => {
    const stub = env.TREE.get(env.TREE.idFromName('t1'));
    expect(await stub.ping()).toBe(1);
  });
  it('has migrated D1 and R2', async () => {
    const row = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").first();
    expect(row).not.toBeNull();
    await env.MEDIA.put('k', 'v');
    expect(await (await env.MEDIA.get('k'))!.text()).toBe('v');
  });
  it('bundles workspace packages', () => {
    expect(typeof emptyTree).toBe('function');
  });
});
