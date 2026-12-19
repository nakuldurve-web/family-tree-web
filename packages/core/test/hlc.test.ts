import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { compareHlc, formatHlc, hlcReceive, hlcTick, parseHlc } from '../src/index';

describe('HLC', () => {
  it('formats fixed-width fields', () => {
    const t = hlcTick(null, 'node-a', 1_700_000_000_000);
    expect(t).toMatch(/^[0-9a-z]{11}:[0-9a-z]{4}:node-a$/);
    expect(parseHlc(t)).toEqual({ time: 1_700_000_000_000, counter: 0, node: 'node-a' });
  });

  it('tick advances the counter when the clock does not move', () => {
    const a = hlcTick(null, 'n', 1000);
    const b = hlcTick(a, 'n', 1000);
    const c = hlcTick(b, 'n', 999);
    expect(parseHlc(b).counter).toBe(1);
    expect(parseHlc(c)).toEqual({ time: 1000, counter: 2, node: 'n' });
    expect(compareHlc(a, b)).toBe(-1);
    expect(compareHlc(b, c)).toBe(-1);
    expect(parseHlc(hlcTick(c, 'n', 2000))).toEqual({ time: 2000, counter: 0, node: 'n' });
  });

  it('receive follows the HLC rules', () => {
    const remote = formatHlc({ time: 5000, counter: 7, node: 'r' });
    expect(parseHlc(hlcReceive(null, remote, 'l', 1000))).toEqual({ time: 5000, counter: 8, node: 'l' });
    const local = formatHlc({ time: 5000, counter: 9, node: 'l' });
    expect(parseHlc(hlcReceive(local, remote, 'l', 1000))).toEqual({ time: 5000, counter: 10, node: 'l' });
    const localAhead = formatHlc({ time: 6000, counter: 3, node: 'l' });
    expect(parseHlc(hlcReceive(localAhead, remote, 'l', 1000))).toEqual({ time: 6000, counter: 4, node: 'l' });
    expect(parseHlc(hlcReceive(localAhead, remote, 'l', 7000))).toEqual({ time: 7000, counter: 0, node: 'l' });
  });

  it('counter overflow carries into the physical part', () => {
    const max = formatHlc({ time: 10, counter: 36 ** 4 - 1, node: 'n' });
    const next = hlcTick(max, 'n', 0);
    expect(parseHlc(next)).toEqual({ time: 11, counter: 0, node: 'n' });
    expect(compareHlc(max, next)).toBe(-1);
  });

  it('rejects malformed input', () => {
    expect(() => parseHlc('nope')).toThrow(RangeError);
    expect(() => hlcReceive(null, '123:0000:x', 'n', 0)).toThrow(RangeError);
    expect(() => hlcTick(null, '', 0)).toThrow(RangeError);
  });

  it('compareHlc is string order', () => {
    expect(compareHlc('a', 'a')).toBe(0);
    expect(compareHlc('b', 'a')).toBe(1);
  });

  it('property: string order equals (time, counter, node) order', () => {
    const part = fc.record({
      time: fc.integer({ min: 0, max: 2 ** 45 }),
      counter: fc.integer({ min: 0, max: 36 ** 4 - 1 }),
      node: fc.stringMatching(/^[a-z0-9-]{1,8}$/),
    });
    fc.assert(
      fc.property(part, part, (a, b) => {
        const tuple = a.time !== b.time ? Math.sign(a.time - b.time) : a.counter !== b.counter ? Math.sign(a.counter - b.counter) : compareHlc(a.node, b.node);
        expect(compareHlc(formatHlc(a), formatHlc(b))).toBe(tuple);
      }),
    );
  });

  it('property: tick and receive are strictly monotonic and dominate the remote', () => {
    const step = fc.oneof(
      fc.record({ kind: fc.constant('tick' as const), now: fc.integer({ min: 0, max: 10_000 }) }),
      fc.record({
        kind: fc.constant('recv' as const),
        now: fc.integer({ min: 0, max: 10_000 }),
        rt: fc.integer({ min: 0, max: 12_000 }),
        rc: fc.integer({ min: 0, max: 50 }),
      }),
    );
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
        let clock: string | null = null;
        for (const s of steps) {
          let next: string;
          if (s.kind === 'tick') next = hlcTick(clock, 'me', s.now);
          else {
            const remote = formatHlc({ time: s.rt, counter: s.rc, node: 'zz' });
            next = hlcReceive(clock, remote, 'me', s.now);
            expect(parseHlc(next).time * 1e6 + parseHlc(next).counter).toBeGreaterThan(s.rt * 1e6 + s.rc);
          }
          if (clock !== null) expect(compareHlc(clock, next)).toBe(-1);
          expect(parseHlc(next).time).toBeGreaterThanOrEqual(s.now);
          clock = next;
        }
      }),
    );
  });
});
