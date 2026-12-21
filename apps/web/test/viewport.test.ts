import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { cullRect, detailFor, fitScale, fitView, lerpView, minZoomFor, MAX_K, MIN_K, panBy, pinchView, toScreen, toWorld, worldRect, zoomAround, type View } from '../src/tree/viewport';

const viewArb = fc.record({
  x: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
  y: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
  k: fc.double({ min: 0.06, max: 2.9, noNaN: true }),
});
const pt = fc.record({ x: fc.double({ min: 0, max: 1200, noNaN: true }), y: fc.double({ min: 0, max: 900, noNaN: true }) });
const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps * Math.max(1, Math.abs(a), Math.abs(b)));

describe('zoom around a point', () => {
  it('keeps the world point under the cursor fixed (property)', () => {
    fc.assert(
      fc.property(viewArb, pt, fc.double({ min: 0.2, max: 5, noNaN: true }), (v, p, f) => {
        const before = toWorld(v, p.x, p.y);
        const z = zoomAround(v, f, p.x, p.y);
        const after = toWorld(z, p.x, p.y);
        close(before.x, after.x);
        close(before.y, after.y);
        expect(z.k).toBeGreaterThanOrEqual(MIN_K);
        expect(z.k).toBeLessThanOrEqual(MAX_K);
      }),
    );
  });

  it('clamps the zoom and ignores bad factors', () => {
    const v: View = { x: 10, y: 20, k: 1 };
    expect(zoomAround(v, 100, 0, 0).k).toBe(MAX_K);
    expect(zoomAround(v, 0.0001, 0, 0).k).toBe(MIN_K);
    expect(zoomAround(v, 0.0001, 0, 0, 0.001).k).toBeCloseTo(0.001);
    expect(zoomAround(v, Number.NaN, 0, 0)).toBe(v);
    expect(zoomAround(v, -2, 0, 0)).toBe(v);
  });

  it('screen and world coordinates round-trip; panning moves the screen point', () => {
    fc.assert(
      fc.property(viewArb, pt, (v, p) => {
        const w = toWorld(v, p.x, p.y);
        const s = toScreen(v, w.x, w.y);
        close(s.x, p.x, 1e-9);
        close(s.y, p.y, 1e-9);
        const moved = toScreen(panBy(v, 5, -7), w.x, w.y);
        close(moved.x, p.x + 5, 1e-9);
        close(moved.y, p.y - 7, 1e-9);
      }),
    );
  });
});

describe('fit to bounds', () => {
  it('puts the whole bounds inside the area and centres them (property)', () => {
    fc.assert(
      fc.property(
        fc.record({ minX: fc.double({ min: -5e4, max: 5e4, noNaN: true }), minY: fc.double({ min: -5e3, max: 5e3, noNaN: true }), w: fc.double({ min: 10, max: 2e5, noNaN: true }), h: fc.double({ min: 10, max: 2e4, noNaN: true }) }),
        fc.record({ w: fc.integer({ min: 200, max: 2000 }), h: fc.integer({ min: 200, max: 1400 }) }),
        fc.record({ top: fc.integer({ min: 0, max: 60 }), right: fc.integer({ min: 0, max: 60 }), bottom: fc.integer({ min: 0, max: 60 }), left: fc.integer({ min: 0, max: 60 }) }),
        (b0, size, ins) => {
          const b = { minX: b0.minX, minY: b0.minY, maxX: b0.minX + b0.w, maxY: b0.minY + b0.h };
          const v = fitView(b, size, ins, 1e-6, 1e9);
          const tl = toScreen(v, b.minX, b.minY);
          const br = toScreen(v, b.maxX, b.maxY);
          const eps = 1e-6 * Math.max(size.w, size.h);
          expect(tl.x).toBeGreaterThanOrEqual(ins.left - eps);
          expect(tl.y).toBeGreaterThanOrEqual(ins.top - eps);
          expect(br.x).toBeLessThanOrEqual(size.w - ins.right + eps);
          expect(br.y).toBeLessThanOrEqual(size.h - ins.bottom + eps);
          // Centred, and touching the area on at least one axis.
          close((tl.x + br.x) / 2, ins.left + (size.w - ins.left - ins.right) / 2, 1e-6);
          close((tl.y + br.y) / 2, ins.top + (size.h - ins.top - ins.bottom) / 2, 1e-6);
          const fillsX = Math.abs(br.x - tl.x - (size.w - ins.left - ins.right)) < 1e-3;
          const fillsY = Math.abs(br.y - tl.y - (size.h - ins.top - ins.bottom)) < 1e-3;
          expect(fillsX || fillsY).toBe(true);
        },
      ),
    );
  });

  it('a small tree is not blown up past the maximum; the minimum zoom allows fitting a huge one', () => {
    const size = { w: 390, h: 600 };
    expect(fitView({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, size, undefined, MIN_K, 1).k).toBe(1);
    const huge = { minX: 0, minY: 0, maxX: 300_000, maxY: 2_000 };
    const min = minZoomFor(huge, size);
    expect(min).toBeLessThan(fitScale(huge, size));
    expect(fitView(huge, size, undefined, min).k).toBeCloseTo(fitScale(huge, size));
    expect(minZoomFor({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, size)).toBe(MIN_K);
    expect(minZoomFor(null, size)).toBe(MIN_K);
  });
});

describe('pinch, culling, detail and animation', () => {
  it('pinch keeps the world point under the fingers’ midpoint and scales by the distance ratio', () => {
    fc.assert(
      fc.property(viewArb, pt, pt, fc.double({ min: 0.5, max: 2, noNaN: true }), pt, (v, a, b, ratio, shift) => {
        fc.pre(Math.hypot(a.x - b.x, a.y - b.y) > 10);
        const m0 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const a1 = { x: m0.x + (a.x - m0.x) * ratio + shift.x / 10, y: m0.y + (a.y - m0.y) * ratio + shift.y / 10 };
        const b1 = { x: m0.x + (b.x - m0.x) * ratio + shift.x / 10, y: m0.y + (b.y - m0.y) * ratio + shift.y / 10 };
        const r = pinchView(v, a, b, a1, b1, 1e-6, 1e6);
        close(r.k, v.k * ratio, 1e-6);
        const w0 = toWorld(v, m0.x, m0.y);
        const w1 = toWorld(r, (a1.x + b1.x) / 2, (a1.y + b1.y) / 2);
        close(w0.x, w1.x, 1e-6);
        close(w0.y, w1.y, 1e-6);
      }),
    );
  });

  it('the culling rectangle covers the screen with margin and only changes in steps', () => {
    const size = { w: 400, h: 800 };
    const v: View = { x: -1234, y: 56, k: 0.5 };
    const screen = worldRect(v, size);
    const c = cullRect(v, size);
    expect(c.x).toBeLessThanOrEqual(screen.x);
    expect(c.y).toBeLessThanOrEqual(screen.y);
    expect(c.x + c.width).toBeGreaterThanOrEqual(screen.x + screen.width);
    expect(c.y + c.height).toBeGreaterThanOrEqual(screen.y + screen.height);
    // A small pan keeps the same rectangle (no re-render of the cards).
    expect(cullRect(panBy(v, 3, 2), size)).toEqual(c);
  });

  it('cards simplify as the zoom drops', () => {
    expect(detailFor(1)).toBe('full');
    expect(detailFor(0.5)).toBe('full');
    expect(detailFor(0.3)).toBe('name');
    expect(detailFor(0.1)).toBe('box');
  });

  it('animation starts and ends at the given views, zooming geometrically', () => {
    const size = { w: 400, h: 600 };
    const a: View = { x: 0, y: 0, k: 0.1 };
    const b: View = { x: -500, y: 300, k: 1 };
    const s = lerpView(a, b, 0, size);
    const e = lerpView(a, b, 1, size);
    close(s.x, a.x);
    close(s.k, a.k);
    close(e.x, b.x);
    close(e.y, b.y);
    close(lerpView(a, b, 0.5, size).k, Math.sqrt(0.1));
  });
});
