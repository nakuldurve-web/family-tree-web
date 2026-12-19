/**
 * Semantic checks a schema cannot express: patterns parse, ids are unique and
 * resolve, every variant can describe any path, reminders use calendars the
 * pack declares. Returns every problem found ("<path>: <message>").
 */
import { checkPattern, variantCandidates } from '@ft/kinship';
import type { CulturePack, PackVariant } from './types';
import { FIXED_OBSERVANCE_CALENDARS, OBSERVE_BY_CALENDARS } from './enums';
import { formatIssuePath, validatePack } from './schema';

/** Pack field keys become the second half of an attribute key "<pack>.<key>". */
export const FIELD_KEY_RE = /^[a-z][a-z0-9-]*$/;

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Ids in `items` that occur more than once, each reported once, in first-seen order. */
function duplicates(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

/**
 * Keys under which a per-variant table entry is found for `variant`, matching
 * how @ft/kinship looks them up: the pack-qualified id, the bare id, then
 * shorter language tags ("en-IN" → "en").
 */
function lookupKeys(pack: CulturePack, variant: PackVariant): string[] {
  return variantCandidates(`${pack.id}/${variant.id}`);
}

/** Kinship ignores whitespace-only strings (they never become a label), so they count as missing here too. */
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** A word table is usable when at least one of its words is real text; `{}` describes nothing. */
const hasWords = (v: unknown): boolean => typeof v === 'object' && v !== null && Object.values(v).some(isText);

function presentFor(table: Record<string, unknown>, keys: readonly string[], usable: (v: unknown) => boolean): boolean {
  return keys.some((k) => hasOwn(table, k) && usable(table[k]));
}

export function checkPack(pack: CulturePack): string[] {
  const problems: string[] = [];
  const at = (path: ReadonlyArray<string | number>, message: string): void => {
    problems.push(`${formatIssuePath(path)}: ${message}`);
  };

  // Variants
  const variantIds = pack.variants.map((v) => v.id);
  for (const id of duplicates(variantIds)) at(['variants'], `duplicate variant id "${id}"`);
  if (!variantIds.includes(pack.defaultVariant)) {
    at(['defaultVariant'], `"${pack.defaultVariant}" is not one of the pack's variants (${variantIds.join(', ') || 'none'})`);
  }
  pack.variants.forEach((v, i) => {
    if (!pack.calendars.includes(v.calendar)) {
      at(['variants', i, 'calendar'], `"${v.calendar}" is not declared in the pack's calendars`);
    }
  });

  // Kinship rules: patterns parse, and term keys name a variant (or a language prefix of one).
  const knownTermKeys = new Set<string>();
  for (const v of pack.variants) for (const k of lookupKeys(pack, v)) knownTermKeys.add(k);
  pack.kinship.rules.forEach((rule, i) => {
    const err = checkPattern(rule.pattern);
    if (err !== null) at(['kinship', 'rules', i, 'pattern'], err);
    // The engine skips a matching rule that has no term for the variant, so a rule without terms is dead.
    if (Object.keys(rule.terms).length === 0) at(['kinship', 'rules', i, 'terms'], 'the rule has no terms');
    for (const [key, term] of Object.entries(rule.terms)) {
      if (!knownTermKeys.has(key)) at(['kinship', 'rules', i, 'terms', key], `"${key}" is not a variant of this pack`);
      if (!isText(term)) at(['kinship', 'rules', i, 'terms', key], 'the term is blank');
    }
  });

  // Fallback descriptions must exist for every variant so the engine always answers in its language.
  const fb = pack.kinship.fallback;
  pack.variants.forEach((v) => {
    const keys = lookupKeys(pack, v);
    if (!presentFor(fb.words, keys, hasWords)) at(['kinship', 'fallback', 'words'], `no fallback words for variant "${v.id}"`);
    if (!presentFor(fb.possessive, keys, isText)) at(['kinship', 'fallback', 'possessive'], `no possessive template for variant "${v.id}"`);
    if (!presentFor(fb.self, keys, isText)) at(['kinship', 'fallback', 'self'], `no self word for variant "${v.id}"`);
  });
  // describePath fills {owner} and {thing} left to right; a template missing either drops part of every description.
  for (const [key, template] of Object.entries(fb.possessive)) {
    if (isText(template) && !(template.includes('{owner}') && template.includes('{thing}'))) {
      at(['kinship', 'fallback', 'possessive', key], `template "${template}" must contain both {owner} and {thing}`);
    }
  }

  // Fields
  for (const key of duplicates(pack.fields.map((f) => f.key))) at(['fields'], `duplicate field key "${key}"`);
  pack.fields.forEach((f, i) => {
    if (!FIELD_KEY_RE.test(f.key)) {
      at(['fields', i, 'key'], `"${f.key}" must start with a lower-case letter and contain only a-z, 0-9 and "-"`);
    }
    if (f.type === 'select') {
      if (!f.options || f.options.length === 0) at(['fields', i, 'options'], 'a select field needs at least one option');
      else for (const value of duplicates(f.options.map((o) => o.value))) at(['fields', i, 'options'], `duplicate option value "${value}"`);
    } else if (f.options !== undefined) {
      at(['fields', i, 'options'], `options are only used by select fields, not "${f.type}"`);
    }
    if (f.sensitivity === 'special' && f.group !== 'special') {
      at(['fields', i, 'group'], `a special-category field must be in the "special" group, not "${f.group}"`);
    }
  });

  // Reminders
  for (const id of duplicates(pack.reminders.map((r) => r.id))) at(['reminders'], `duplicate reminder id "${id}"`);
  const declares = (options: readonly string[]): boolean => options.some((c) => (pack.calendars as readonly string[]).includes(c));
  pack.reminders.forEach((r, i) => {
    if (r.source.kind === 'event') {
      const needed = OBSERVE_BY_CALENDARS[r.source.observeBy];
      if (!declares(needed)) {
        at(['reminders', i, 'source', 'observeBy'], `"${r.source.observeBy}" needs one of the calendars ${needed.join(', ')}, which the pack does not declare`);
      }
    } else {
      const needed = FIXED_OBSERVANCE_CALENDARS[r.source.observance];
      if (!declares(needed)) {
        at(['reminders', i, 'source', 'observance'], `"${r.source.observance}" needs one of the calendars ${needed.join(', ')}, which the pack does not declare`);
      }
    }
    for (const d of duplicates(r.leadDays.map(String))) at(['reminders', i, 'leadDays'], `duplicate lead day ${d}`);
  });

  return problems;
}

/** validatePack, then checkPack; throws an Error listing every problem. */
export function loadPack(input: unknown): CulturePack {
  const pack = validatePack(input);
  const problems = checkPack(pack);
  if (problems.length > 0) {
    const n = problems.length;
    throw new Error(`Culture pack "${pack.id}" has ${n} problem${n === 1 ? '' : 's'}:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
  return pack;
}
