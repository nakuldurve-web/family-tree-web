/**
 * Review tables for native speakers: one row per kinship rule, showing the
 * term each variant actually produces for that rule's path, where the term
 * comes from, and how confident we are in it. REVIEW.md is generated from
 * these rows, so the document cannot drift from pack.json.
 *
 * Confidence comes from the rule's structured review field
 * (`review.confidence`, per variant; see ruleConfidence). Packs written
 * before that field existed kept it in the note, and that convention is still
 * read when the review field does not name the variant:
 *   "needs native-speaker review (mr: low; hi: medium): free text"
 * Variants named in the parentheses get the stated confidence ("low" when
 * the level is not high/medium/low); the others, and every rule without such
 * a note, are "high". A review note without the list marks every variant "low".
 */
import type { ParentLinkKind, Sex, UnionKind, UnionStatus } from '@ft/core';
import {
  STEP_CODES,
  checkPattern,
  describePath,
  ruleMatches,
  stepWords,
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
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isConfidence = (v: unknown): v is Confidence => typeof v === 'string' && CONFIDENCES.has(v);

/**
 * Confidence of a rule's terms for one variant: the rule's
 * `review.confidence` for the variant (tried as given, then bare and by
 * language: "india/en-IN" → "en-IN" → "en"); else, for a disputed rule,
 * "low"; else the note convention (noteConfidence), which is "high" for a
 * rule without a review note.
 */
export function ruleConfidence(rule: KinshipRule, variant: string): Confidence {
  const review: unknown = rule.review;
  if (typeof review === 'object' && review !== null) {
    const confidence: unknown = (review as { confidence?: unknown }).confidence;
    if (typeof confidence === 'object' && confidence !== null) {
      for (const key of variantCandidates(variant)) {
        if (!hasOwn(confidence, key)) continue;
        const level: unknown = (confidence as Record<string, unknown>)[key];
        if (isConfidence(level)) return level;
      }
    }
    if ((review as { status?: unknown }).status === 'disputed') return 'low';
  }
  return noteConfidence(rule.note, variant);
}

/** Confidence of a rule's terms for one variant, from the note convention above (packs without a review field). */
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

const LINK_KINDS: ReadonlySet<string> = new Set<ParentLinkKind>(['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown']);
/** A union status each spouse qualifier stands for ("~former" is divorced, annulled or ended). */
const STATUS_OF: Readonly<Record<string, UnionStatus>> = { current: 'current', former: 'divorced', widowed: 'widowed' };
/** A union kind each kind qualifier stands for ("~married" is a marriage or a partnership). */
const KIND_OF: Readonly<Record<string, UnionKind>> = { engaged: 'engagement', married: 'marriage' };

/**
 * Splits "eB~half" into the word and its qualifiers, "H~engaged~former" into "H" and
 * ["engaged", "former"] (spaces around "~" allowed, as in patterns).
 */
function splitQualifiers(text: string): { word: string; quals: string[] } {
  const [word = '', ...quals] = text.split('~').map((part) => part.trim());
  return { word, quals };
}

/**
 * The word and qualifiers that represent one (already validated) pattern token:
 * a group "(F~step|M)~x" by its first alternative, with that alternative's own
 * qualifiers or else the group's.
 */
function tokenParts(token: string): { word: string; quals: string[] } {
  const text = token.trim();
  if (!text.startsWith('(')) return splitQualifiers(text);
  const close = text.lastIndexOf(')');
  const first = splitQualifiers(text.slice(1, close).split('|')[0] ?? '');
  const groupQuals = splitQualifiers(`x${text.slice(close + 1)}`).quals;
  return { word: first.word, quals: first.quals.length > 0 ? first.quals : groupQuals };
}

/**
 * The step its qualifiers ask for: link kind, half flag, union status or union kind.
 * A broken engagement ("~engaged~former") is recorded as ended, the status an engagement
 * that was broken off has; "~former" alone stays a divorce.
 */
function qualified(step: KinStep, quals: readonly string[]): KinStep {
  let out = step;
  for (const qual of quals) {
    if (qual === 'half' || qual === 'full') out = { ...out, half: qual === 'half' };
    else if (STATUS_OF[qual] !== undefined) out = { ...out, unionStatus: qual === 'former' && quals.includes('engaged') ? 'ended' : (STATUS_OF[qual] as UnionStatus) };
    else if (KIND_OF[qual] !== undefined) out = { ...out, unionKind: KIND_OF[qual] as UnionKind };
    // "~nonbirth" is any kind except birth and unknown: the first such kind stands for it.
    else if (qual === 'nonbirth') out = { ...out, link: 'adoptive' };
    else if (LINK_KINDS.has(qual)) out = { ...out, link: qual as ParentLinkKind };
  }
  return out;
}

function exampleStep(token: string, index: number): KinStep {
  // A group is represented by its first alternative (tokenParts); "*" (any one step) by a neutral parent.
  const { word: written, quals } = tokenParts(token);
  let word = written === '*' ? 'P' : written;
  let age: AgeMark | undefined;
  const aged = /^([eyu])(B|Z|Sb|Sib)$/.exec(word);
  if (aged) {
    age = aged[1] as AgeMark;
    word = aged[2] as string;
  }
  const code = NEUTRAL[word] ?? word;
  if (!isStepCode(code)) throw new Error(`@ft/pack-india: cannot build an example for step "${token}"`);
  const personId = `p${index + 1}`;
  if (SIBLINGS.has(code)) return qualified({ code, age: age ?? 'u', link: 'birth', personId }, quals);
  if (PARENTS.has(code) || CHILDREN.has(code)) return qualified({ code, link: 'birth', personId }, quals);
  return qualified({ code, link: 'union', personId }, quals);
}

const sexOf = (code: StepCode | undefined): Sex =>
  code === undefined ? 'unknown' : MALE.has(code) ? 'male' : FEMALE.has(code) ? 'female' : 'unknown';

/**
 * The most generic concrete path a rule's pattern matches: aliases become the
 * sex-neutral code, unmarked siblings have unknown age, and the viewer's sex
 * is the rule's condition or "unknown". Unqualified steps are birth links,
 * full siblings and spouses without a recorded union status or kind; a
 * qualified step gets what its qualifiers ask for ("F~step" a step link,
 * "Sib~half" a half flag, "H~former" a divorce, "H~engaged" an engagement,
 * "H~engaged~former" an engagement that ended). Earlier, more specific rules
 * therefore do not catch it unless they really shadow the rule. Throws on an
 * invalid pattern.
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
  /** Term the engine gives this variant for the row's path, or null when it shows the description. */
  term: string | null;
  /**
   * Index of the rule that produced the term (it may be a later, more general rule), or of the
   * describe rule that chose the description; null when no rule applies.
   */
  ruleIndex: number | null;
  /** Confidence of that rule for this variant; null when no rule applies. */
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

/** What a qualifier says, for the meaning column ("father [step link]"). */
const QUALIFIER_GLOSS: Readonly<Record<string, string>> = {
  birth: 'birth link',
  adoptive: 'adoptive link',
  step: 'step link',
  foster: 'foster link',
  dattak: 'dattak link',
  unknown: 'link kind unknown',
  nonbirth: 'adoptive, step, foster or dattak link',
  half: 'half',
  full: 'full',
};

/** The union a spouse step's qualifiers describe: "current marriage", "engagement", "broken engagement". */
function unionGloss(quals: readonly string[]): string | undefined {
  const kind = quals.find((q) => KIND_OF[q] !== undefined);
  const status = quals.find((q) => STATUS_OF[q] !== undefined);
  if (kind === undefined && status === undefined) return undefined;
  const noun = kind === 'engaged' ? 'engagement' : kind === 'married' ? 'marriage or partnership' : 'marriage';
  if (status === 'current') return `current ${noun}`;
  if (status === 'former') return kind === 'engaged' ? 'broken engagement' : `former ${noun}`;
  if (status === 'widowed') return `${noun} ended by death`;
  return noun;
}

/**
 * English gloss of a rule's example path, with its qualifiers and wildcards in brackets:
 * "father [step link]", "husband's son [husband: former marriage]",
 * "fiancé(e)'s parent [fiancé(e): engagement; parent: any one step]".
 */
function meaningOf(rule: KinshipRule, path: KinPath, fallback: CulturePack['kinship']['fallback'], english: string): string {
  const words = stepWords(path, fallback, english);
  const notes: string[] = [];
  // "*" is shown as a parent (examplePath); one note after the qualifiers says what it stands for.
  let wildcard: string | undefined;
  rule.pattern.split('.').forEach((token, i) => {
    const { word, quals } = tokenParts(token);
    if (word === '*') {
      wildcard = words.length === 1 ? 'any one step' : `${words[i] ?? ''}: any one step`;
      return;
    }
    if (quals.length === 0) return;
    const gloss = unionGloss(quals) ?? quals.map((q) => QUALIFIER_GLOSS[q] ?? q).join(', ');
    notes.push(words.length === 1 ? gloss : `${words[i] ?? ''}: ${gloss}`);
  });
  if (wildcard !== undefined) notes.push(wildcard);
  const description = describePath(path, fallback, english, { literal: true });
  return notes.length === 0 ? description : `${description} [${notes.join('; ')}]`;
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
      // As the engine decides: the first matching rule with a term, or a describe rule, which ends the search.
      let hit: { term: string | null; ruleIndex: number } | undefined;
      for (let j = 0; j < rules.length && hit === undefined; j++) {
        const candidate = rules[j] as KinshipRule;
        if (!ruleMatches(candidate, path)) continue;
        const term = termIn(candidate, v.id);
        if (term !== undefined) hit = { term, ruleIndex: j };
        else if (candidate.describe === true) hit = { term: null, ruleIndex: j };
      }
      cells[v.id] = {
        term: hit?.term ?? null,
        ruleIndex: hit?.ruleIndex ?? null,
        confidence: hit ? ruleConfidence(rules[hit.ruleIndex] as KinshipRule, v.id) : null,
        description: describePath(path, fallback, v.id),
      };
    }
    const row: ReviewRow = { index, pattern: rule.pattern, condition: conditionText(rule), meaning: meaningOf(rule, path, fallback, english), path, cells };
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
      const via = c.ruleIndex !== null && c.ruleIndex !== row.index ? ` (via #${c.ruleIndex + 1} \`${rules[c.ruleIndex]?.pattern ?? ''}\`)` : '';
      if (c.term === null) return `— *${c.description}*${via}`;
      return `${c.term}${via}`;
    });
    // A rule's own review status, when a reviewer has moved it on from "draft".
    const status = rules[row.index]?.review?.status;
    const marker = status === 'reviewed' || status === 'disputed' ? ` (${status})` : '';
    const confidence = variants.map((v) => row.cells[v.id]?.confidence ?? '—').join(' / ') + marker;
    lines.push(`| ${[String(row.index + 1), path, row.meaning, ...terms, confidence, row.note ?? ''].map(cell).join(' | ')} |`);
  }
  return lines.join('\n');
}
