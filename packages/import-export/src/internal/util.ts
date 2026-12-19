import { ID_PATTERN, MAX_ID, MAX_STRING } from '@ft/api-contract';
import { newId as coreNewId, type Millis } from '@ft/core';
import type { IdFactory } from '../types';

export const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** A record dictionary without a prototype, so keys such as "constructor" are plain data. */
export function dict<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** Wire-valid record id (api-contract's IdSchema). */
export function isValidId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ID && ID_PATTERN.test(v);
}

/** An id factory that never repeats an id it handed out or one marked as taken. */
export function idSource(factory: IdFactory | undefined): { next(): string; take(id: string): boolean } {
  const used = new Set<string>();
  const make = factory ?? coreNewId;
  return {
    next() {
      for (let i = 0; i < 1000; i++) {
        const id = make();
        if (!isValidId(id)) throw new TypeError(`@ft/import-export: newId returned an invalid id ${JSON.stringify(id)}`);
        if (!used.has(id)) {
          used.add(id);
          return id;
        }
      }
      throw new Error('@ft/import-export: newId keeps returning ids that are already taken');
    },
    /** Reserve an id from the input (e.g. a GEDCOM UID); false when invalid or already used. */
    take(id) {
      if (!isValidId(id) || used.has(id)) return false;
      used.add(id);
      return true;
    },
  };
}

/** Largest epoch-ms value a JS Date (and the wire's MillisSchema) can hold. */
const MAX_MILLIS = 8_640_000_000_000_000;

export function assertMillis(now: unknown, what = 'now'): asserts now is Millis {
  if (typeof now !== 'number' || !Number.isInteger(now) || now < 0 || now > MAX_MILLIS) {
    throw new TypeError(`@ft/import-export: ${what} must be epoch milliseconds (a non-negative integer)`);
  }
}

export const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim();

/**
 * Splits text into pieces of at most `max` UTF-16 units (the wire limit for
 * free text), preferring line breaks, then spaces; never splits a surrogate
 * pair. Joining the pieces gives back the text.
 */
export function chunkText(text: string, max = MAX_STRING): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    // Search from max - 1: the separator stays with the piece (cut + 1), so a
    // separator at index max would make a piece of max + 1 units.
    let cut = rest.lastIndexOf('\n', max - 1);
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max - 1);
    if (cut < max / 2) cut = max;
    else cut += 1;
    const code = rest.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out;
}

export const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function uniq<T>(xs: Iterable<T>): T[] {
  return [...new Set(xs)];
}
