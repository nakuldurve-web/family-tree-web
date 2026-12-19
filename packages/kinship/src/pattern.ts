/**
 * Rule-pattern compiler (grammar in types.ts).
 *
 * A pattern compiles to one matcher per dot-separated token and matches a path
 * only when the path has exactly as many steps and each step satisfies its
 * token. There is no variable-length wildcard: "*" is exactly one step.
 *
 * Accepted beyond the bare grammar: whitespace around tokens, "|", "(" and ")";
 * an age mark before the "Sib" alias ("eSib" = elder sibling of any sex).
 */
import { ALIASES, SIBLING_CODES, STEP_CODES, ageOf, isSex, isStepCode } from './codes';
import type { AgeMark, KinPath, KinStep, KinshipRule, StepCode } from './types';

interface Alternative {
  /** null = any step ("*"). */
  codes: ReadonlySet<StepCode> | null;
  /** undefined = any age. */
  age?: AgeMark;
}

/** A token matches a step when any of its alternatives does. */
type TokenMatcher = readonly Alternative[];

export interface CompiledPattern {
  source: string;
  tokens: readonly TokenMatcher[];
}

type CompileResult = { ok: true; pattern: CompiledPattern } | { ok: false; error: string };

const AGE_MARKS: ReadonlySet<string> = new Set(['e', 'y', 'u']);
const SIBLING_WORDS: ReadonlySet<string> = new Set(['B', 'Z', 'Sb', 'Sib']);
const ANY: TokenMatcher = [{ codes: null }];
const VOCABULARY = `codes ${STEP_CODES.join(' ')}; groups Par Ch Sib Spo; "*" for any one step`;

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z]/.test(c);
const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

function resolveWord(word: string, at: number): Alternative | string {
  if (isStepCode(word)) return { codes: new Set([word]) };
  const alias = ALIASES.get(word);
  if (alias) return { codes: alias };
  const mark = word[0] ?? '';
  const rest = word.slice(1);
  if (AGE_MARKS.has(mark) && rest !== '') {
    if (SIBLING_WORDS.has(rest)) {
      const codes = rest === 'Sib' ? SIBLING_CODES : new Set([rest as StepCode]);
      return { codes, age: mark as AgeMark };
    }
    if (isStepCode(rest) || ALIASES.has(rest)) return `age mark "${mark}" at position ${at} is only allowed before B, Z, Sb or Sib, not "${rest}"`;
  }
  return `unknown step "${word}" at position ${at} (${VOCABULARY})`;
}

function parse(src: string): CompileResult {
  let pos = 0;
  const fail = (msg: string): CompileResult => ({ ok: false, error: `invalid pattern "${src}": ${msg}` });
  const skipSpace = (): void => {
    while (isSpace(src[pos])) pos++;
  };
  /** Reads one atom ([age] code or alias) at `pos`; returns an Alternative or an error message. */
  const atom = (inGroup: boolean): Alternative | string => {
    const start = pos;
    while (isLetter(src[pos])) pos++;
    if (pos > start) {
      return resolveWord(src.slice(start, pos), start + 1);
    }
    const c = src[pos];
    if (c === undefined) return inGroup ? 'unclosed "(" at end of pattern' : 'pattern ends with "."; expected a step after it';
    if (inGroup && c === '*') return `"*" cannot be used inside a group (position ${pos + 1})`;
    if (c === '(') return `groups cannot be nested (position ${pos + 1})`;
    if (inGroup && (c === '|' || c === ')')) return `empty alternative at position ${pos + 1}`;
    if (c === '.') return `empty step at position ${pos + 1}`;
    return `unexpected "${c}" at position ${pos + 1}`;
  };

  skipSpace();
  if (pos >= src.length) return fail('pattern is empty');
  const tokens: TokenMatcher[] = [];
  for (;;) {
    skipSpace();
    if (src[pos] === '*') {
      pos++;
      tokens.push(ANY);
    } else if (src[pos] === '(') {
      pos++;
      const alts: Alternative[] = [];
      for (;;) {
        skipSpace();
        const a = atom(true);
        if (typeof a === 'string') return fail(a);
        alts.push(a);
        skipSpace();
        const c = src[pos];
        pos++;
        if (c === '|') continue;
        if (c === ')') break;
        if (c === undefined) return fail('unclosed "(" at end of pattern');
        return fail(`unexpected "${c}" at position ${pos}; expected "|" or ")"`);
      }
      tokens.push(alts);
    } else {
      const a = atom(false);
      if (typeof a === 'string') return fail(a);
      tokens.push([a]);
    }
    skipSpace();
    const c = src[pos];
    if (c === undefined) break;
    if (c !== '.') {
      if (c === '|') return fail(`"|" outside a group at position ${pos + 1}; write alternatives as "(F|M)"`);
      return fail(
        isLetter(c) || c === '(' || c === '*'
          ? `missing "." before position ${pos + 1}`
          : `unexpected "${c}" at position ${pos + 1}; expected "."`,
      );
    }
    pos++;
  }
  return { ok: true, pattern: { source: src, tokens } };
}

/**
 * Compiled patterns, keyed by source. Bounded in entries AND in pattern length
 * so that validating arbitrary input cannot pin unbounded memory (each entry
 * holds its source twice, and an error message quotes it again). Real rule
 * patterns are a few dozen characters; longer ones are compiled on every call.
 * Clearing is safe because entries are pure functions of their key.
 */
const cache = new Map<string, CompileResult>();
const CACHE_LIMIT = 1024;
const MAX_CACHED_LENGTH = 256;

function compile(pattern: string): CompileResult {
  const hit = cache.get(pattern);
  if (hit) return hit;
  const result = parse(pattern);
  if (pattern.length > MAX_CACHED_LENGTH) return result;
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(pattern, result);
  return result;
}

/** Number of cached compiled patterns (for tests). */
export function patternCacheSize(): number {
  return cache.size;
}

function stepMatches(token: TokenMatcher, step: KinStep): boolean {
  return token.some((alt) => (alt.codes === null || alt.codes.has(step.code)) && (alt.age === undefined || ageOf(step) === alt.age));
}

function matchCompiled(p: CompiledPattern, steps: readonly KinStep[]): boolean {
  if (p.tokens.length !== steps.length) return false;
  for (let i = 0; i < steps.length; i++) if (!stepMatches(p.tokens[i] as TokenMatcher, steps[i] as KinStep)) return false;
  return true;
}

/** Validate a pattern; returns a readable error message or null. */
export function checkPattern(pattern: string): string | null {
  if (typeof pattern !== 'string') return 'pattern must be a string';
  const r = compile(pattern);
  return r.ok ? null : r.error;
}

/** Compile once and match many times. Throws on an invalid pattern. */
export function compilePattern(pattern: string): (steps: readonly KinStep[]) => boolean {
  if (typeof pattern !== 'string') throw new Error('@ft/kinship: pattern must be a string');
  const r = compile(pattern);
  if (!r.ok) throw new Error(`@ft/kinship: ${r.error}`);
  const p = r.pattern;
  return (steps) => matchCompiled(p, steps);
}

/** Does a rule pattern match these steps (whole path)? Throws on an invalid pattern. */
export function matchPattern(pattern: string, steps: KinStep[]): boolean {
  return compilePattern(pattern)(steps);
}

const CONDITIONS: ReadonlySet<string> = new Set(['viewerSex', 'targetSex']);
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/**
 * `when` conditions against a path. Conditions this engine does not know (a
 * typo such as "viewersex", or one from a newer pack format such as "side")
 * fail closed: ignoring them would turn a guarded rule (a female viewer's
 * "devar") into one that applies to everybody. A JSON null means no conditions.
 */
function conditionsHold(when: unknown, path: KinPath): boolean {
  if (when === undefined || when === null) return true;
  if (typeof when !== 'object' || Array.isArray(when)) return false;
  const w = when as NonNullable<KinshipRule['when']>;
  // A key whose value is undefined is absent (the same as for viewerSex below).
  for (const [k, v] of Object.entries(w)) if (v !== undefined && !CONDITIONS.has(k)) return false;
  if (hasOwn(w, 'viewerSex') && w.viewerSex !== undefined && w.viewerSex !== path.viewerSex) return false;
  if (hasOwn(w, 'targetSex') && w.targetSex !== undefined && w.targetSex !== path.targetSex) return false;
  return true;
}

/**
 * Pattern and `when` conditions of a rule against a path. An invalid pattern
 * or an unknown condition never matches (rule sets are validated with
 * checkRules when loaded, and one bad rule must not take down every label).
 */
export function ruleMatches(rule: KinshipRule, path: KinPath): boolean {
  if (!conditionsHold(rule.when, path)) return false;
  if (typeof rule.pattern !== 'string') return false;
  const r = compile(rule.pattern);
  return r.ok && matchCompiled(r.pattern, path.steps);
}

/** Problems in a rule list, one readable message each (empty when valid). Never throws. */
export function checkRules(rules: readonly KinshipRule[]): string[] {
  if (!Array.isArray(rules)) return ['rules must be an array'];
  const out: string[] = [];
  rules.forEach((rule: unknown, i) => {
    const at = `rule ${i + 1}`;
    if (typeof rule !== 'object' || rule === null) {
      out.push(`${at}: not an object`);
      return;
    }
    const r = rule as Partial<Record<keyof KinshipRule, unknown>>;
    const err = checkPattern(r.pattern as string);
    if (err) out.push(`${at}: ${err}`);
    const when = r.when;
    if (when !== undefined) {
      if (typeof when !== 'object' || when === null || Array.isArray(when)) out.push(`${at}: when must be an object`);
      else {
        for (const [k, v] of Object.entries(when)) {
          if (v !== undefined && !CONDITIONS.has(k)) out.push(`${at}: unknown condition when.${k} (supported: ${[...CONDITIONS].join(', ')})`);
        }
        const w = when as Record<string, unknown>;
        if (w.viewerSex !== undefined && !isSex(w.viewerSex)) out.push(`${at}: when.viewerSex must be female, male, other or unknown`);
        if (w.targetSex !== undefined && !isSex(w.targetSex)) out.push(`${at}: when.targetSex must be female, male, other or unknown`);
      }
    }
    if (r.note !== undefined && typeof r.note !== 'string') out.push(`${at}: note must be a string`);
    const terms: unknown = r.terms;
    if (typeof terms !== 'object' || terms === null || Array.isArray(terms)) out.push(`${at}: terms must be an object of variant → term`);
    else {
      const entries = Object.entries(terms as Record<string, unknown>);
      if (entries.length === 0) out.push(`${at}: has no terms`);
      for (const [variant, term] of entries) {
        if (typeof term !== 'string' || term.trim() === '') out.push(`${at}: term for "${variant}" must be a non-empty string`);
      }
    }
  });
  return out;
}
