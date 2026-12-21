/**
 * Errors as the contract defines them: every error response is
 * `{ error: { code, message, issues? } }` with the status from API_ERROR_STATUS.
 * Handlers throw ApiError; anything else becomes 'internal' with a fixed
 * message (details go to the log, never to the client).
 */
import { API_ERROR_STATUS, apiError, findRoute, validationError, type ApiErrorBody, type ApiErrorCode, type ApiIssue } from '@ft/api-contract';
import type { z } from 'zod';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly issues: ApiIssue[] | undefined;
  /** Extra response headers (Retry-After, a cookie to clear …). */
  readonly headers: Record<string, string>;

  constructor(code: ApiErrorCode, message: string, opts: { issues?: ApiIssue[]; headers?: Record<string, string> } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.issues = opts.issues;
    this.headers = opts.headers ?? {};
  }

  get status(): number {
    return API_ERROR_STATUS[this.code];
  }

  body(): ApiErrorBody {
    return apiError(this.code, this.message, this.issues);
  }

  /** 'validation-failed' with the issues of a failed zod parse. */
  static validation(error: z.ZodError, message?: string): ApiError {
    const body = validationError(error, message);
    return new ApiError('validation-failed', body.error.message, { issues: body.error.issues });
  }
}

export const INTERNAL_MESSAGE = 'internal error';

/** A JSON error response (without the security headers, which the app adds). */
export function errorResponse(err: ApiError): Response {
  return new Response(JSON.stringify(err.body()), {
    status: err.status,
    headers: { 'Content-Type': 'application/json', ...err.headers },
  });
}

/** Logs an unexpected error (server side only) and returns the client-facing ApiError. */
export function internalError(err: unknown, where: string): ApiError {
  const detail = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack ?? ''}` : String(err);
  console.error(`[internal] ${where}: ${detail}`);
  return new ApiError('internal', INTERNAL_MESSAGE);
}

/** The ApiError for an expected refusal a Durable Object RPC returned (`field` names the request field at fault). */
export function refusalError(r: { code: ApiErrorCode; message: string; field?: string }): ApiError {
  return new ApiError(r.code, r.message, r.field !== undefined ? { issues: [{ path: [r.field], message: r.message }] } : {});
}

/** Maps anything thrown to an ApiError. */
export function asApiError(err: unknown, where: string): ApiError {
  return err instanceof ApiError ? err : internalError(err, where);
}

/** Non-contract routes whose paths carry credentials or ids (invite codes, signed media tokens). */
const PATH_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/^\/invite\/[^/]*\/?$/, '/invite/:code'],
  [/^\/media\/upload\/[^/]*\/?$/, '/media/upload/:token'],
  [/^\/media\/file\/[^/]*\/?$/, '/media/file/:token'],
  [/^\/trees\/[^/]*\/sync\/?$/, '/trees/:id/sync'],
  [/^\/auth\/google\/start\/?$/, '/auth/google/start'],
  [/^\/auth\/google\/callback\/?$/, '/auth/google/callback'],
];

/**
 * A request as the log may name it: the route pattern instead of the path, so
 * invite codes and media tokens (credentials in URLs) never reach the logs.
 */
export function logLabel(method: string, pathname: string): string {
  const match = findRoute(method, pathname);
  if (match) return `${method} ${match.route.path}`;
  for (const [re, pattern] of PATH_PATTERNS) if (re.test(pathname)) return `${method} ${pattern}`;
  return `${method} (unmatched path)`;
}
