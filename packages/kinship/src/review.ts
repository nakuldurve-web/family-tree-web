/**
 * Review metadata on rules (KinshipRule.review). It never affects matching:
 * it is validated by checkRules and copied onto the result of the rule that
 * produced a term.
 */
import type { KinshipConfidence, KinshipReview, KinshipReviewStatus } from './types';

const STATUSES: ReadonlySet<string> = new Set<KinshipReviewStatus>(['draft', 'reviewed', 'disputed']);
const CONFIDENCES: ReadonlySet<string> = new Set<KinshipConfidence>(['low', 'medium', 'high']);
const FIELDS: readonly string[] = ['status', 'confidence', 'by', 'note'];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isConfidence = (v: unknown): v is KinshipConfidence => typeof v === 'string' && CONFIDENCES.has(v);

/**
 * A fresh copy of a rule's review with only its well-formed fields, or
 * undefined when there is none or its status is not one of the three (rule
 * sets may be loaded without validation; the result type promises a shape).
 */
export function copyReview(v: unknown): KinshipReview | undefined {
  if (!isRecord(v) || typeof v.status !== 'string' || !STATUSES.has(v.status)) return undefined;
  const out: KinshipReview = { status: v.status as KinshipReviewStatus };
  if (isRecord(v.confidence)) {
    // fromEntries defines own properties, so a "__proto__" variant key cannot touch the prototype.
    out.confidence = Object.fromEntries(Object.entries(v.confidence).filter((e): e is [string, KinshipConfidence] => isConfidence(e[1])));
  }
  if (typeof v.by === 'string') out.by = v.by;
  if (typeof v.note === 'string') out.note = v.note;
  return out;
}

/** Problems in a rule's review field, as messages without the "rule N: " prefix. */
export function reviewProblems(review: unknown): string[] {
  if (!isRecord(review)) return ['review must be an object'];
  const out: string[] = [];
  if (typeof review.status !== 'string' || !STATUSES.has(review.status)) out.push('review.status must be draft, reviewed or disputed');
  const confidence = review.confidence;
  if (confidence !== undefined) {
    if (!isRecord(confidence)) out.push('review.confidence must be an object of variant → low, medium or high');
    else {
      for (const [variant, level] of Object.entries(confidence)) {
        if (level !== undefined && !isConfidence(level)) out.push(`review.confidence for "${variant}" must be low, medium or high`);
      }
    }
  }
  if (review.by !== undefined && typeof review.by !== 'string') out.push('review.by must be a string');
  if (review.note !== undefined && typeof review.note !== 'string') out.push('review.note must be a string');
  for (const [k, v] of Object.entries(review)) {
    if (v !== undefined && !FIELDS.includes(k)) out.push(`unknown review field review.${k} (supported: ${FIELDS.join(', ')})`);
  }
  return out;
}
