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
 * joined with the English template rather than an error.
 */
export function describePath(path: KinPath, fallback: KinshipFallback, variant: string): string {
  if (path.steps.length === 0) {
    return lookupVariant(fallback?.self, variant) ?? lookupVariant(fallback?.self, FALLBACK_LANGUAGE) ?? DEFAULT_SELF;
  }
  const table = fallback?.possessive;
  const possessive =
    lookupUsable(table, variant, isPossessiveTemplate) ?? lookupUsable(table, FALLBACK_LANGUAGE, isPossessiveTemplate) ?? DEFAULT_POSSESSIVE;
  const forms = wordForms(path, fallback, variant);
  const first = forms[0] as WordForms;
  let direct = first.word;
  let owner = first.oblique;
  for (let i = 1; i < forms.length; i++) {
    const thing = forms[i] as WordForms;
    // Agreement with the possessed word: its own gender when the pack gives one, else its step's sex.
    const t = templatesFor(possessive, thing.gender ?? genderOf((path.steps[i] as KinStep).code));
    direct = possess(t.direct, owner, thing.word);
    owner = possess(t.oblique, owner, thing.oblique);
  }
  return direct;
}
