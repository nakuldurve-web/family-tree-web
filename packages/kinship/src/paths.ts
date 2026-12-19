/** Finding and ranking kin paths between two people. */
import { createGraph, type Id, type TreeGraph, type TreeState } from '@ft/core';
import { PARENT_CODES, SIBLING_CODES, SPOUSE_CODES, isSpouseStep } from './codes';
import { normalizeWithGraph, pathKey } from './normalize';
import type { KinPath, KinStep } from './types';

export interface FindKinPathsOptions {
  /** Longest raw path searched, in parent/child/spouse moves (default 10). */
  maxDepth?: number;
  /** Most distinct kin paths returned (default 8). */
  maxPaths?: number;
  /** A graph prebuilt from the same state, reused across many queries; ignored if built from another state. */
  graph?: TreeGraph;
}

export const DEFAULT_MAX_DEPTH = 10;
export const DEFAULT_MAX_PATHS = 8;
/**
 * Raw paths fetched from core before de-duplication. One kin path usually has
 * several raw forms (a sibling is reached through the father and through the
 * mother, a first cousin through four grandparent routes), so the raw budget
 * is a multiple of the number of kin paths wanted.
 */
const RAW_PER_KIN_PATH = 16;
const MIN_RAW_PATHS = 64;

const cmp = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
const isNonBirth = (s: KinStep): boolean => s.link !== undefined && s.link !== 'birth' && s.link !== 'union';

/**
 * Co-parent jumps: places where the path goes down (to a child) or sideways
 * (to a sibling) and then up again to a parent, or sideways twice. The person
 * reached is someone's other parent or a half-sibling's half-sibling, i.e. not
 * a blood relative, though no spouse step was taken. A blood path has the
 * shape Par* Sib? Ch*; a spouse step starts a fresh blood path from the spouse.
 */
export function coParentJumps(steps: readonly KinStep[]): number {
  let descending = false;
  let n = 0;
  for (const s of steps) {
    if (SPOUSE_CODES.has(s.code)) descending = false;
    else if (PARENT_CODES.has(s.code)) {
      if (descending) n++;
      descending = false;
    } else if (SIBLING_CODES.has(s.code)) {
      if (descending) n++;
      descending = true;
    } else descending = true;
  }
  return n;
}

/**
 * Ranking: fewer kin steps; then blood before affinity: fewer co-parent jumps,
 * then fewer spouse steps (a recorded marriage is a closer tie than an
 * unrecorded co-parent, so "F.W" beats "yZ.M" for a stepmother who is also a
 * half-sister's mother); then fewer non-birth links; then the key, so the
 * order is total and deterministic.
 */
export function compareKinPaths(a: KinPath, b: KinPath): number {
  return (
    a.steps.length - b.steps.length ||
    coParentJumps(a.steps) - coParentJumps(b.steps) ||
    a.steps.filter(isSpouseStep).length - b.steps.filter(isSpouseStep).length ||
    a.steps.filter(isNonBirth).length - b.steps.filter(isNonBirth).length ||
    cmp(pathKey(a), pathKey(b))
  );
}

/** Pure. Distinct kin paths (one per path key), most preferred first. */
export function findKinPaths(state: TreeState, viewerId: Id, targetId: Id, opts: FindKinPathsOptions = {}): KinPath[] {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  // Whole paths only: a fractional limit must not let one extra path through.
  const maxPaths = Math.floor(opts.maxPaths ?? DEFAULT_MAX_PATHS);
  if (!(maxPaths >= 1)) return [];
  const g = opts.graph !== undefined && opts.graph.state === state ? opts.graph : createGraph(state);
  const raw = g.findPaths(viewerId, targetId, { maxDepth, maxPaths: Math.max(MIN_RAW_PATHS, maxPaths * RAW_PER_KIN_PATH) });
  const ranked = raw.map((p) => normalizeWithGraph(g, p)).sort(compareKinPaths);
  const seen = new Set<string>();
  const out: KinPath[] = [];
  for (const p of ranked) {
    const key = pathKey(p);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
    if (out.length >= maxPaths) break;
  }
  return out;
}
