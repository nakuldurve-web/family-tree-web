/** "What does the viewer call the target?" */
import { createGraph, type Id, type TreeGraph, type TreeState } from '@ft/core';
import { describePath } from './describe';
import { pathKey, sexIn } from './normalize';
import { findKinPaths } from './paths';
import { termForPath } from './terms';
import type { KinPath, KinTermOverride, KinshipResult, KinshipRuleSet } from './types';

export interface ComputeKinshipOptions {
  overrides?: KinTermOverride[];
  maxDepth?: number;
  /** Most alternative paths considered, including the chosen one (default 8). */
  maxPaths?: number;
  /** A graph prebuilt from the same state, for labelling many people at once. */
  graph?: TreeGraph;
}

const NONE: KinshipResult = { term: null, source: 'none', label: '', description: '', path: null, pathKey: null, alternatives: [] };

/**
 * Pure. Picks the most preferred path (see compareKinPaths) and labels it with
 * the best term, or a composed description when no override or rule applies.
 * The result carries the answering rule's review metadata (a copy) and, for an
 * age-generalized override, that override's path key (overridePath).
 * Other distinct paths (pedigree collapse: a wife who is also a cousin) are
 * returned as alternatives with their own terms.
 */
export function computeKinship(
  state: TreeState,
  viewerId: Id,
  targetId: Id,
  rules: KinshipRuleSet,
  variant: string,
  opts: ComputeKinshipOptions = {},
): KinshipResult {
  const g = opts.graph !== undefined && opts.graph.state === state ? opts.graph : createGraph(state);
  if (!g.isPerson(viewerId) || !g.isPerson(targetId)) return { ...NONE, alternatives: [] };
  const overrides = opts.overrides ?? [];
  // Tolerate a rule set loaded without a fallback, as termForPath and describePath do.
  const fallback = rules?.fallback;

  if (viewerId === targetId) {
    const sex = sexIn(state, viewerId);
    const path: KinPath = { viewerId, targetId, viewerSex: sex, targetSex: sex, steps: [] };
    const self = describePath(path, fallback, variant);
    return { term: self, source: 'self', label: self, description: self, path, pathKey: '', alternatives: [] };
  }

  const paths = findKinPaths(state, viewerId, targetId, {
    graph: g,
    ...(opts.maxDepth !== undefined ? { maxDepth: opts.maxDepth } : {}),
    ...(opts.maxPaths !== undefined ? { maxPaths: opts.maxPaths } : {}),
  });
  const [best, ...others] = paths;
  if (best === undefined) return { ...NONE, alternatives: [] };

  const hit = termForPath(best, rules, variant, overrides);
  const description = describePath(best, fallback, variant);
  const result: KinshipResult = {
    term: hit?.term ?? null,
    source: hit?.source ?? 'fallback',
    label: hit?.term ?? description,
    description,
    path: best,
    pathKey: pathKey(best),
    alternatives: others.map((p) => ({
      pathKey: pathKey(p),
      term: termForPath(p, rules, variant, overrides)?.term ?? null,
      description: describePath(p, fallback, variant),
    })),
  };
  // Optional fields only when present, so results without them compare equal to before.
  if (hit?.overridePath !== undefined) result.overridePath = hit.overridePath;
  if (hit?.review !== undefined) result.review = hit.review;
  return result;
}

/**
 * Both directions at once: what A calls B, and what B calls A. The same
 * options (overrides included) apply to both; user-scoped overrides belong to
 * one viewer, so call computeKinship twice when each side has its own.
 */
export function kinshipBothWays(
  state: TreeState,
  a: Id,
  b: Id,
  rules: KinshipRuleSet,
  variant: string,
  opts: ComputeKinshipOptions = {},
): { forward: KinshipResult; reverse: KinshipResult } {
  const graph = opts.graph !== undefined && opts.graph.state === state ? opts.graph : createGraph(state);
  return {
    forward: computeKinship(state, a, b, rules, variant, { ...opts, graph }),
    reverse: computeKinship(state, b, a, rules, variant, { ...opts, graph }),
  };
}
