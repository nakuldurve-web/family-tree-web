/** The production set of REST handlers. */
import { registerAccountRoutes } from './account';
import { registerGooglePhotoRoutes } from './auth/google-photo';
import { registerAuthRoutes } from './auth/routes';
import { registerBillingRoutes } from './billing';
import { registerExportRoutes } from './export';
import { ApiRouter } from './http/router';
import { registerImportRoutes } from './import';
import { registerInviteRoutes } from './invites';
import { registerMessageRoutes } from './messages';
import { registerMediaRoutes } from './media';
import { registerMeRoutes } from './me';
import { registerPublicRoutes } from './public';
import { registerRemoteMediaRoutes } from './remote-media';
import { registerTreeRoutes } from './trees';

export function buildApiRouter(): ApiRouter {
  const api = new ApiRouter();
  registerAuthRoutes(api);
  registerMeRoutes(api);
  registerGooglePhotoRoutes(api);
  registerTreeRoutes(api);
  registerInviteRoutes(api);
  registerMessageRoutes(api);
  registerMediaRoutes(api);
  registerRemoteMediaRoutes(api);
  registerExportRoutes(api);
  registerImportRoutes(api);
  registerPublicRoutes(api);
  registerBillingRoutes(api);
  registerAccountRoutes(api);
  return api;
}

export const apiRouter = buildApiRouter();
