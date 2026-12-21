/**
 * The REST router, driven by the contract's ROUTES table. A handler is
 * registered per route name; dispatch finds the route with the contract's own
 * matcher (findRoute), then, in this order:
 *   1. authentication: 'session' routes need a valid session (401 otherwise);
 *      'public' routes see the caller when valid credentials are sent;
 *   2. path parameters, query and JSON body are parsed with the route's schemas
 *      (422 with field issues; 400/413/415 for unreadable bodies; the body is
 *      capped at the route's maxBodyBytesOf while it is read);
 *   3. the handler runs with the parsed values;
 *   4. a JSON result is checked against the route's response schema before it
 *      is sent (strict schemas: nothing undeclared can leak); a mismatch is a
 *      server bug and becomes 'internal'.
 * Unknown routes, and contract routes without a handler, are 'not-found'.
 */
import {
  findRoute,
  maxBodyBytesOf,
  queryObject,
  type ParsedRouteRequest,
  type RouteDef,
  type RouteName,
  type RouteResponse,
  type Routes,
} from '@ft/api-contract';
import type { z } from 'zod';
import type { AppContext, Env } from '../env';
import { resolveAuth, type Auth } from '../auth/sessions';
import { readJsonBody } from './body';
import { ApiError } from './errors';

type Out<S> = S extends z.ZodTypeAny ? z.output<S> : undefined;

/** Parsed path parameters of a route (undefined when it has none). */
export type ParamsOf<N extends RouteName> = Out<Routes[N]['params']>;
/** Parsed query of a route (defaults applied; undefined when it takes none). */
export type QueryOf<N extends RouteName> = Out<Routes[N]['query']>;
/** Parsed body of a route (defaults applied; undefined when it takes none). */
export type BodyOf<N extends RouteName> = ParsedRouteRequest<N>;
/** The caller: always present on 'session' routes. */
export type AuthOf<N extends RouteName> = Routes[N]['auth'] extends 'session' ? Auth : Auth | null;
/** What a handler returns: the response body, or a Response for file routes. */
export type ResultOf<N extends RouteName> = Routes[N]['responseType'] extends 'file' ? Response : RouteResponse<N>;

export interface HandlerContext<N extends RouteName> {
  name: N;
  /** Hono context (set response headers with c.header()). */
  c: AppContext;
  env: Env;
  req: Request;
  params: ParamsOf<N>;
  query: QueryOf<N>;
  body: BodyOf<N>;
  auth: AuthOf<N>;
  /** Request time (epoch ms), read once. */
  now: number;
  /** Client address (CF-Connecting-IP), or '' when unknown. */
  ip: string;
}

export type RouteHandler<N extends RouteName> = (ctx: HandlerContext<N>) => ResultOf<N> | Promise<ResultOf<N>>;

function parseOr422<S extends z.ZodTypeAny>(schema: S, value: unknown, message: string): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw ApiError.validation(r.error, message);
  return r.data as z.output<S>;
}

export class ApiRouter {
  readonly #handlers = new Map<RouteName, RouteHandler<RouteName>>();

  /** Registers the handler of a contract route (once). */
  on<N extends RouteName>(name: N, handler: RouteHandler<N>): this {
    if (this.#handlers.has(name)) throw new Error(`a handler for route "${name}" is already registered`);
    this.#handlers.set(name, handler as unknown as RouteHandler<RouteName>);
    return this;
  }

  /** Names of the routes that have handlers. */
  registered(): RouteName[] {
    return [...this.#handlers.keys()];
  }

  async dispatch(c: AppContext): Promise<Response> {
    const url = new URL(c.req.url);
    const match = findRoute(c.req.method, url.pathname);
    if (!match) throw new ApiError('not-found', 'no such route');
    const handler = this.#handlers.get(match.name);
    if (!handler) throw new ApiError('not-found', 'no such route');
    const route: RouteDef = match.route;
    const now = Date.now();

    const auth = await resolveAuth(c, now, route.auth === 'session');
    const params = route.params ? parseOr422(route.params, match.params, 'path parameters do not match the schema') : undefined;
    const query = route.query ? parseOr422(route.query, queryObject(url.searchParams), 'query parameters do not match the schema') : undefined;
    const body = route.request ? parseOr422(route.request, await readJsonBody(c.req.raw, maxBodyBytesOf(route)), 'body does not match the schema') : undefined;

    const result: unknown = await handler({
      name: match.name,
      c,
      env: c.env,
      req: c.req.raw,
      params,
      query,
      body,
      auth,
      now,
      ip: c.req.header('CF-Connecting-IP')?.trim() ?? '',
    } as HandlerContext<RouteName>);

    if (route.responseType === 'file') {
      if (!(result instanceof Response)) throw new Error(`handler of file route "${match.name}" did not return a Response`);
      return result;
    }
    const checked = route.response?.safeParse(result);
    if (!checked?.success) {
      const issues = checked ? JSON.stringify(checked.error.issues.slice(0, 5)) : 'no response schema';
      throw new Error(`response of "${match.name}" does not match the contract: ${issues}`);
    }
    return c.json(checked.data as object, 200);
  }
}
