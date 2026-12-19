/* PUBLIC API CONTRACT — implementations replace the stubs; keep these signatures. */
import type { GraphPath, Id, TreeState, UserId } from '@ft/core';
import type { KinPath, KinStep, KinTermOverride, KinshipFallback, KinshipResult, KinshipRuleSet } from './types';
export * from './types';

const todo = (name: string): never => { throw new Error(`@ft/kinship: ${name} not implemented`); };

/** Turn a raw graph path into kin steps (parent+child through a shared parent ⇒ sibling with age mark). */
export function normalizePath(_state: TreeState, _path: GraphPath): KinPath { return todo('normalizePath'); }
/** Canonical key, e.g. "F.eB.W" (age marks only on sibling steps; 'u' omitted). */
export function pathKey(_path: KinPath | KinStep[]): string { return todo('pathKey'); }
/** Does a rule pattern match these steps? Throws on an invalid pattern. */
export function matchPattern(_pattern: string, _steps: KinStep[]): boolean { return todo('matchPattern'); }
/** Validate a pattern; returns an error message or null. */
export function checkPattern(_pattern: string): string | null { return todo('checkPattern'); }
/** Kin paths from viewer to target, most preferred first (fewest steps, blood before marriage, birth links before others). */
export function findKinPaths(_state: TreeState, _viewerId: Id, _targetId: Id, _opts?: { maxDepth?: number; maxPaths?: number }): KinPath[] { return todo('findKinPaths'); }
/** Compose a description from step words, e.g. "father's elder brother's son". */
export function describePath(_path: KinPath, _fallback: KinshipFallback, _variant: string): string { return todo('describePath'); }
/** What does viewer call target? */
export function computeKinship(_state: TreeState, _viewerId: Id, _targetId: Id, _rules: KinshipRuleSet, _variant: string, _opts?: { overrides?: KinTermOverride[]; maxDepth?: number }): KinshipResult { return todo('computeKinship'); }
/** Term for a path alone (rules + overrides), or null. */
export function termForPath(_path: KinPath, _rules: KinshipRuleSet, _variant: string, _overrides?: KinTermOverride[]): { term: string; source: KinshipResult['source'] } | null { return todo('termForPath'); }
/** The tree's TermOverride records relevant to a user, for a variant ("<pack>/<variant>" or bare variant id). */
export function overridesFromState(_state: TreeState, _userId: UserId | null, _variant: string): KinTermOverride[] { return todo('overridesFromState'); }
