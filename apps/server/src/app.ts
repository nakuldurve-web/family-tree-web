/**
 * The Hono app: hardening middleware around the contract router.
 * Order: response headers (outermost, so errors get them too) → CORS
 * preflight → body-size limit → CSRF → routes. Non-contract endpoints (health,
 * the sync WebSocket upgrade, media uploads and downloads, the invite landing
 * page) are registered before the contract dispatcher.
 */
import { Hono } from 'hono';
import { registerGoogleRoutes } from './auth/google';
import type { AppEnv } from './env';
import { ApiError, asApiError, errorResponse, logLabel } from './http/errors';
import type { ApiRouter } from './http/router';
import { bodyLimit, csrf, preflight, responseHeaders } from './http/security';
import { registerInviteLandingPage } from './invites';
import { registerMediaFileRoutes } from './media';
import { registerSyncRoute } from './sync-route';

export function createApp(api: ApiRouter): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', responseHeaders);
  app.use('*', preflight);
  app.use('*', bodyLimit);
  app.use('*', csrf);

  app.get('/health', (c) => c.json({ ok: true }));
  registerSyncRoute(app);
  registerInviteLandingPage(app);
  registerMediaFileRoutes(app);
  registerGoogleRoutes(app);
  app.all('*', (c) => api.dispatch(c));

  app.notFound(() => errorResponse(new ApiError('not-found', 'no such route')));
  app.onError((err, c) => {
    // Logged by route pattern, never by path: paths can carry invite codes and media tokens.
    const e = asApiError(err, logLabel(c.req.method, new URL(c.req.url).pathname));
    // c.json keeps headers set earlier (e.g. a renewed session cookie); the error's own headers win.
    return c.json(e.body(), e.status as 400, e.headers);
  });
  return app;
}
