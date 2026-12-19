/**
 * Variant ids. A variant may be written bare ("mr", "en-IN") or with its pack
 * ("india/mr"). Lookups try the id as given, then the bare id, then shorter
 * language tags ("en-IN" → "en", "zh-Hant-TW" → "zh-Hant" → "zh").
 */

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** The variant without its "<pack>/" prefix. */
export function bareVariant(variant: string): string {
  const slash = variant.indexOf('/');
  return slash >= 0 ? variant.slice(slash + 1) : variant;
}

/** Ids to try, most specific first, without duplicates. */
export function variantCandidates(variant: string): string[] {
  const out: string[] = [];
  const add = (v: string): void => {
    if (v !== '' && !out.includes(v)) out.push(v);
  };
  add(variant);
  let cur = bareVariant(variant);
  add(cur);
  for (let dash = cur.lastIndexOf('-'); dash > 0; dash = cur.lastIndexOf('-')) {
    cur = cur.slice(0, dash);
    add(cur);
  }
  return out;
}

/**
 * Same variant, allowing one side to omit the pack: "india/mr" ~ "mr", but
 * "india/mr" ≁ "other/mr". No language-tag fallback here: an override is for
 * exactly the variant it was written in.
 */
export function variantsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.includes('/') && b.includes('/')) return false;
  return bareVariant(a) === bareVariant(b);
}

/** A usable term or word: a string with something other than whitespace in it. */
export const isText = (s: unknown): s is string => typeof s === 'string' && s.trim() !== '';

/** First entry of `table` for the variant's candidates (own keys only) that passes `usable`. */
export function lookupUsable<T>(table: unknown, variant: string, usable: (v: unknown) => v is T): T | undefined {
  if (typeof table !== 'object' || table === null) return undefined;
  for (const v of variantCandidates(variant)) {
    if (!hasOwn(table, v)) continue;
    const s = (table as Record<string, unknown>)[v];
    if (usable(s)) return s;
  }
  return undefined;
}

/**
 * First non-blank string in `table` for the variant's candidates (own keys
 * only). Whitespace-only entries count as missing, matching checkRules, so a
 * blank term can never become a blank label.
 */
export function lookupVariant(table: unknown, variant: string): string | undefined {
  return lookupUsable(table, variant, isText);
}

/** Own-key lookup of a per-variant record, trying the variant's candidates. */
export function lookupTable<T extends object>(tables: unknown, variant: string): T[] {
  if (typeof tables !== 'object' || tables === null) return [];
  const out: T[] = [];
  for (const v of variantCandidates(variant)) {
    if (!hasOwn(tables, v)) continue;
    const t = (tables as Record<string, unknown>)[v];
    if (typeof t === 'object' && t !== null) out.push(t as T);
  }
  return out;
}
