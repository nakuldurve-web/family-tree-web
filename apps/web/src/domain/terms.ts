/**
 * Correcting "What do I call them?": a family's word, or one person's own, for a
 * relationship. Stored as the tree's TermOverride records, which @ft/kinship puts
 * before the pack's suggestion everywhere a term is shown. A word belongs to the
 * relationship, not the person: it names everyone related in the same way.
 */
import type { Id, OpBody, Role, TermOverride, TreeState, UserId } from '@ft/core';
import { bareVariant, describePath, pathKey, termForPath, variantsMatch, type KinPath, type KinStep, type KinshipResult, type StepCode } from '@ft/kinship';
import { indiaPack } from '@ft/pack-india';
import type { OpCtx } from './ops';
import { canEditOthers } from './roles';

export type TermScope = 'family' | 'me';

/** Longest word accepted (the tree's cards show it on one line). */
export const MAX_TERM = 80;

const rules = indiaPack.kinship;
const isSibling = (s: KinStep): boolean => s.code === 'B' || s.code === 'Z' || s.code === 'Sb';

/** The app's own suggestion for the relationship, whatever the family calls it: its word, else the description. */
export function suggestedTerm(r: KinshipResult, variant: string): string {
  return (r.path && termForPath(r.path, rules, variant)?.term) || r.description;
}

/**
 * The relationship a correction is saved for. Where the suggestion does not depend on
 * who is elder ("grandfather's elder sister's son"), neither does the correction, so
 * it need not be made once for elder and once for younger; where it does (ताऊ, चाचा),
 * it is kept to the one corrected.
 */
export function termTarget(path: KinPath, variant: string): { key: string; description: string } {
  const loose: KinPath = { ...path, steps: path.steps.map((s) => (isSibling(s) ? { ...s, age: 'u' as const } : s)) };
  const word = (p: KinPath): string | null => termForPath(p, rules, variant)?.term ?? null;
  const target = pathKey(loose) !== pathKey(path) && word(loose) === word(path) ? loose : path;
  return { key: pathKey(target), description: describePath(target, rules.fallback, variant) };
}

function overrideFor(state: TreeState, userId: UserId, scope: TermScope, key: string, variant: string): TermOverride | null {
  const mine = (o: TermOverride): boolean => (scope === 'family' ? o.scope === 'family' : o.scope !== 'family' && o.scope.userId === userId);
  const all = Object.values(state.termOverrides).filter((o) => o.deletedAt === undefined && o.path === key && mine(o) && variantsMatch(o.variant, variant));
  // The one the engine uses: the exact variant id first.
  return all.find((o) => o.variant === variant) ?? all[0] ?? null;
}

/** The record in `scope` that names this relationship now: for exactly this path, the one that answered, or the one a correction would make. */
function currentOverride(state: TreeState, userId: UserId, scope: TermScope, r: KinshipResult & { path: KinPath }, variant: string): TermOverride | null {
  for (const key of [pathKey(r.path), r.overridePath, termTarget(r.path, variant).key]) {
    const o = key === undefined ? null : overrideFor(state, userId, scope, key, variant);
    if (o) return o;
  }
  return null;
}

const hasPath = (r: KinshipResult): r is KinshipResult & { path: KinPath } => r.path !== null;

const single = (ops: OpBody[]): OpBody | null => (ops.length === 0 ? null : ops.length === 1 ? (ops[0] as OpBody) : { type: 'batch', ops });

/**
 * Saves `term` for the relationship, for the whole tree or for this user only. Null when
 * that is what it is called already. A word saved for everyone also replaces the user's own
 * word for it, which would otherwise keep hiding it from them.
 */
export function saveTermOp(ctx: OpCtx, role: Role | null, r: KinshipResult, variant: string, scope: TermScope, term: string): OpBody | null {
  const word = term.trim().replace(/\s+/g, ' ').slice(0, MAX_TERM);
  if (!hasPath(r) || word === '') return null;
  const ops: OpBody[] = [];
  const existing = currentOverride(ctx.state, ctx.userId, scope, r, variant);
  if (existing) {
    if (existing.term !== word) ops.push({ type: 'entity.patch', entity: 'termOverride', id: existing.id, patch: { term: word } });
  } else if (word !== (scope === 'family' ? suggestedTerm(r, variant) : r.label)) {
    const id: Id = (ctx.newId ?? (() => crypto.randomUUID()))();
    ops.push({
      type: 'entity.put',
      entity: 'termOverride',
      value: { id, scope: scope === 'family' ? 'family' : { userId: ctx.userId }, path: termTarget(r.path, variant).key, variant, term: word },
    });
  }
  const own = scope === 'family' && canEditOthers(role) ? currentOverride(ctx.state, ctx.userId, 'me', r, variant) : null;
  if (own) ops.push({ type: 'entity.delete', entity: 'termOverride', id: own.id });
  return single(ops);
}

/** Goes back to the word used without the correction that applies now (one's own first, then the family's). Null when there is none. */
export function resetTermOp(state: TreeState, userId: UserId, r: KinshipResult, variant: string): OpBody | null {
  if (!hasPath(r)) return null;
  const scope: TermScope | null = r.source === 'override-user' ? 'me' : r.source === 'override-family' ? 'family' : null;
  const o = scope && currentOverride(state, userId, scope, r, variant);
  return o ? { type: 'entity.delete', entity: 'termOverride', id: o.id } : null;
}

/** A stored path key ("F.F.Z.S") in words, for the review list; null when it is not one this app writes. */
export function describeKey(key: string, variant: string): string | null {
  const steps: KinStep[] = [];
  for (const [i, token] of key.split('.').entries()) {
    const m = /^([ey]?)(F|M|P|S|D|C|B|Z|Sb|H|W|Sp)$/.exec(token);
    if (!m) return null;
    const code = m[2] as StepCode;
    const step = { code, personId: `${i}` } as KinStep;
    steps.push(isSibling(step) ? { ...step, age: (m[1] || 'u') as 'e' | 'y' | 'u' } : step);
  }
  return describePath({ viewerId: '', targetId: '', viewerSex: 'unknown', targetSex: 'unknown', steps }, rules.fallback, variant);
}

export const languageTag = (variant: string): string => (bareVariant(variant) === 'en-IN' ? 'en' : bareVariant(variant));
