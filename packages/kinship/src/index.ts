/* PUBLIC API CONTRACT — see each module for the rules it implements. */
export * from './types';

export { normalizePath, normalizeWithGraph, pathKey, stepToken, isHalfSibling } from './normalize';
export { matchPattern, checkPattern, compilePattern, ruleMatches, checkRules, patternCacheSize } from './pattern';
export { findKinPaths, compareKinPaths, coParentJumps, DEFAULT_MAX_DEPTH, DEFAULT_MAX_PATHS, type FindKinPathsOptions } from './paths';
export { describePath, stepWords, isFallbackWord, isPossessiveTemplate } from './describe';
export { computeKinship, kinshipBothWays, type ComputeKinshipOptions } from './compute';
export { termForPath, overridesFromState } from './terms';
export { variantCandidates, variantsMatch, bareVariant } from './variants';
export { STEP_CODES, ALIASES, FALLBACK_WORD_KEYS } from './codes';
