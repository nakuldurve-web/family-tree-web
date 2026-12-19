/** Terms for a path: user override, then family override, then the first matching rule. */
import type { TermOverride, TreeState, UserId } from '@ft/core';
import { pathKey } from './normalize';
import { ruleMatches } from './pattern';
import type { KinPath, KinTermOverride, KinshipResult, KinshipRuleSet } from './types';
import { isText, lookupVariant, variantsMatch } from './variants';

type TermHit = { term: string; source: KinshipResult['source'] };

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
 * Pure. Overrides match the exact path key (so an override for "F.B" does not
 * apply to "F.eB"). For rules, each rule's terms are looked up with variant
 * fallback ("en-IN" → "en"); a matching rule without a term for the variant
 * is skipped so a later, more general rule can answer.
 */
export function termForPath(path: KinPath, rules: KinshipRuleSet, variant: string, overrides: KinTermOverride[] = []): TermHit | null {
  const key = pathKey(path);
  const user = findOverride(overrides, 'user', key, variant);
  if (user) return { term: user.term, source: 'override-user' };
  const family = findOverride(overrides, 'family', key, variant);
  if (family) return { term: family.term, source: 'override-family' };
  for (const rule of Array.isArray(rules?.rules) ? rules.rules : []) {
    if (typeof rule !== 'object' || rule === null || !ruleMatches(rule, path)) continue;
    const term = lookupVariant(rule.terms, variant);
    if (term !== undefined) return { term, source: 'rule' };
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
    if (!isActiveOverride(rec) || !variantsMatch(rec.variant, variant)) continue;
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
