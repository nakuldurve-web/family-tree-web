import type { NamePart, NamePartType } from '@ft/core';

/**
 * Join parts in the order of `order` (each type's parts in their given
 * order), skipping types not listed and empty values. Values are trimmed and
 * their inner whitespace collapsed. An empty `order` keeps the given order.
 */
export function formatParts(parts: NamePart[], order: NamePartType[], separator = ' '): string {
  return orderParts(parts, order)
    .map((p) => cleanValue(p.value))
    .filter((v) => v !== '')
    .join(separator);
}

/** The parts `formatParts` would show, in display order. */
export function orderParts(parts: readonly NamePart[], order: readonly NamePartType[]): NamePart[] {
  if (order.length === 0) return parts.filter((p) => cleanValue(p.value) !== '');
  const out: NamePart[] = [];
  const seen = new Set<NamePartType>();
  for (const type of order) {
    if (seen.has(type)) continue;
    seen.add(type);
    for (const p of parts) if (p.type === type && cleanValue(p.value) !== '') out.push(p);
  }
  return out;
}

export function cleanValue(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/gu, ' ').trim() : '';
}

const DEFAULT_PATTERN: readonly NamePartType[] = ['given', 'middle', 'surname'];

/**
 * Split a free-text full name into typed parts by a pattern such as
 * ["given", "father-name", "surname"]. Whitespace is collapsed first.
 * - 1 token: given name.
 * - as many tokens as pattern slots: one each.
 * - fewer: the first fills pattern[0]; if the pattern ends in "surname" the
 *   last token is the surname; the rest fill the following slots in order.
 * - more: first and last as above; the extra tokens are joined into the
 *   pattern's "middle" slot if it has one, else its first middle slot, else a
 *   new "middle" part. A pattern that does not end in "surname" (e.g. Chinese
 *   ["surname", "given"]) takes the overflow in its last slot instead.
 * An empty pattern means ["given", "middle", "surname"]; a one-slot pattern
 * takes the whole text.
 */
export function splitFullName(full: string, pattern: NamePartType[]): NamePart[] {
  const tokens = full.split(/\s+/u).filter((t) => t !== '');
  if (tokens.length === 0) return [];
  if (tokens.length === 1) return [{ type: 'given', value: tokens[0]! }];
  const pat = pattern.length > 0 ? pattern : DEFAULT_PATTERN;
  const n = tokens.length;
  const m = pat.length;
  if (m === 1) return [{ type: pat[0]!, value: tokens.join(' ') }];
  if (n === m) return tokens.map((value, i) => ({ type: pat[i]!, value }));

  const endsWithSurname = pat[m - 1] === 'surname';
  if (n < m) {
    if (!endsWithSurname) return tokens.map((value, i) => ({ type: pat[i]!, value }));
    const out: NamePart[] = [{ type: pat[0]!, value: tokens[0]! }];
    for (let i = 1; i < n - 1; i++) out.push({ type: pat[i]!, value: tokens[i]! });
    out.push({ type: 'surname', value: tokens[n - 1]! });
    return out;
  }

  // n > m
  if (!endsWithSurname) {
    const out: NamePart[] = [];
    for (let i = 0; i < m - 1; i++) out.push({ type: pat[i]!, value: tokens[i]! });
    out.push({ type: pat[m - 1]!, value: tokens.slice(m - 1).join(' ') });
    return out;
  }
  const middleSlots = pat.slice(1, m - 1);
  const middleTokens = tokens.slice(1, n - 1);
  const out: NamePart[] = [{ type: pat[0]!, value: tokens[0]! }];
  if (middleSlots.length === 0) {
    out.push({ type: 'middle', value: middleTokens.join(' ') });
  } else {
    // Slots before the absorbing slot take one token each from the left, slots
    // after it one each from the right; the absorbing slot takes the rest.
    const abs = Math.max(0, middleSlots.indexOf('middle'));
    const after = middleSlots.length - abs - 1;
    for (let i = 0; i < abs; i++) out.push({ type: middleSlots[i]!, value: middleTokens[i]! });
    out.push({ type: middleSlots[abs]!, value: middleTokens.slice(abs, middleTokens.length - after).join(' ') });
    for (let i = 0; i < after; i++) {
      out.push({ type: middleSlots[abs + 1 + i]!, value: middleTokens[middleTokens.length - after + i]! });
    }
  }
  out.push({ type: 'surname', value: tokens[n - 1]! });
  return out;
}
