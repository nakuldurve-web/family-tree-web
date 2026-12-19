/**
 * Turning zod issues into texts a server can relay: every message and path
 * segment is clipped, because zod echoes client input (unknown key names,
 * invalid enum values) into its messages.
 */
import type { z } from 'zod';
import { MAX_MESSAGE_TEXT, MAX_PATH_SEGMENT, MAX_REPORTED_ISSUES } from '../limits';
import { clipText } from '../primitives';

export interface ClippedIssue {
  path: (string | number)[];
  code: string;
  message: string;
}

export function clipPath(path: readonly (string | number)[]): (string | number)[] {
  return path.map((p) => (typeof p === 'string' ? clipText(p, MAX_PATH_SEGMENT) : p));
}

/** At most MAX_REPORTED_ISSUES issues, each clipped. */
export function toIssues(error: z.ZodError): ClippedIssue[] {
  return error.issues
    .slice(0, MAX_REPORTED_ISSUES)
    .map((i) => ({ path: clipPath(i.path), code: i.code, message: clipText(i.message, MAX_MESSAGE_TEXT) }));
}

/** "path.to.field: message", clipped to MAX_MESSAGE_TEXT. */
export function describe(path: readonly (string | number)[], message: string): string {
  const where = clipPath(path).join('.');
  return clipText(where ? `${where}: ${message}` : message, MAX_MESSAGE_TEXT);
}

/** One line for a failed parse: the first issue, described. */
export function firstIssueText(error: z.ZodError, fallback: string): string {
  const first = error.issues[0];
  return first ? describe(first.path, first.message) : fallback;
}
