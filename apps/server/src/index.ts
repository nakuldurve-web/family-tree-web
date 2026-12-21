/**
 * Worker entry: the REST API (src/app.ts), the cron trigger (src/scheduled.ts)
 * and the TreeDO class.
 * The fetch wrapper is the last line of defence: anything that escapes Hono
 * (a non-Error throw) still becomes a contract error body with the security headers.
 */
import { createApp } from './app';
import type { Env } from './env';
import { errorResponse, internalError } from './http/errors';
import { withSecurityHeaders } from './http/security';
import { apiRouter } from './routes';
import { runScheduled } from './scheduled';

export { TreeDO } from './tree-do';

const app = createApp(apiRouter);

export default {
  async fetch(request, env, ctx) {
    try {
      return await app.fetch(request, env, ctx);
    } catch (err) {
      return withSecurityHeaders(errorResponse(internalError(err, 'fetch')), request.url, null);
    }
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      runScheduled(env, Date.now()).then(
        () => undefined,
        (err: unknown) => console.error('[cleanup] scheduled run failed:', err),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
