/**
 * Fallback descriptions composed from step words, so the engine always has an
 * answer: ["father", "elder brother", "son"] → "father's elder brother's son".
 *
 * Words and templates are looked up for the variant with fallback ("en-IN" →
 * "en"), then in English, and as a last resort the step code itself is used so
 * a description is never empty for a non-empty path.
 */
import { isSiblingStep } from './codes';
import type { KinPath, KinStep, KinshipFallback } from './types';
import { isText, lookupTable, lookupVariant } from './variants';

type WordTable = KinshipFallback['words'][string];

const DEFAULT_POSSESSIVE = "{owner}'s {thing}";
const DEFAULT_SELF = 'self';
const FALLBACK_LANGUAGE = 'en';

function wordFor(step: KinStep, tables: readonly WordTable[]): string {
  // Age-qualified sibling words ("eB" → "elder brother") win over the plain code within each table.
  const keys: string[] = [];
  if (isSiblingStep(step) && (step.age === 'e' || step.age === 'y')) keys.push(step.age + step.code);
  keys.push(step.code);
  for (const t of tables) {
    for (const k of keys) {
      const w = (t as Record<string, unknown>)[k];
      if (Object.prototype.hasOwnProperty.call(t, k) && isText(w)) return w;
    }
  }
  return step.code;
}

/** Fills {owner} and {thing}; a function replacer so "$" in words is taken literally. */
function possess(template: string, owner: string, thing: string): string {
  return template.replace(/\{(owner|thing)\}/g, (_m, k: string) => (k === 'owner' ? owner : thing));
}

/** Words for each step in order (variant, then English, then the code). */
export function stepWords(path: KinPath, fallback: KinshipFallback, variant: string): string[] {
  const words = fallback?.words;
  const tables = [...lookupTable<WordTable>(words, variant), ...lookupTable<WordTable>(words, FALLBACK_LANGUAGE)];
  return path.steps.map((s) => wordFor(s, tables));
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
  const template = lookupVariant(fallback?.possessive, variant) ?? lookupVariant(fallback?.possessive, FALLBACK_LANGUAGE) ?? DEFAULT_POSSESSIVE;
  const words = stepWords(path, fallback, variant);
  return words.slice(1).reduce((owner, thing) => possess(template, owner, thing), words[0] as string);
}
