import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { OpBody } from '@ft/core';
import { utf8ByteLength } from '@ft/api-contract';
import { bodyOf, chunkOps, contextOf, fitsInOneMessage, normalizeBody } from '../src/internal/ops';
import { jsonEqual } from '../src/internal/equal';
import { OWNER, makeOp, patchPerson, putPerson } from './helpers';

const encodedBytes = (ops: unknown[]): number => utf8ByteLength(JSON.stringify({ t: 'ops', ops }));

/** Small ops with multi-byte text, so byte and character counts differ. */
const opArb = fc.record({ id: fc.nat({ max: 999 }), text: fc.string({ unit: 'grapheme', maxLength: 40 }) });

describe('chunkOps', () => {
  it('keeps order, respects count and byte limits, and fills chunks greedily', () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 30 }), fc.integer({ min: 1, max: 6 }), fc.integer({ min: 20, max: 400 }), (ops, maxCount, maxBytes) => {
        const { chunks, oversized } = chunkOps(ops, maxCount, maxBytes);
        // Oversized ops are exactly those that cannot travel alone.
        expect(oversized).toEqual(ops.filter((o) => !fitsInOneMessage(o, maxBytes)));
        expect(chunks.flat()).toEqual(ops.filter((o) => fitsInOneMessage(o, maxBytes)));
        for (const [i, chunk] of chunks.entries()) {
          expect(chunk.length).toBeGreaterThan(0);
          expect(chunk.length).toBeLessThanOrEqual(maxCount);
          expect(encodedBytes(chunk)).toBeLessThanOrEqual(maxBytes);
          // Greedy: the next chunk's first op did not fit in this one.
          const next = chunks[i + 1]?.[0];
          if (next !== undefined) expect(chunk.length === maxCount || encodedBytes([...chunk, next]) > maxBytes).toBe(true);
        }
      }),
    );
  });

  it('measures the exact encoded size at the boundary', () => {
    const op = { text: 'é'.repeat(10) }; // 2 bytes per character
    const alone = encodedBytes([op]);
    expect(chunkOps([op], 5, alone).oversized).toEqual([]);
    expect(chunkOps([op], 5, alone - 1).oversized).toEqual([op]);
    const two = encodedBytes([op, op]);
    expect(chunkOps([op, op], 5, two).chunks).toEqual([[op, op]]);
    expect(chunkOps([op, op], 5, two - 1).chunks).toEqual([[op], [op]]);
  });
});

describe('normalizeBody', () => {
  it('moves undefined patch values to unset at any batch depth, keeping existing unset keys once', () => {
    const body = {
      type: 'batch',
      ops: [
        { type: 'batch', ops: [{ type: 'entity.patch', entity: 'person', id: 'p1', patch: { sex: 'male', placeholder: undefined }, unset: ['privacy', 'placeholder'] }] },
        { type: 'settings.patch', patch: { founderIds: undefined } },
        { type: 'member.patch', userId: 'u', patch: { displayName: undefined, role: 'editor' } },
      ],
    } as unknown as OpBody;
    const before = structuredClone(body);
    expect(normalizeBody(body)).toEqual({
      type: 'batch',
      ops: [
        { type: 'batch', ops: [{ type: 'entity.patch', entity: 'person', id: 'p1', patch: { sex: 'male' }, unset: ['privacy', 'placeholder'] }] },
        { type: 'settings.patch', patch: {}, unset: ['founderIds'] },
        { type: 'member.patch', userId: 'u', patch: { role: 'editor' }, unset: ['displayName'] },
      ],
    });
    expect(body).toEqual(before);
  });

  it('returns a detached copy', () => {
    const body = putPerson('p1');
    const out = normalizeBody(body);
    expect(out).toEqual(body);
    expect(out).not.toBe(body);
    expect((out as { value: unknown }).value).not.toBe((body as { value: unknown }).value);
  });
});

describe('op envelope helpers', () => {
  it('bodyOf strips the envelope without touching the op', () => {
    const op = { ...makeOp(patchPerson('p1', { sex: 'male' }), '00000000-0000-4000-8000-000000000001'), seq: 3 };
    const copy = structuredClone(op);
    expect(bodyOf(op)).toEqual(patchPerson('p1', { sex: 'male' }));
    expect(op).toEqual(copy);
  });

  it('contextOf uses the author and the physical time of the HLC', () => {
    const op = makeOp(putPerson('p1'), '00000000-0000-4000-8000-000000000001', OWNER, 1_234_567);
    expect(contextOf(op)).toEqual({ actor: OWNER, now: 1_234_567 });
  });
});

describe('jsonEqual', () => {
  /** Rebuilds a JSON value with every object's keys in reverse order. */
  const reorder = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(reorder) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reorder(x)])) : v;

  it('agrees with the JSON documents, ignoring key order and undefined properties', () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => {
        expect(jsonEqual(a, reorder(a))).toBe(true);
        expect(jsonEqual({ x: a, gone: undefined }, { x: a })).toBe(true);
        const sameDoc = JSON.stringify(a) === JSON.stringify(b);
        if (sameDoc) expect(jsonEqual(a, b)).toBe(true);
        if (!jsonEqual(a, b)) expect(sameDoc).toBe(false);
      }),
    );
  });

  it('tells different documents apart', () => {
    expect(jsonEqual({ a: 1 }, { a: 1, b: null })).toBe(false);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: [] }, { a: {} })).toBe(false);
    expect(jsonEqual(null, {})).toBe(false);
  });
});
