/**
 * Review tables for native speakers: one row per kinship rule, showing the
 * term each variant actually produces for that rule's path, where the term
 * comes from, and how confident we are in it. REVIEW.md is generated from
 * these rows, so the document cannot drift from pack.json.
 *
 * Confidence is read from the rule's note. Convention:
 *   "needs native-speaker review (mr: low; hi: medium): free text"
 * Variants named in the parentheses get the stated confidence ("low" when
 * the level is not high/medium/low); the others, and every rule without such
 * a note, are "high". A review note without the list marks every variant "low".
 */
import type { Sex } from '@ft/core';
import {
  STEP_CODES,
  checkPattern,
  describePath,
  ruleMatches,
  variantCandidates,
  type AgeMark,
  type KinPath,
  type KinStep,
  type KinshipRule,
  type StepCode,
} from '@ft/kinship';
import type { CulturePack } from '@ft/packs';

export type Confidence = 'high' | 'medium' | 'low';

export const REVIEW_NOTE_PREFIX = 'needs native-speaker review';

const CONFIDENCES: ReadonlySet<string> = new Set<Confidence>(['high', 'medium', 'low']);

const bare = (variant: string): string => variant.slice(variant.indexOf('/') + 1);

/** Confidence of a rule's terms for one variant, from the note convention above. */
export function noteConfidence(note: string | undefined, variant: string): Confidence {
  if (note === undefined || !note.trimStart().toLowerCase().startsWith(REVIEW_NOTE_PREFIX)) return 'high';
  const rest = note.trimStart().slice(REVIEW_NOTE_PREFIX.length);
  const list = /^\s*\(([^)]*)\)/.exec(rest);
  if (!list) return 'low';
  const wanted = bare(variant);
  for (const entry of (list[1] ?? '').split(';')) {
    const m = /^\s*([^:\s]+)\s*:\s*(\w+)\s*$/.exec(entry);
    if (!m || m[1] !== wanted) continue;
    const level = (m[2] ?? '').toLowerCase();
    // A listed variant with an unreadable level ("mr: lwo") is still flagged, so it must not read as high.
    return CONFIDENCES.has(level) ? (level as Confidence) : 'low';
  }
  return 'high';
}

/** Group aliases resolve to the sex-neutral code, so an example never satisfies an earlier, sex-specific rule. */
const NEUTRAL: Readonly<Record<string, StepCode>> = { Par: 'P', Ch: 'C', Sib: 'Sb', Spo: 'Sp' };
const SIBLINGS: ReadonlySet<StepCode> = new Set<StepCode>(['B', 'Z', 'Sb']);
const PARENTS: ReadonlySet<StepCode> = new Set<StepCode>(['F', 'M', 'P']);
const CHILDREN: ReadonlySet<StepCode> = new Set<StepCode>(['S', 'D', 'C']);
const MALE: ReadonlySet<StepCode> = new Set<StepCode>(['F', 'S', 'B', 'H']);
const FEMALE: ReadonlySet<StepCode> = new Set<StepCode>(['M', 'D', 'Z', 'W']);

const isStepCode = (s: string): s is StepCode => (STEP_CODES as readonly string[]).includes(s);

function exampleStep(token: string, index: number): KinStep {
  let word = token.trim();
  // A group "(F|M)" is represented by its first alternative; "*" (any one step) by a neutral parent.
  if (word.startsWith('(')) word = (word.slice(1, -1).split('|')[0] ?? '').trim();
  if (word === '*') word = 'P';
  let age: AgeMark | undefined;
  const aged = /^([eyu])(B|Z|Sb|Sib)$/.exec(word);
  if (aged) {
    age = aged[1] as AgeMark;
    word = aged[2] as string;
  }
  const code = NEUTRAL[word] ?? word;
  if (!isStepCode(code)) throw new Error(`@ft/pack-india: cannot build an example for step "${token}"`);
  const personId = `p${index + 1}`;
  if (SIBLINGS.has(code)) return { code, age: age ?? 'u', link: 'birth', personId };
  if (PARENTS.has(code) || CHILDREN.has(code)) return { code, link: 'birth', personId };
  return { code, link: 'union', personId };
}

const sexOf = (code: StepCode | undefined): Sex =>
  code === undefined ? 'unknown' : MALE.has(code) ? 'male' : FEMALE.has(code) ? 'female' : 'unknown';

/**
 * The most generic concrete path a rule's pattern matches: aliases become the
 * sex-neutral code, unmarked siblings have unknown age, and the viewer's sex
 * is the rule's condition or "unknown". Earlier, more specific rules therefore
 * do not catch it unless they really shadow the rule. Throws on an invalid pattern.
 */
export function examplePath(rule: KinshipRule): KinPath {
  const err = checkPattern(rule.pattern);
  if (err !== null) throw new Error(`@ft/pack-india: ${err}`);
  const steps = rule.pattern.split('.').map(exampleStep);
  return {
    viewerId: 'viewer',
    targetId: steps.at(-1)?.personId ?? 'viewer',
    viewerSex: rule.when?.viewerSex ?? 'unknown',
    targetSex: rule.when?.targetSex ?? sexOf(steps.at(-1)?.code),
    steps,
  };
}

/** The term a rule gives a variant: own keys only, variant fallback ("en-IN" → "en"), blanks skipped (as @ft/kinship). */
function termIn(rule: KinshipRule, variant: string): string | undefined {
  for (const key of variantCandidates(variant)) {
    if (!Object.prototype.hasOwnProperty.call(rule.terms, key)) continue;
    const term = rule.terms[key];
    if (typeof term === 'string' && term.trim() !== '') return term;
  }
  return undefined;
}

export interface ReviewCell {
  /** Term the engine gives this variant for the row's path, or null when it falls back to a description. */
  term: string | null;
  /** Index of the rule that produced the term (it may be a later, more general rule). */
  ruleIndex: number | null;
  /** Confidence of the producing rule for this variant; null when there is no term. */
  confidence: Confidence | null;
  /** The composed description of the path in this variant. */
  description: string;
}

export interface ReviewRow {
  /** 0-based index of the rule in pack.kinship.rules. */
  index: number;
  pattern: string;
  /** "" or e.g. "viewer female". */
  condition: string;
  /** English gloss of the row's example path. */
  meaning: string;
  path: KinPath;
  /** Keyed by variant id. */
  cells: Record<string, ReviewCell>;
  note?: string;
}

function conditionText(rule: KinshipRule): string {
  const parts: string[] = [];
  if (rule.when?.viewerSex !== undefined) parts.push(`viewer ${rule.when.viewerSex}`);
  if (rule.when?.targetSex !== undefined) parts.push(`target ${rule.when.targetSex}`);
  return parts.join(', ');
}

/** Pure. One row per kinship rule of `pack`, in rule order. */
export function reviewRows(pack: CulturePack): ReviewRow[] {
  const { rules, fallback } = pack.kinship;
  const english = pack.variants.find((v) => bare(v.id).startsWith('en'))?.id ?? 'en';
  return rules.map((rule, index) => {
    const path = examplePath(rule);
    const cells: Record<string, ReviewCell> = {};
    for (const v of pack.variants) {
      let hit: { term: string; ruleIndex: number } | undefined;
      for (let j = 0; j < rules.length && hit === undefined; j++) {
        const candidate = rules[j] as KinshipRule;
        if (!ruleMatches(candidate, path)) continue;
        const term = termIn(candidate, v.id);
        if (term !== undefined) hit = { term, ruleIndex: j };
      }
      cells[v.id] = {
        term: hit?.term ?? null,
        ruleIndex: hit?.ruleIndex ?? null,
        confidence: hit ? noteConfidence(rules[hit.ruleIndex]?.note, v.id) : null,
        description: describePath(path, fallback, v.id),
      };
    }
    const row: ReviewRow = { index, pattern: rule.pattern, condition: conditionText(rule), meaning: describePath(path, fallback, english), path, cells };
    if (rule.note !== undefined) row.note = rule.note;
    return row;
  });
}

/** Markdown table cells must not contain "|" or line breaks. */
const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** Pure. The review table as GitHub-flavoured Markdown (no trailing newline). */
export function reviewTableMarkdown(pack: CulturePack): string {
  const rows = reviewRows(pack);
  const rules = pack.kinship.rules;
  const variants = pack.variants;
  const header = [
    '#',
    'Path',
    'Meaning',
    ...variants.map((v) => `${v.label.en} (${v.id})`),
    `Confidence (${variants.map((v) => v.id).join(' / ')})`,
    'Notes',
  ];
  const lines = [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`];
  for (const row of rows) {
    const path = `\`${row.pattern}\`${row.condition ? ` (${row.condition})` : ''}`;
    const terms = variants.map((v) => {
      const c = row.cells[v.id] as ReviewCell;
      if (c.term === null) return `— *${c.description}*`;
      if (c.ruleIndex !== null && c.ruleIndex !== row.index) return `${c.term} (via #${c.ruleIndex + 1} \`${rules[c.ruleIndex]?.pattern ?? ''}\`)`;
      return c.term;
    });
    const confidence = variants.map((v) => row.cells[v.id]?.confidence ?? '—').join(' / ');
    lines.push(`| ${[String(row.index + 1), path, row.meaning, ...terms, confidence, row.note ?? ''].map(cell).join(' | ')} |`);
  }
  return lines.join('\n');
}
