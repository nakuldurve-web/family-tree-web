/**
 * Typed client for the REST routes of @ft/api-contract. Requests go to relative URLs on
 * the app's own origin (the API Worker serves this app), with the session cookie
 * (`credentials: 'same-origin'`); the browser adds the Origin header the server's CSRF
 * check needs on state-changing requests. Every 2xx body is validated with the route's
 * response schema, and every error becomes an ApiError with the contract's error code.
 */
import {
  API_ERROR_CODES,
  ApiErrorBodySchema,
  ROUTES,
  buildPath,
  type ApiErrorCode,
  type ApiIssue,
  type PathParams,
  type RouteName,
  type RouteRequest,
  type RouteResponse,
  type Routes,
} from '@ft/api-contract';

/** Codes beyond the contract's: the network failed, or the server answered something unreadable. */
export type ClientErrorCode = ApiErrorCode | 'network' | 'bad-response';

export class ApiError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    message: string,
    readonly status: number,
    /** Seconds from a Retry-After header (rate limits), when present. */
    readonly retryAfter?: number,
    readonly issues?: ApiIssue[],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const STATUS_CODES: Record<number, ApiErrorCode> = {
  400: 'bad-request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not-found',
  409: 'conflict',
  410: 'gone',
  413: 'payload-too-large',
  415: 'unsupported-media-type',
  422: 'validation-failed',
  429: 'rate-limited',
  500: 'internal',
  503: 'unavailable',
};

/** Parses a Retry-After header (seconds or an HTTP date) into whole seconds. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v);
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, Math.ceil((t - now) / 1000));
}

type ParamsArg<N extends RouteName> = Routes[N]['path'] extends `${string}:${string}` ? { params: PathParams<Routes[N]['path']> } : { params?: undefined };
type BodyArg<N extends RouteName> = Routes[N]['request'] extends null ? { body?: undefined } : { body: RouteRequest<N> };
type QueryArg<N extends RouteName> = Routes[N]['query'] extends null ? { query?: undefined } : { query?: Record<string, string> };
export type CallArgs<N extends RouteName> = ParamsArg<N> & BodyArg<N> & QueryArg<N> & { signal?: AbortSignal };

export interface ApiClientOptions {
  fetch?: typeof fetch;
  /** Prefix for request URLs (default '' = same origin). */
  base?: string;
}

export function createApi(opts: ApiClientOptions = {}) {
  const doFetch: typeof fetch = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const base = opts.base ?? '';

  /** Sends a request; answers the 2xx Response (body unread), throws ApiError otherwise. */
  async function send<N extends RouteName>(name: N, args: CallArgs<N>): Promise<Response> {
    const route = ROUTES[name];
    const a = args as { params?: Record<string, string>; body?: unknown; query?: Record<string, string>; signal?: AbortSignal };
    let path = a.params ? buildPath(route.path, a.params as never) : route.path;
    if (a.query && Object.keys(a.query).length > 0) path += `?${new URLSearchParams(a.query).toString()}`;
    const headers: Record<string, string> = { Accept: route.responseType === 'file' ? '*/*' : 'application/json' };
    let body: string | undefined;
    if (route.request !== null) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(a.body ?? {});
    }
    let res: Response;
    try {
      res = await doFetch(base + path, { method: route.method, headers, body, credentials: 'same-origin', ...(a.signal ? { signal: a.signal } : {}) });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError('network', err instanceof Error ? err.message : 'network error', 0);
    }
    if (res.ok) return res;
    const retryAfter = parseRetryAfter(res.headers.get('Retry-After'));
    let json: unknown = undefined;
    const text = await res.text().catch(() => '');
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    const parsed = ApiErrorBodySchema.safeParse(json);
    if (parsed.success) {
      const e = parsed.data.error;
      throw new ApiError(e.code, e.message, res.status, retryAfter, e.issues);
    }
    const code: ApiErrorCode = STATUS_CODES[res.status] ?? (res.status >= 500 ? 'internal' : 'bad-request');
    throw new ApiError(code, `request failed (${res.status})`, res.status, retryAfter);
  }

  async function call<N extends RouteName>(name: N, args: CallArgs<N>): Promise<RouteResponse<N>> {
    const route = ROUTES[name];
    const res = await send(name, args);
    let json: unknown = undefined;
    const text = await res.text().catch(() => '');
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    if (route.response === null) return undefined as RouteResponse<N>;
    const parsed = route.response.safeParse(json);
    if (!parsed.success) throw new ApiError('bad-response', `unexpected answer from ${route.method} ${route.path}`, res.status);
    return parsed.data as RouteResponse<N>;
  }

  return {
    call,
    /** A file route (exports, fetch-remote): the 2xx Response with its body unread. */
    file: send,
    /** Sign-in methods; an older server without the route offers email only. */
    async authMethods(): Promise<RouteResponse<'authMethods'>> {
      try {
        return await call('authMethods', {});
      } catch (err) {
        if (err instanceof ApiError && err.code === 'not-found') return { email: true, testCodes: false, google: false };
        throw err;
      }
    },
    /** The signed-in user and their trees, or null when signed out. */
    async meOrNull(): Promise<RouteResponse<'me'> | null> {
      try {
        return await call('me', {});
      } catch (err) {
        if (err instanceof ApiError && err.code === 'unauthorized') return null;
        throw err;
      }
    },
  };
}

export type Api = ReturnType<typeof createApi>;

export const isApiErrorCode = (s: string): s is ApiErrorCode => (API_ERROR_CODES as readonly string[]).includes(s);

/** The app's shared client. */
export const api: Api = createApi();
