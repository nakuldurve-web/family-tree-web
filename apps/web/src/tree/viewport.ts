/**
 * Pan and zoom maths for the tree canvas (pure). A view maps world (layout) coordinates
 * to screen pixels: screen = world × k + (x, y).
 */
import type { Viewport } from '@ft/layout';

export interface View {
  x: number;
  y: number;
  k: number;
}
export interface Size {
  w: number;
  h: number;
}
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const MIN_K = 0.05;
export const MAX_K = 3;

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The smallest zoom allowed for a layout: MIN_K, or less when that is what fits the whole tree. */
export function minZoomFor(bounds: Bounds | null, size: Size, insets: Insets = NO_INSETS): number {
  if (!bounds) return MIN_K;
  return Math.min(MIN_K, fitScale(bounds, size, insets) * 0.9);
}

export const NO_INSETS: Insets = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

export const toScreen = (v: View, wx: number, wy: number): { x: number; y: number } => ({ x: wx * v.k + v.x, y: wy * v.k + v.y });
export const toWorld = (v: View, sx: number, sy: number): { x: number; y: number } => ({ x: (sx - v.x) / v.k, y: (sy - v.y) / v.k });

/** Zooms by `factor` keeping the screen point (px, py) over the same world point. */
export function zoomAround(v: View, factor: number, px: number, py: number, min = MIN_K, max = MAX_K): View {
  if (!Number.isFinite(factor) || factor <= 0) return v;
  const k = clamp(v.k * factor, min, max);
  const f = k / v.k;
  return { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f };
}

export const panBy = (v: View, dx: number, dy: number): View => ({ ...v, x: v.x + dx, y: v.y + dy });

/** Scale at which the bounds fill the area inside the insets. */
export function fitScale(b: Bounds, s: Size, insets: Insets = NO_INSETS): number {
  const aw = Math.max(1, s.w - insets.left - insets.right);
  const ah = Math.max(1, s.h - insets.top - insets.bottom);
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  return Math.min(aw / bw, ah / bh);
}

/** The view that shows the whole bounds centred in the area inside the insets. */
export function fitView(b: Bounds, s: Size, insets: Insets = NO_INSETS, min = MIN_K, max = MAX_K): View {
  const k = clamp(fitScale(b, s, insets), min, max);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const sx = insets.left + (s.w - insets.left - insets.right) / 2;
  const sy = insets.top + (s.h - insets.top - insets.bottom) / 2;
  return { k, x: sx - cx * k, y: sy - cy * k };
}

/** The view with world point (wx, wy) at screen point (sx, sy) and zoom k. */
export const placeAt = (wx: number, wy: number, sx: number, sy: number, k: number): View => ({ k, x: sx - wx * k, y: sy - wy * k });

/**
 * Two-finger pinch: the view that keeps the world point under the starting midpoint under
 * the current midpoint, scaled by the change in finger distance.
 */
export function pinchView(
  start: View,
  a0: { x: number; y: number },
  b0: { x: number; y: number },
  a1: { x: number; y: number },
  b1: { x: number; y: number },
  min = MIN_K,
  max = MAX_K,
): View {
  const d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y) || 1;
  const d1 = Math.hypot(a1.x - b1.x, a1.y - b1.y) || 1;
  const k = clamp(start.k * (d1 / d0), min, max);
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  const w = toWorld(start, m0.x, m0.y);
  return placeAt(w.x, w.y, m1.x, m1.y, k);
}

/** World rectangle on screen, grown by `margin` screen pixels on each side (for visibleIn). */
export function worldRect(v: View, s: Size, margin = 0): Viewport {
  const a = toWorld(v, -margin, -margin);
  return { x: a.x, y: a.y, width: (s.w + 2 * margin) / v.k, height: (s.h + 2 * margin) / v.k };
}

/**
 * A culling rectangle around the screen with one screen of margin on each side, computed
 * at a zoom rounded down to half-octaves and centred on a coarse grid: it changes only
 * when the view zooms past a half-octave or pans about half a screen, so panning and
 * zooming rarely re-render the cards.
 */
export function cullRect(v: View, s: Size): Viewport {
  const kq = 2 ** (Math.floor(Math.log2(v.k) * 2) / 2);
  const span = Math.max(s.w, s.h, 1);
  const step = span / (2 * kq);
  const c = toWorld(v, s.w / 2, s.h / 2);
  const cx = Math.round(c.x / step) * step;
  const cy = Math.round(c.y / step) * step;
  const half = (1.5 * span) / kq;
  return { x: cx - half, y: cy - half, width: 2 * half, height: 2 * half };
}

/** How much a card shows at zoom k: everything, the name only, or a coloured box. */
export type Detail = 'full' | 'name' | 'box';
export const detailFor = (k: number): Detail => (k >= 0.5 ? 'full' : k >= 0.2 ? 'name' : 'box');

/**
 * In-between view for animating from a to b (t in 0..1): the zoom changes geometrically
 * and the world point at the screen centre moves in a straight line.
 */
export function lerpView(a: View, b: View, t: number, s: Size): View {
  const ca = toWorld(a, s.w / 2, s.h / 2);
  const cb = toWorld(b, s.w / 2, s.h / 2);
  const k = Math.exp(Math.log(a.k) + (Math.log(b.k) - Math.log(a.k)) * t);
  const wx = ca.x + (cb.x - ca.x) * t;
  const wy = ca.y + (cb.y - ca.y) * t;
  return placeAt(wx, wy, s.w / 2, s.h / 2, k);
}

export const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export const sameView = (a: View, b: View, eps = 0.5): boolean => Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && Math.abs(a.k - b.k) < 1e-4;
