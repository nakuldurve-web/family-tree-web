/** Structural equality for JSON-like values; `undefined` object properties count as absent. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra).filter((k) => ra[k] !== undefined);
  const kb = Object.keys(rb).filter((k) => rb[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(rb, k) && deepEqual(ra[k], rb[k]));
}

/**
 * Replaces the id `from` by `to` everywhere in a JSON-like value (strings, object keys) and
 * de-duplicates string arrays afterwards, which is exactly how person.merge rewrites references.
 * Two records that are equal after this mapping differ only by a merge's re-pointing.
 */
export function mapId(v: unknown, from: string, to: string): unknown {
  if (typeof v === 'string') return v === from ? to : v;
  if (Array.isArray(v)) {
    const xs = v.map((x) => mapId(x, from, to));
    return xs.every((x) => typeof x === 'string') ? [...new Set(xs)] : xs;
  }
  if (typeof v === 'object' && v !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k === from ? to : k] = mapId(x, from, to);
    return out;
  }
  return v;
}
