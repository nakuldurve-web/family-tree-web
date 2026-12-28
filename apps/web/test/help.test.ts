import { describe, expect, it } from 'vitest';
import { FAQ } from '../src/help/faq';
import { STRINGS } from '../src/i18n';

const all = FAQ.flatMap((s) => s.items);
/** Quoted words that are not this app's: the server's invitation page, and what Google shows. */
const ELSEWHERE = new Set(['Open the invitation', 'Access blocked', 'Create account']);

describe('help page', () => {
  it('has one address per question and an answer to each', () => {
    const ids = [...FAQ.map((s) => s.id), ...all.map((f) => f.id)];
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of all) expect((f.a?.length ?? 0) + (f.steps?.length ?? 0), f.id).toBeGreaterThan(0);
  });

  it('names buttons exactly as the screen shows them', () => {
    const shown = new Set(Object.values(STRINGS));
    const quoted = all.flatMap((f) => [...(f.a ?? []), ...(f.steps ?? []), ...(f.notes ?? [])]).flatMap((s) => [...s.matchAll(/“([^”]+)”/g)].map((m) => m[1] as string));
    expect(quoted.length).toBeGreaterThan(20);
    expect(quoted.filter((q) => !shown.has(q) && !shown.has(q.replace(/^\+ /, '')) && !ELSEWHERE.has(q))).toEqual([]);
  });
});
