import type { Id } from '@ft/core';
import type { LayoutOptions } from './types';

/** Frozen: it is exported, and one caller must not be able to change every layout's defaults. */
export const DEFAULTS = Object.freeze({
  nodeWidth: 160,
  nodeHeight: 60,
  hGap: 24,
  partnerGap: 16,
  vGap: 60,
  unionSize: 10,
} as const);

/** Options with defaults applied and sizes clamped so the geometry rules below always hold. */
export interface Resolved {
  maxUp: number;
  maxDown: number;
  nw: number;
  nh: number;
  hGap: number;
  pg: number;
  /** Gap between the trees of a forest. */
  treeGap: number;
  /**
   * Effective vertical gap. The band between two rows holds, top to bottom:
   * union nodes (upper 45%), then the children's bus lines (between 45% and 85%).
   * It is at least 4 union sizes so those never touch each other or a box.
   */
  vGap: number;
  /** Union node side. At most half a box width, so a union node never leaves its family's span. */
  u: number;
  /** Distance between the tops of two consecutive generation rows. */
  pitch: number;
  collapsed: ReadonlySet<Id>;
  hidden: (id: Id) => boolean;
  includeNonBirth: boolean;
  repeatFamilies: boolean;
}

const size = (v: unknown, def: number, min: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(v, min) : def;

/** Depth limits: Infinity allowed, NaN/absent = unlimited, negatives clamp to 0, fractions floor. */
const depth = (v: unknown): number => {
  if (typeof v !== 'number' || Number.isNaN(v)) return Infinity;
  return v <= 0 ? 0 : Math.floor(v);
};

export function resolveOptions(opts: LayoutOptions | undefined): Resolved {
  const o = opts ?? {};
  const nw = size(o.nodeWidth, DEFAULTS.nodeWidth, 8);
  const nh = size(o.nodeHeight, DEFAULTS.nodeHeight, 4);
  const u = Math.min(size(o.unionSize, DEFAULTS.unionSize, 1), nw / 2);
  const vGap = Math.max(size(o.vGap, DEFAULTS.vGap, 0), 4 * u);
  const userHidden = typeof o.isHidden === 'function' ? o.isHidden : undefined;
  // Cached so one layout always sees one consistent answer per person.
  const cache = new Map<Id, boolean>();
  const hidden = (id: Id): boolean => {
    if (!userHidden) return false;
    let h = cache.get(id);
    if (h === undefined) cache.set(id, (h = userHidden(id) === true));
    return h;
  };
  const hGap = size(o.hGap, DEFAULTS.hGap, 0);
  return {
    maxUp: depth(o.maxUp),
    maxDown: depth(o.maxDown),
    nw,
    nh,
    hGap,
    treeGap: size(o.treeGap, 3 * hGap, 0),
    pg: size(o.partnerGap, DEFAULTS.partnerGap, 0),
    vGap,
    u,
    pitch: nh + vGap,
    collapsed: new Set(Array.isArray(o.collapsed) ? o.collapsed.filter((x) => typeof x === 'string') : []),
    hidden,
    includeNonBirth: o.includeNonBirth !== false,
    repeatFamilies: o.repeatFamilies === true,
  };
}
