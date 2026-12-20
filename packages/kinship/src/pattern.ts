/**
 * Rule-pattern compiler (grammar in types.ts).
 *
 * A pattern compiles to one matcher per dot-separated token and matches a path
 * only when the path has exactly as many steps and each step satisfies its
 * token. There is no variable-length wildcard: "*" is exactly one step.
 *
 * Accepted beyond the bare grammar: whitespace around tokens, "|", "(", ")"
 * and "~"; an age mark before the "Sib" alias ("eSib" = elder sibling of any sex).
 *
 * Qualifiers ("~step", "~half", "~former", "~engaged") narrow one step by its
 * link kind (parent, child and sibling steps), half-sibling flag, union status
 * or union kind. They are checked at compile time against the codes they
 * follow, so "B~former" is an error rather than a rule that silently never
 * matches. A step takes one qualifier, except that a spouse step may combine a
 * union kind with a union status ("H~engaged~former", a broken engagement).
 */
import { ALIASES, CHILD_CODES, FORMER_STATUSES, LINK_KINDS, PARENT_CODES, SIBLING_CODES, SPOUSE_CODES, STEP_CODES, ageOf, isSex, isStepCode } from './codes';
import { reviewProblems } from './review';
import type { AgeMark, KinPath, KinStep, KinshipRule, StepCode } from './types';

/** Which steps a qualifier can follow: link kinds on every step that has one (parent, child, sibling). */
type QualifierScope = 'linked' | 'sibling' | 'spouse';

/**
 * What a spouse qualifier is about. A spouse step may carry one of each ("H~engaged~former");
 * every other step takes a single qualifier.
 */
type SpouseAspect = 'status' | 'kind';

interface Qualifier {
  /** As written after "~"; a combined qualifier joins its parts, kind first ("engaged~former"). */
  readonly name: string;
  readonly scope: QualifierScope;
  readonly test: (step: KinStep) => boolean;
  /** Spouse qualifiers only. */
  readonly aspect?: SpouseAspect;
}

interface Alternative {
  /** null = any step ("*"). */
  codes: ReadonlySet<StepCode> | null;
  /** undefined = any age. */
  age?: AgeMark;
  /** undefined = any link kind / half flag / union status. */
  qual?: Qualifier;
  /** The word as written, for error messages. */
  word: string;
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
const ANY: TokenMatcher = [{ codes: null, word: '*' }];
const VOCABULARY = `codes ${STEP_CODES.join(' ')}; groups Par Ch Sib Spo; "*" for any one step`;

/** Not a non-birth link: birth, unknown, and the spouse marker of a malformed step. */
const NOT_NON_BIRTH: ReadonlySet<string> = new Set(['birth', 'unknown', 'union']);
/** An adoptive, step, foster or dattak link (a missing link counts as unknown). */
const isNonBirthLink = (s: KinStep): boolean => s.link !== undefined && !NOT_NON_BIRTH.has(s.link);
/** Union kinds that "~married" stands for: a marriage or a partnership (not an engagement, not unknown). */
const MARRIED: ReadonlySet<string> = new Set(['marriage', 'partnership']);

const QUALIFIERS: ReadonlyMap<string, Qualifier> = new Map<string, Qualifier>([
  // A step without a link counts as unknown, as normalizePath records it. Sibling steps carry
  // the link through the shared parent, so "B~step" is a step-sibling recorded through a step link.
  ...LINK_KINDS.map((kind): [string, Qualifier] => [kind, { name: kind, scope: 'linked', test: (s) => (s.link ?? 'unknown') === kind }]),
  ['nonbirth', { name: 'nonbirth', scope: 'linked', test: isNonBirthLink }],
  ['half', { name: 'half', scope: 'sibling', test: (s) => s.half === true }],
  // A full sibling shares both birth parents: not half, and not reached through a non-birth link.
  ['full', { name: 'full', scope: 'sibling', test: (s) => s.half !== true && !isNonBirthLink(s) }],
  ['current', { name: 'current', scope: 'spouse', aspect: 'status', test: (s) => s.unionStatus === 'current' }],
  ['former', { name: 'former', scope: 'spouse', aspect: 'status', test: (s) => s.unionStatus !== undefined && FORMER_STATUSES.has(s.unionStatus) }],
  ['widowed', { name: 'widowed', scope: 'spouse', aspect: 'status', test: (s) => s.unionStatus === 'widowed' }],
  // The union's kind. Unrecorded and unknown kinds match neither, only unqualified spouse tokens.
  ['engaged', { name: 'engaged', scope: 'spouse', aspect: 'kind', test: (s) => s.unionKind === 'engagement' }],
  ['married', { name: 'married', scope: 'spouse', aspect: 'kind', test: (s) => s.unionKind !== undefined && MARRIED.has(s.unionKind) }],
]);

const aspectNames = (aspect: SpouseAspect): string =>
  [...QUALIFIERS.values()].filter((q) => q.aspect === aspect).map((q) => `~${q.name}`).join(', ');
const COMBINE_HINT = `a spouse step may combine one union kind (${aspectNames('kind')}) with one union status (${aspectNames('status')})`;

/** A union kind and a union status on one spouse step, as one qualifier: both must hold. */
function combine(a: Qualifier, b: Qualifier): Qualifier | null {
  if (a.aspect === undefined || b.aspect === undefined || a.aspect === b.aspect) return null;
  const [kind, status] = a.aspect === 'kind' ? [a, b] : [b, a];
  return { name: `${kind.name}~${status.name}`, scope: 'spouse', test: (s) => kind.test(s) && status.test(s) };
}

const SCOPES: Readonly<Record<QualifierScope, { codes: ReadonlySet<StepCode>; text: string }>> = {
  linked: { codes: new Set([...PARENT_CODES, ...CHILD_CODES, ...SIBLING_CODES]), text: 'parent, child and sibling steps (F M P S D C B Z Sb, Par, Ch, Sib)' },
  sibling: { codes: SIBLING_CODES, text: 'sibling steps (B Z Sb, Sib)' },
  spouse: { codes: SPOUSE_CODES, text: 'spouse steps (H W Sp, Spo)' },
};

const QUALIFIER_LIST = (['linked', 'sibling', 'spouse'] as const)
  .map((scope) => `${SCOPES[scope].text.replace(/ \(.*\)$/, '')}: ${[...QUALIFIERS.values()].filter((q) => q.scope === scope).map((q) => q.name).join(' ')}`)
  .join('; ');

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z]/.test(c);
const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

function resolveWord(word: string, at: number): Alternative | string {
  if (isStepCode(word)) return { codes: new Set([word]), word };
  const alias = ALIASES.get(word);
  if (alias) return { codes: alias, word };
  const mark = word[0] ?? '';
  const rest = word.slice(1);
  if (AGE_MARKS.has(mark) && rest !== '') {
    if (SIBLING_WORDS.has(rest)) {
      const codes = rest === 'Sib' ? SIBLING_CODES : new Set([rest as StepCode]);
      return { codes, age: mark as AgeMark, word };
    }
    if (isStepCode(rest) || ALIASES.has(rest)) return `age mark "${mark}" at position ${at} is only allowed before B, Z, Sb or Sib, not "${rest}"`;
  }
  return `unknown step "${word}" at position ${at} (${VOCABULARY})`;
}

/** The alternative with `qual` attached, or an error when the qualifier does not apply to its codes. */
function qualify(alt: Alternative, qual: Qualifier, at: number): Alternative | string {
  const scope = SCOPES[qual.scope];
  for (const code of alt.codes ?? []) {
    if (!scope.codes.has(code)) return `qualifier "~${qual.name}" at position ${at} applies only to ${scope.text}, not "${alt.word}"`;
  }
  return { ...alt, qual };
}

function parse(src: string): CompileResult {
  let pos = 0;
  const fail = (msg: string): CompileResult => ({ ok: false, error: `invalid pattern "${src}": ${msg}` });
  const skipSpace = (): void => {
    while (isSpace(src[pos])) pos++;
  };
  /**
   * Reads one "~kind" at `pos` (spaces allowed around "~"), or returns null and
   * leaves `pos` untouched when there is none. `at` is the 1-based position of the "~".
   */
  const oneQualifier = (): { qual: Qualifier; at: number } | null | string => {
    const save = pos;
    skipSpace();
    if (src[pos] !== '~') {
      pos = save;
      return null;
    }
    const at = pos + 1;
    pos++;
    skipSpace();
    const start = pos;
    while (isLetter(src[pos])) pos++;
    const name = src.slice(start, pos);
    if (name === '') return `missing qualifier after "~" at position ${at}`;
    const qual = QUALIFIERS.get(name);
    if (qual === undefined) return `unknown qualifier "~${name}" at position ${at} (${QUALIFIER_LIST})`;
    return { qual, at };
  };
  /**
   * Reads the optional qualifiers of one step: none, one, or a spouse step's union kind
   * together with its union status ("~engaged~former", either order). `at` is the position
   * of the first "~", where scope errors are reported.
   */
  const qualifier = (): { qual: Qualifier; at: number } | null | string => {
    const first = oneQualifier();
    if (first === null || typeof first === 'string') return first;
    const save = pos;
    skipSpace();
    if (src[pos] !== '~') {
      pos = save;
      return first;
    }
    const tooMany = (at: number): string =>
      `only one qualifier per step (position ${at})${first.qual.aspect !== undefined ? `; ${COMBINE_HINT}` : ''}`;
    const secondAt = pos + 1;
    const second = oneQualifier();
    if (typeof second === 'string') return second;
    const both = second === null ? null : combine(first.qual, second.qual);
    if (both === null) return tooMany(secondAt);
    const after = pos;
    skipSpace();
    if (src[pos] === '~') return tooMany(pos + 1);
    pos = after;
    return { qual: both, at: first.at };
  };
  /** Reads one atom ([age] code or alias, then an optional qualifier) at `pos`; returns an Alternative or an error message. */
  const atom = (inGroup: boolean): Alternative | string => {
    const start = pos;
    while (isLetter(src[pos])) pos++;
    if (pos > start) {
      const alt = resolveWord(src.slice(start, pos), start + 1);
      if (typeof alt === 'string') return alt;
      const q = qualifier();
      if (typeof q === 'string') return q;
      return q === null ? alt : qualify(alt, q.qual, q.at);
    }
    const c = src[pos];
    if (c === undefined) return inGroup ? 'unclosed "(" at end of pattern' : 'pattern ends with "."; expected a step after it';
    if (c === '~') return `"~" at position ${pos + 1} must follow a step code or a group, as in "F~step"`;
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
      const q = qualifier();
      if (typeof q === 'string') return fail(q);
      if (q !== null) {
        const instead = q.qual.scope === 'spouse' ? `"Spo~${q.qual.name}"` : `a group such as "(Par|Ch)~${q.qual.name}"`;
        return fail(`qualifiers cannot be used on "*" (position ${q.at}); use ${instead}`);
      }
      tokens.push(ANY);
    } else if (src[pos] === '(') {
      pos++;
      let alts: Alternative[] = [];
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
      const q = qualifier();
      if (typeof q === 'string') return fail(q);
      if (q !== null) {
        const qualified: Alternative[] = [];
        for (const alt of alts) {
          if (alt.qual !== undefined) return fail(`"${alt.word}~${alt.qual.name}" has a qualifier both inside and after the group (position ${q.at})`);
          const r = qualify(alt, q.qual, q.at);
          if (typeof r === 'string') return fail(r);
          qualified.push(r);
        }
        alts = qualified;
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
  return token.some(
    (alt) =>
      (alt.codes === null || alt.codes.has(step.code)) &&
      (alt.age === undefined || ageOf(step) === alt.age) &&
      (alt.qual === undefined || alt.qual.test(step)),
  );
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
    if (r.describe !== undefined && typeof r.describe !== 'boolean') out.push(`${at}: describe must be true or false`);
    if (hasOwn(r, 'review') && r.review !== undefined) for (const p of reviewProblems(r.review)) out.push(`${at}: ${p}`);
    const terms: unknown = r.terms;
    if (typeof terms !== 'object' || terms === null || Array.isArray(terms)) out.push(`${at}: terms must be an object of variant → term`);
    else {
      const entries = Object.entries(terms as Record<string, unknown>);
      // A describe rule answers with the description, so it needs no terms; any other rule without terms is dead.
      if (entries.length === 0 && r.describe !== true) out.push(`${at}: has no terms`);
      for (const [variant, term] of entries) {
        if (typeof term !== 'string' || term.trim() === '') out.push(`${at}: term for "${variant}" must be a non-empty string`);
      }
    }
  });
  return out;
}
