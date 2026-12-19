/**
 * Helpers for schemas that pick their variant at parse time. zod v3's
 * discriminatedUnion only accepts plain objects as options and cannot nest, so
 * op bodies (discriminated by `type`, then by `entity`) are dispatched by hand.
 */
import { z } from 'zod';
import { MAX_BODY_ISSUES } from '../limits';

export type Delegated<T> = { ok: true; value: T } | { ok: false };

/**
 * Re-reports `issues` (paths relative to the current position) on `ctx`, keeping
 * at most MAX_BODY_ISSUES plus one summary. A list that already ends in a summary
 * (MAX_BODY_ISSUES + 1 long) passes through unchanged, so nested levels do not
 * stack summaries.
 */
function report(issues: readonly z.ZodIssue[], relative: (issue: z.ZodIssue) => (string | number)[], ctx: z.RefinementCtx): void {
  const clipped = issues.length > MAX_BODY_ISSUES + 1;
  const kept = clipped ? issues.slice(0, MAX_BODY_ISSUES) : issues;
  for (const issue of kept) ctx.addIssue({ ...issue, path: relative(issue) });
  if (clipped) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `too many issues; only the first ${MAX_BODY_ISSUES} are reported` });
  }
}

/**
 * Parses `value` with `schema` as if it sat at the current position of the outer
 * parse: issues keep their full path and nested dispatchers see the real path
 * (needed for depth limits). Issues are reported on `ctx`.
 */
export function tryDelegate<S extends z.ZodTypeAny>(schema: S, value: unknown, ctx: z.RefinementCtx): Delegated<z.output<S>> {
  const base = [...ctx.path];
  const r = schema.safeParse(value, { path: base });
  if (r.success) return { ok: true, value: r.data };
  report(r.error.issues, (issue) => issue.path.slice(base.length), ctx);
  return { ok: false };
}

/**
 * Like tryDelegate, but `schema` parses from an empty path, so path-dependent
 * rules (op depth) restart here. Used by op envelopes: an op is equally valid on
 * its own and inside a message. Reported issue paths are still absolute.
 */
export function tryDelegateDetached<S extends z.ZodTypeAny>(schema: S, value: unknown, ctx: z.RefinementCtx): Delegated<z.output<S>> {
  const r = schema.safeParse(value);
  if (r.success) return { ok: true, value: r.data };
  report(r.error.issues, (issue) => issue.path, ctx);
  return { ok: false };
}

/** Like tryDelegate, for use as a transform result: returns z.NEVER after reporting issues. */
export function delegate<S extends z.ZodTypeAny>(schema: S, value: unknown, ctx: z.RefinementCtx): z.output<S> {
  const r = tryDelegate(schema, value, ctx);
  return r.ok ? r.value : z.NEVER;
}

/** Reports a non-object where an object is required. */
export function expectObject(value: unknown, ctx: z.RefinementCtx, what: string): value is Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return true;
  ctx.addIssue({
    code: z.ZodIssueCode.invalid_type,
    expected: z.ZodParsedType.object,
    received: z.getParsedType(value),
    message: `${what} must be an object`,
  });
  return false;
}

/** Defines an own enumerable property (assignment would invoke the `__proto__` setter). */
export function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Splits an object into the listed keys and the rest, keeping every own key verbatim. */
export function splitKeys(
  obj: Record<string, unknown>,
  keys: readonly string[],
): { picked: Record<string, unknown>; rest: Record<string, unknown> } {
  const picked: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) setOwn(keys.includes(k) ? picked : rest, k, v);
  return { picked, rest };
}

/**
 * Op nesting depth at `path`: the number of `ops` arrays above this position
 * (an "ops" segment followed by an array index). Op envelopes parse their body
 * detached, so a message's own `ops` array is never counted.
 */
export function opDepthAt(path: readonly (string | number)[]): number {
  let n = 0;
  for (let i = 0; i + 1 < path.length; i++) if (path[i] === 'ops' && typeof path[i + 1] === 'number') n++;
  return n;
}

export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}
