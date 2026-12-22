/**
 * Fallback descriptions composed from step words, so the engine always has an
 * answer: ["father", "elder brother", "son"] → "father's elder brother's son".
 *
 * Words and templates are looked up for the variant with fallback ("en-IN" →
 * "en"), then in English, and as a last resort the step code itself is used so
 * a description is never empty for a non-empty path.
 *
 * Composition runs left to right. Each step's possessive template is chosen by
 * the grammatical gender of the possessed {thing}: its word's own `gender` when
 * the pack gives one (Hindi संतान is feminine), else its step's sex; the {owner} is
 * the phrase so far in its oblique form: the owner word's oblique form for the
 * first step, then the phrase built with the oblique template and the oblique
 * word ("वडिलांच्या भावा" in "वडिलांच्या भावाचा मुलगा"). Plain string words and
 * templates have no oblique forms, so they compose exactly as before.
 *
 * Runs of steps the pack has one word for (KinshipFallback.compounds: "F.F" →
 * "grandfather") are said with that word inside a longer path: "grandfather's
 * sister's son". The whole path is never one such word, so the description of a
 * grandfather stays "father's father". Cousins are such words too, so their children are
 * described from the speaker's own generation: "cousin's son".
 *
 * A spouse step whose union is an engagement is described with the pack's
 * engagement word ("H~engaged": fiancé), and a broken engagement with
 * "H~engaged~former" (ex-fiancé) first; a table without them uses its plain
 * spouse word, so packs written before engagement words keep their descriptions.
 */
import { FORMER_STATUSES, genderOf, isEngagedStep, isSiblingStep, type Gender } from './codes';
import type { GenderedTemplates, KinPath, KinStep, KinshipFallback, KinshipPossessive, KinshipWord } from './types';
import { isText, lookupTable, lookupUsable, lookupVariant } from './variants';

type WordTable = KinshipFallback['words'][string];

/** A word, the form it takes as the {owner} of a following possessive, and its own agreement class. */
interface WordForms {
  word: string;
  oblique: string;
  /** The word's own gender (KinshipWord.gender); undefined = the step code decides. */
  gender?: Gender;
}

const DEFAULT_POSSESSIVE = "{owner}'s {thing}";
const DEFAULT_SELF = 'self';
const FALLBACK_LANGUAGE = 'en';

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A word entry the engine uses: a non-blank string, or { word, oblique? } with a non-blank word. */
export function isFallbackWord(v: unknown): v is KinshipWord {
  return isText(v) || (isRecord(v) && isText(v.word));
}

const isGendered = (v: unknown): v is GenderedTemplates => isRecord(v) && isText(v.m) && isText(v.f);

/**
 * A possessive template the engine uses: a non-blank string, or gendered
 * templates with non-blank m and f. Anything else counts as missing, and the
 * lookup moves on (language prefix, English, then "{owner}'s {thing}").
 */
export function isPossessiveTemplate(v: unknown): v is KinshipPossessive {
  return isText(v) || isGendered(v);
}

const GENDERS: ReadonlySet<unknown> = new Set<Gender>(['m', 'f', 'n']);
const isGender = (v: unknown): v is Gender => GENDERS.has(v);

function formsOf(entry: KinshipWord): WordForms {
  if (typeof entry === 'string') return { word: entry, oblique: entry };
  const forms: WordForms = { word: entry.word, oblique: isText(entry.oblique) ? entry.oblique : entry.word };
  if (isGender(entry.gender)) forms.gender = entry.gender;
  return forms;
}

/** Word keys for a step, most specific first (see KinshipFallback.words). */
function wordKeys(step: KinStep): string[] {
  const keys: string[] = [];
  if (isSiblingStep(step) && (step.age === 'e' || step.age === 'y')) keys.push(step.age + step.code);
  if (isEngagedStep(step)) {
    if (step.unionStatus !== undefined && FORMER_STATUSES.has(step.unionStatus)) keys.push(`${step.code}~engaged~former`);
    keys.push(`${step.code}~engaged`);
  }
  keys.push(step.code);
  return keys;
}

function wordFor(step: KinStep, tables: readonly WordTable[]): WordForms {
  // Qualified words ("eB" → "elder brother", "H~engaged" → "fiancé") win over the plain code within each table.
  const keys = wordKeys(step);
  for (const t of tables) {
    for (const k of keys) {
      const w = (t as Record<string, unknown>)[k];
      if (hasOwn(t, k) && isFallbackWord(w)) return formsOf(w);
    }
  }
  return { word: step.code, oblique: step.code };
}

function wordForms(path: KinPath, fallback: KinshipFallback, variant: string): WordForms[] {
  const words = fallback?.words;
  const tables = [...lookupTable<WordTable>(words, variant), ...lookupTable<WordTable>(words, FALLBACK_LANGUAGE)];
  return path.steps.map((s) => wordFor(s, tables));
}

/** The compound tables of the variant; English ones only when the words themselves come from English (no mixed languages). */
function compoundTables(fallback: KinshipFallback, variant: string): Record<string, KinshipWord>[] {
  const own = lookupTable<Record<string, KinshipWord>>(fallback?.compounds, variant);
  if (own.length > 0 || lookupTable<WordTable>(fallback?.words, variant).length > 0) return own;
  return lookupTable<Record<string, KinshipWord>>(fallback?.compounds, FALLBACK_LANGUAGE);
}

const WILDCARDS: Record<string, string> = { F: 'Par', M: 'Par', P: 'Par', B: 'Sib', Z: 'Sib', Sb: 'Sib', S: 'Ch', D: 'Ch', C: 'Ch' };

/** The compound for a run of codes ("F.B.S"): the exact key, else the first key whose wildcards (Par, Sib, Ch) match. */
function compoundFor(tables: readonly Record<string, KinshipWord>[], key: string): KinshipWord | undefined {
  const codes = key.split('.');
  for (const t of tables) {
    if (hasOwn(t, key) && isFallbackWord(t[key])) return t[key];
    for (const [k, w] of Object.entries(t)) {
      const want = k.split('.');
      if (want.length === codes.length && isFallbackWord(w) && want.every((x, i) => x === codes[i] || x === WILDCARDS[codes[i] as string])) return w;
    }
  }
  return undefined;
}

/** The path's words with their agreement classes, runs of steps joined into one word where the pack has it. */
function phrases(path: KinPath, fallback: KinshipFallback, variant: string, literal: boolean): Required<WordForms>[] {
  const forms = wordForms(path, fallback, variant);
  const tables = literal ? [] : compoundTables(fallback, variant);
  const codes = path.steps.map((s) => s.code);
  const out: Required<WordForms>[] = [];
  for (let i = 0; i < codes.length; ) {
    let len = tables.length === 0 ? 1 : codes.length - i;
    let form = forms[i] as WordForms;
    for (; len > 1; len--) {
      if (len === codes.length) continue;
      const key = codes.slice(i, i + len).join('.');
      const w = compoundFor(tables, key);
      if (w === undefined) continue;
      form = formsOf(w);
      break;
    }
    // Agreement with the possessed word: its own gender when the pack gives one, else its (last) step's sex.
    out.push({ ...form, gender: form.gender ?? genderOf(codes[i + len - 1] as KinStep['code']) });
    i += len;
  }
  return out;
}

const pick = (t: GenderedTemplates, g: Gender): string => (g === 'f' ? t.f : g === 'n' && isText(t.n) ? t.n : t.m);

/** The direct and oblique templates for a possessed step of gender `g`. */
function templatesFor(p: KinshipPossessive, g: Gender): { direct: string; oblique: string } {
  if (typeof p === 'string') return { direct: p, oblique: p };
  const direct = pick(p, g);
  const o = p.oblique;
  return { direct, oblique: isText(o) ? o : isGendered(o) ? pick(o, g) : direct };
}

/** Fills {owner} and {thing}; a function replacer so "$" in words is taken literally. */
function possess(template: string, owner: string, thing: string): string {
  return template.replace(/\{(owner|thing)\}/g, (_m, k: string) => (k === 'owner' ? owner : thing));
}

/** Words for each step in order (variant, then English, then the code); the plain (non-oblique) forms. */
export function stepWords(path: KinPath, fallback: KinshipFallback, variant: string): string[] {
  return wordForms(path, fallback, variant).map((f) => f.word);
}

/**
 * Pure: composes the description left to right with the variant's possessive
 * template. A missing fallback (a rule set loaded without one) yields codes
 * joined with the English template rather than an error. `literal` spells out
 * every step (no compounds).
 */
export function describePath(path: KinPath, fallback: KinshipFallback, variant: string, opts: { literal?: boolean } = {}): string {
  if (path.steps.length === 0) {
    return lookupVariant(fallback?.self, variant) ?? lookupVariant(fallback?.self, FALLBACK_LANGUAGE) ?? DEFAULT_SELF;
  }
  const table = fallback?.possessive;
  const possessive =
    lookupUsable(table, variant, isPossessiveTemplate) ?? lookupUsable(table, FALLBACK_LANGUAGE, isPossessiveTemplate) ?? DEFAULT_POSSESSIVE;
  const forms = phrases(path, fallback, variant, opts.literal === true);
  const first = forms[0] as Required<WordForms>;
  let direct = first.word;
  let owner = first.oblique;
  for (let i = 1; i < forms.length; i++) {
    const thing = forms[i] as Required<WordForms>;
    const t = templatesFor(possessive, thing.gender);
    direct = possess(t.direct, owner, thing.word);
    owner = possess(t.oblique, owner, thing.oblique);
  }
  return direct;
}
