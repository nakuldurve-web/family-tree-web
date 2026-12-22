/** Terms for a path: user override, then family override (exact, then age-generalized), then the first matching rule. */
import type { TermOverride, TreeState, UserId } from '@ft/core';
import { ageOf, isSiblingStep } from './codes';
import { pathKey, stepToken } from './normalize';
import { ruleMatches } from './pattern';
import { copyReview } from './review';
import type { KinPath, KinStep, KinTermOverride, KinshipResult, KinshipReview, KinshipRuleSet } from './types';
import { isText, lookupVariant, variantsMatch } from './variants';

type TermHit = {
  term: string;
  source: KinshipResult['source'];
  /** Only for an age-generalized override: its path key. */
  overridePath?: string;
  /** Only when the answering rule has review metadata: a copy of it. */
  review?: KinshipReview;
};

/**
 * The override for `key` in one scope: an exact variant match beats one that
 * differs only by the "<pack>/" prefix; otherwise the first in array order.
 */
function findOverride(overrides: readonly KinTermOverride[], scope: KinTermOverride['scope'], key: string, variant: string): KinTermOverride | undefined {
  let loose: KinTermOverride | undefined;
  for (const o of overrides) {
    if (o.scope !== scope || o.path !== key || !isText(o.term) || typeof o.variant !== 'string') continue;
    if (o.variant === variant) return o;
    if (loose === undefined && variantsMatch(o.variant, variant)) loose = o;
  }
  return loose;
}

/**
 * Positions at which `overrideKey` generalizes the path: equal tokens except
 * that an elder/younger sibling token ("eB") may be written without its age
 * ("B"). Returns the generalized positions in ascending order (empty for the
 * exact key), or null when the override is not for this path. Only the
 * canonical unknown-age form counts: "uB" never stands for "eB".
 */
function generalizedAt(overrideKey: string, steps: readonly KinStep[], tokens: readonly string[]): number[] | null {
  const parts = overrideKey.split('.');
  if (parts.length !== tokens.length) return null;
  const at: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === tokens[i]) continue;
    const s = steps[i] as KinStep;
    if (isSiblingStep(s) && ageOf(s) !== 'u' && parts[i] === s.code) at.push(i);
    else return null;
  }
  return at;
}

/** Fewer generalized positions first; then the one keeping earlier ages (generalizing later positions). */
function moreSpecific(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return a.length < b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return (a[i] as number) > (b[i] as number);
  return false;
}

/**
 * The best age-generalized override for the path in one scope (see
 * KinTermOverride): most specific key first; for the same key, an exact
 * variant match beats a pack-prefix match, then array order.
 */
function findGeneralizedOverride(
  overrides: readonly KinTermOverride[],
  scope: KinTermOverride['scope'],
  path: KinPath,
  tokens: readonly string[],
  variant: string,
): KinTermOverride | undefined {
  let best: { o: KinTermOverride; at: number[]; exactVariant: boolean } | undefined;
  for (const o of overrides) {
    if (o.scope !== scope || typeof o.path !== 'string' || !isText(o.term) || typeof o.variant !== 'string' || !variantsMatch(o.variant, variant)) continue;
    const at = generalizedAt(o.path, path.steps, tokens);
    if (at === null || at.length === 0) continue;
    const exactVariant = o.variant === variant;
    if (best === undefined || moreSpecific(at, best.at) || (!moreSpecific(best.at, at) && exactVariant && !best.exactVariant)) best = { o, at, exactVariant };
  }
  return best?.o;
}

/**
 * Pure. Overrides first (see KinTermOverride for matching and precedence):
 * exact user, exact family, then age-generalized user and family overrides
 * ("F.B" also names "F.eB" and "F.yB"; never the other way round). For
 * rules, each rule's terms are looked up with variant fallback ("en-IN" →
 * "en"); a matching rule without a term for the variant is skipped so a
 * later, more general rule can answer, unless it is a describe rule
 * (`describe: true`): then the search ends with null, and the caller shows the
 * composed description. The hit carries a copy of the answering rule's review
 * metadata, and the key of an age-generalized override.
 */
export function termForPath(path: KinPath, rules: KinshipRuleSet, variant: string, overrides: KinTermOverride[] = []): TermHit | null {
  const key = pathKey(path);
  const user = findOverride(overrides, 'user', key, variant);
  if (user) return { term: user.term, source: 'override-user' };
  const family = findOverride(overrides, 'family', key, variant);
  if (family) return { term: family.term, source: 'override-family' };
  if (overrides.length > 0 && path.steps.some((s) => isSiblingStep(s) && ageOf(s) !== 'u')) {
    const tokens = path.steps.map(stepToken);
    for (const scope of ['user', 'family'] as const) {
      const o = findGeneralizedOverride(overrides, scope, path, tokens, variant);
      if (o) return { term: o.term, source: scope === 'user' ? 'override-user' : 'override-family', overridePath: o.path };
    }
  }
  for (const rule of Array.isArray(rules?.rules) ? rules.rules : []) {
    if (typeof rule !== 'object' || rule === null || !ruleMatches(rule, path)) continue;
    const term = lookupVariant(rule.terms, variant);
    if (term === undefined) {
      if (rule.describe === true) return null;
      continue;
    }
    const review = copyReview(rule.review);
    return review === undefined ? { term, source: 'rule' } : { term, source: 'rule', review };
  }
  return null;
}

function isActiveOverride(o: unknown): o is TermOverride {
  if (typeof o !== 'object' || o === null) return false;
  const r = o as Partial<TermOverride>;
  return r.deletedAt === undefined && typeof r.path === 'string' && typeof r.variant === 'string' && isText(r.term);
}

/**
 * Pure. Active TermOverride records that apply to `userId` (family-wide ones,
 * plus the user's own when a user is given) for the variant, written either as
 * "<pack>/<variant>" or bare. User overrides come first, then family ones;
 * within a scope exact variant matches first, then by record id.
 */
export function overridesFromState(state: TreeState, userId: UserId | null, variant: string): KinTermOverride[] {
  const picked: Array<{ o: KinTermOverride; rank: number; id: string }> = [];
  for (const [id, rec] of Object.entries(state.termOverrides ?? {})) {
    // A word for one person says nothing about others related in the same way.
    if (!isActiveOverride(rec) || rec.personId !== undefined || !variantsMatch(rec.variant, variant)) continue;
    let scope: KinTermOverride['scope'];
    if (rec.scope === 'family') scope = 'family';
    else if (userId !== null && typeof rec.scope === 'object' && rec.scope !== null && rec.scope.userId === userId) scope = 'user';
    else continue;
    const rank = (scope === 'user' ? 0 : 2) + (rec.variant === variant ? 0 : 1);
    picked.push({ o: { path: rec.path, variant: rec.variant, term: rec.term, scope }, rank, id: typeof rec.id === 'string' ? rec.id : id });
  }
  picked.sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return picked.map((p) => p.o);
}
