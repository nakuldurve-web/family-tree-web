import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AcceptInviteResponseSchema,
  API_ERROR_CODES,
  API_ERROR_STATUS,
  ApiErrorBodySchema,
  apiError,
  buildPath,
  CheckoutRequestSchema,
  CheckoutResponseSchema,
  CreateInviteRequestSchema,
  CreateInviteResponseSchema,
  CreateTreeRequestSchema,
  CreateTreeResponseSchema,
  EmailStartRequestSchema,
  EmailVerifyRequestSchema,
  EmailVerifyResponseSchema,
  EXPORT_CONTENT_TYPES,
  ExportQuerySchema,
  findRoute,
  InvitePreviewSchema,
  InviteListResponseSchema,
  InviteSummarySchema,
  matchPath,
  MEDIA_UPLOAD_METHOD,
  MediaUploadDoneSchema,
  mediaStorageKey,
  MAX_MESSAGE_BYTES,
  MAX_NAME,
  MAX_REPORTED_ISSUES,
  MAX_REQUEST_BODY_BYTES,
  MAX_STRING,
  MediaUploadRequestSchema,
  MediaUploadResponseSchema,
  MediaUrlResponseSchema,
  MeResponseSchema,
  OkResponseSchema,
  queryObject,
  RemovalRequestSchema,
  RemovalResponseSchema,
  ROUTES,
  CLIENT_KIND_HEADER,
  NATIVE_CLIENT_KIND,
  SESSION_COOKIE_NAME,
  SessionTokenSchema,
  TreeListResponseSchema,
  TreeSummarySchema,
  validationError,
  type RouteDef,
  type RouteName,
  type RouteRequest,
} from '../src/index';
import { location, minimalPerson, NOW } from './fixtures';

const ok = (s: z.ZodTypeAny, v: unknown) => {
  const r = s.safeParse(v);
  expect(r.success, r.success ? '' : JSON.stringify(r.error.issues)).toBe(true);
};
const bad = (s: z.ZodTypeAny, v: unknown) => expect(s.safeParse(v).success, JSON.stringify(v).slice(0, 200)).toBe(false);
const pathOf = (s: z.ZodTypeAny, v: unknown) => {
  const r = s.safeParse(v);
  return r.success ? null : r.error.issues[0]?.path;
};

const user = { id: 'u-1', email: 'asha@example.com', displayName: 'Asha', locale: 'mr-IN', country: 'IN' };
const summary = { id: 't1', name: 'Joshi family', role: 'owner', plan: 'free', memberCount: 3 };

describe('auth', () => {
  it('normalises email and validates the code', () => {
    expect(EmailStartRequestSchema.parse({ email: '  Asha@Example.COM ' })).toEqual({ email: 'asha@example.com' });
    bad(EmailStartRequestSchema, { email: 'not-an-email' });
    bad(EmailStartRequestSchema, { email: `${'a'.repeat(250)}@example.com` });
    bad(EmailStartRequestSchema, { email: 'a@b.co', name: 'x' });
    expect(EmailVerifyRequestSchema.parse({ email: 'a@b.co', code: ' 123456 ' })).toEqual({ email: 'a@b.co', code: '123456' });
    bad(EmailVerifyRequestSchema, { email: 'a@b.co', code: '12' });
    bad(EmailVerifyRequestSchema, { email: 'a@b.co', code: '12 34 56' });
    bad(EmailVerifyRequestSchema, { email: 'a@b.co' });
  });

  it('describes the signed-in user', () => {
    ok(EmailVerifyResponseSchema, { user });
    const { country: _c, ...noCountry } = user;
    ok(EmailVerifyResponseSchema, { user: noCountry });
    bad(EmailVerifyResponseSchema, { user: { ...user, locale: 'marathi!' } });
    bad(EmailVerifyResponseSchema, { user: { ...user, country: 'ind' } });
    bad(EmailVerifyResponseSchema, { user: { ...user, password: 'x' } });
    ok(MeResponseSchema, { user, trees: [summary, { id: 't2', name: 'In-laws', role: 'viewer', plan: 'family' }] });
    bad(MeResponseSchema, { user, trees: [{ ...summary, plan: 'gold' }] });
    ok(OkResponseSchema, { ok: true });
    bad(OkResponseSchema, { ok: false });
  });
});

describe('auth transport', () => {
  const token = 'A'.repeat(20) + '-_' + 'z09'.repeat(7);

  it('names the session cookie, the native-client header and the body limit', () => {
    // "__Host-" makes browsers insist on Secure, Path=/ and no Domain.
    expect(SESSION_COOKIE_NAME).toBe('__Host-ft_session');
    expect(SESSION_COOKIE_NAME.startsWith('__Host-')).toBe(true);
    expect(CLIENT_KIND_HEADER).toBe('X-Client');
    expect(NATIVE_CLIENT_KIND).toBe('native');
    expect(MAX_REQUEST_BODY_BYTES).toBe(1_000_000);
    expect(MAX_REQUEST_BODY_BYTES).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
  });

  it('session tokens are URL-safe base64 of a bounded length', () => {
    expect(token).toHaveLength(43);
    ok(SessionTokenSchema, token);
    bad(SessionTokenSchema, 'short');
    bad(SessionTokenSchema, `${token}=`);
    bad(SessionTokenSchema, token.replace('A', '+'));
    bad(SessionTokenSchema, 'a'.repeat(257));
  });

  it('verify answers with a session only for native clients (optional, strict)', () => {
    ok(EmailVerifyResponseSchema, { user, session: { token, expiresAt: NOW } });
    ok(EmailVerifyResponseSchema, { user });
    bad(EmailVerifyResponseSchema, { user, session: { token } });
    bad(EmailVerifyResponseSchema, { user, session: { token: 'bad token', expiresAt: NOW } });
    bad(EmailVerifyResponseSchema, { user, session: { token, expiresAt: NOW, userId: 'u-1' } });
    bad(EmailVerifyResponseSchema, { user, token });
  });
});

describe('trees', () => {
  const create = { name: '  Joshi family ', packs: ['india'], defaultVariant: 'india/mr', referenceLocation: location };

  it('creates a tree with a variant of an enabled pack', () => {
    expect(CreateTreeRequestSchema.parse(create)).toEqual({ ...create, name: 'Joshi family' });
    ok(CreateTreeRequestSchema, { name: 'Plain', packs: [], defaultVariant: '' });
    ok(CreateTreeRequestSchema, { name: 'X', packs: ['india', 'urdu-bn'], defaultVariant: 'india/en-IN' });
  });

  it('rejects inconsistent or malformed tree settings', () => {
    expect(pathOf(CreateTreeRequestSchema, { ...create, defaultVariant: 'urdu/ur' })).toEqual(['defaultVariant']);
    expect(pathOf(CreateTreeRequestSchema, { ...create, defaultVariant: '' })).toEqual(['defaultVariant']);
    bad(CreateTreeRequestSchema, { ...create, defaultVariant: 'india' });
    bad(CreateTreeRequestSchema, { ...create, packs: ['india', 'india'] });
    bad(CreateTreeRequestSchema, { ...create, packs: ['India'] });
    bad(CreateTreeRequestSchema, { ...create, packs: Array.from({ length: 21 }, (_, i) => `p${i}`) });
    bad(CreateTreeRequestSchema, { ...create, name: '   ' });
    bad(CreateTreeRequestSchema, { ...create, name: 'x'.repeat(MAX_NAME + 1) });
    bad(CreateTreeRequestSchema, { ...create, privacy: {} });
    bad(CreateTreeRequestSchema, { ...create, referenceLocation: { lat: 0, lng: 0 } });
  });

  it('summarises trees', () => {
    ok(CreateTreeResponseSchema, { treeId: 't1' });
    ok(TreeSummarySchema, summary);
    ok(TreeListResponseSchema, []);
    ok(TreeListResponseSchema, [summary]);
    bad(TreeSummarySchema, { ...summary, memberCount: -1 });
    bad(TreeSummarySchema, { ...summary, role: 'member' });
    bad(TreeListResponseSchema, { trees: [] });
  });
});

describe('invites', () => {
  it('applies defaults and bounds', () => {
    expect(CreateInviteRequestSchema.parse({ role: 'editor' })).toEqual({ role: 'editor', expiresInDays: 14, maxUses: 1 });
    expect(CreateInviteRequestSchema.parse({ role: 'viewer', personId: 'p1', autoApprove: true, expiresInDays: 90, maxUses: 100 })).toEqual({
      role: 'viewer',
      personId: 'p1',
      autoApprove: true,
      expiresInDays: 90,
      maxUses: 100,
    });
    for (const expiresInDays of [0, 91, 1.5]) bad(CreateInviteRequestSchema, { role: 'editor', expiresInDays });
    for (const maxUses of [0, 101]) bad(CreateInviteRequestSchema, { role: 'editor', maxUses });
  });

  it('never invites an owner and only auto-approves invites tied to a node', () => {
    bad(CreateInviteRequestSchema, { role: 'owner' });
    expect(pathOf(CreateInviteRequestSchema, { role: 'editor', autoApprove: true })).toEqual(['autoApprove']);
    ok(CreateInviteRequestSchema, { role: 'editor', autoApprove: false });
  });

  it('describes created invites, previews and acceptance', () => {
    ok(CreateInviteResponseSchema, { code: 'Ab3dE6gh', url: 'https://example.app/i/Ab3dE6gh', expiresAt: NOW });
    bad(CreateInviteResponseSchema, { code: 'Ab3dE6gh', url: 'javascript:alert(1)', expiresAt: NOW });
    bad(CreateInviteResponseSchema, { code: 'short', url: 'https://example.app/i/x', expiresAt: NOW });
    ok(InvitePreviewSchema, { treeName: 'Joshi', inviterName: 'Ravi', personLabel: 'Asha', role: 'contributor', expired: false });
    ok(InvitePreviewSchema, { treeName: 'Joshi', inviterName: 'Ravi', role: 'viewer', expired: true });
    bad(InvitePreviewSchema, { treeName: 'Joshi', inviterName: 'Ravi', role: 'owner', expired: false });
    bad(InvitePreviewSchema, { treeName: 'Joshi', inviterName: 'Ravi', role: 'viewer', expired: false, members: 4 });
    ok(AcceptInviteResponseSchema, { treeId: 't1' });
    ok(AcceptInviteResponseSchema, { treeId: 't1', claimId: 'c1' });
  });

  it('may name the created invite (optional, so older responses still parse)', () => {
    ok(CreateInviteResponseSchema, { code: 'Ab3dE6gh', url: 'https://example.app/invite/Ab3dE6gh', expiresAt: NOW, inviteId: 'inv-1' });
    bad(CreateInviteResponseSchema, { code: 'Ab3dE6gh', url: 'https://example.app/invite/Ab3dE6gh', expiresAt: NOW, inviteId: '../x' });
  });

  it('lists invites for admins without their codes', () => {
    const inv = { id: 'inv-1', role: 'viewer', personId: 'p1', expiresAt: NOW, maxUses: 2, uses: 1, autoApprove: true, createdAt: NOW, expired: false };
    ok(InviteSummarySchema, inv);
    ok(InviteListResponseSchema, [inv, { ...inv, id: 'inv-2', personId: undefined, autoApprove: false }]);
    bad(InviteSummarySchema, { ...inv, code: 'Ab3dE6gh' });
    bad(InviteSummarySchema, { ...inv, role: 'owner' });
    bad(InviteSummarySchema, { ...inv, uses: -1 });
  });
});

describe('media', () => {
  const upload = { kind: 'photo', mime: 'image/jpeg', bytes: 1_000_000, personIds: ['p1'] };

  it('accepts allow-listed uploads, normalising the MIME type', () => {
    expect(MediaUploadRequestSchema.parse({ ...upload, mime: ' IMAGE/JPEG ' })).toEqual(upload);
    ok(MediaUploadRequestSchema, { ...upload, kind: 'document', mime: 'application/pdf', caption: 'Birth certificate' });
    ok(MediaUploadRequestSchema, { ...upload, kind: 'document', mime: 'image/heic' });
    ok(MediaUploadRequestSchema, { ...upload, kind: 'audio', mime: 'audio/webm', personIds: [] });
  });

  it('rejects disallowed types, sizes and bad people lists', () => {
    bad(MediaUploadRequestSchema, { ...upload, mime: 'image/gif' });
    expect(pathOf(MediaUploadRequestSchema, { ...upload, mime: 'application/pdf' })).toEqual(['mime']);
    expect(pathOf(MediaUploadRequestSchema, { ...upload, bytes: 21 * 1024 * 1024 })).toEqual(['bytes']);
    expect(pathOf(MediaUploadRequestSchema, { ...upload, kind: 'video', mime: 'audio/mp4' })).toEqual(['mime']);
    bad(MediaUploadRequestSchema, { ...upload, bytes: 0 });
    bad(MediaUploadRequestSchema, { ...upload, bytes: 1.5 });
    bad(MediaUploadRequestSchema, { ...upload, personIds: ['p1', 'p1'] });
    bad(MediaUploadRequestSchema, { ...upload, personIds: Array.from({ length: 101 }, (_, i) => `p${i}`) });
    bad(MediaUploadRequestSchema, { ...upload, caption: 'x'.repeat(MAX_STRING + 1) });
    bad(MediaUploadRequestSchema, { ...upload, storageKey: 'k' });
  });

  it('describes signed URLs', () => {
    ok(MediaUploadResponseSchema, { mediaId: 'm1', uploadUrl: 'https://r2.example/put?sig=abc', storageKey: 'trees/t1/m1', expiresAt: NOW });
    ok(MediaUrlResponseSchema, { url: 'http://localhost:8787/media/m1?sig=x', expiresAt: NOW });
    bad(MediaUrlResponseSchema, { url: 'ftp://example/x', expiresAt: NOW });
    bad(MediaUrlResponseSchema, { url: 'https://example/x' });
  });

  it('describes the upload protocol: a PUT to the signed URL, the tree-scoped storage key and the receipt', () => {
    expect(MEDIA_UPLOAD_METHOD).toBe('PUT');
    expect(mediaStorageKey('t1', 'm1')).toBe('trees/t1/media/m1');
    expect(() => mediaStorageKey('../t', 'm1')).toThrow();
    expect(() => mediaStorageKey('t1', '')).toThrow();
    ok(MediaUploadDoneSchema, { mediaId: 'm1', storageKey: 'trees/t1/media/m1', bytes: 10 });
    bad(MediaUploadDoneSchema, { mediaId: 'm1', storageKey: 'trees/t1/media/m1', bytes: -1 });
    bad(MediaUploadDoneSchema, { mediaId: 'm1', storageKey: 'trees/t1/media/m1', bytes: 10, url: 'https://x' });
  });
});

describe('public, export and billing', () => {
  const removal = {
    treeHint: 'Ab3dE6gh',
    personDescription: 'My late grandmother, Sunita Joshi',
    requesterName: 'Meera',
    requesterContact: 'meera@example.com',
    reason: 'I did not consent to her photos being shared.',
  };

  it('accepts removal requests from non-members', () => {
    ok(RemovalRequestSchema, removal);
    ok(RemovalRequestSchema, { ...removal, treeHint: '6f1c2a5e-8b7d-4c1e-9f3a-2b4c6d8e0a1b' });
    ok(RemovalResponseSchema, { requestId: 'r1' });
  });

  it('rejects incomplete or malformed removal requests', () => {
    bad(RemovalRequestSchema, { ...removal, treeHint: 'https://example.app/i/abc' });
    bad(RemovalRequestSchema, { ...removal, reason: '  ' });
    bad(RemovalRequestSchema, { ...removal, requesterContact: 'x' });
    bad(RemovalRequestSchema, { ...removal, personDescription: 'x'.repeat(MAX_STRING + 1) });
    bad(RemovalRequestSchema, { ...removal, captcha: 'x' });
  });

  it('parses export queries with a default and ignores unknown parameters', () => {
    expect(ExportQuerySchema.parse(queryObject(''))).toEqual({ format: 'json' });
    expect(ExportQuerySchema.parse(queryObject('?format=gedcom&_=123'))).toEqual({ format: 'gedcom' });
    bad(ExportQuerySchema, queryObject('format=xml'));
    expect(EXPORT_CONTENT_TYPES.gedcom).toBe('text/vnd.familysearch.gedcom');
  });

  it('checks out the family plan only', () => {
    ok(CheckoutRequestSchema, { plan: 'family', provider: 'razorpay', period: 'year' });
    ok(CheckoutRequestSchema, { plan: 'family', provider: 'stripe', period: 'month' });
    bad(CheckoutRequestSchema, { plan: 'free', provider: 'stripe', period: 'month' });
    bad(CheckoutRequestSchema, { plan: 'family', provider: 'paypal', period: 'month' });
    bad(CheckoutRequestSchema, { plan: 'family', provider: 'stripe', period: 'week' });
    ok(CheckoutResponseSchema, { url: 'https://checkout.stripe.com/c/pay/cs_test' });
  });
});

describe('errors', () => {
  it('maps every code to a 4xx/5xx status', () => {
    expect(Object.keys(API_ERROR_STATUS).sort()).toEqual([...API_ERROR_CODES].sort());
    for (const code of API_ERROR_CODES) {
      expect(API_ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(API_ERROR_STATUS[code]).toBeLessThan(600);
    }
  });

  it('builds valid error bodies', () => {
    const e = apiError('not-found', 'tree t1 not found');
    expect(e).toEqual({ error: { code: 'not-found', message: 'tree t1 not found' } });
    ok(ApiErrorBodySchema, e);
    ok(ApiErrorBodySchema, apiError('internal', 'x'.repeat(5000)));
    bad(ApiErrorBodySchema, { error: { code: 'teapot', message: '' } });
    bad(ApiErrorBodySchema, { error: 'not found' });
    bad(ApiErrorBodySchema, { error: { code: 'internal', message: '', stack: 'at …' } });
  });

  it('converts zod errors into validation-failed bodies', () => {
    const r = CreateInviteRequestSchema.safeParse({ role: 'owner', maxUses: 0 });
    expect(r.success).toBe(false);
    if (r.success) return;
    const body = validationError(r.error);
    expect(body.error.code).toBe('validation-failed');
    expect(body.error.issues?.map((i) => i.path[0]).sort()).toEqual(['maxUses', 'role']);
    ok(ApiErrorBodySchema, body);
    const many = z.array(z.string()).safeParse(Array.from({ length: 50 }, () => 1));
    if (!many.success) expect(validationError(many.error).error.issues).toHaveLength(MAX_REPORTED_ISSUES);
  });
});

describe('route table', () => {
  const names = Object.keys(ROUTES) as RouteName[];
  const examples: Record<string, string> = { id: 'tree-1', mediaId: 'm-1', code: 'Ab3dE6gh', inviteId: 'inv-1' };

  it('has the routes the plan lists', () => {
    const table = names.map((n) => `${ROUTES[n].method} ${ROUTES[n].path}`).sort();
    expect(table).toEqual(
      [
        'POST /auth/email/start',
        'GET /auth/methods',
        'POST /auth/email/verify',
        'POST /auth/logout',
        'GET /me',
        'POST /trees',
        'GET /trees',
        'GET /trees/:id',
        'DELETE /trees/:id',
        'POST /trees/:id/leave',
        'POST /trees/:id/invites',
        'GET /invites/:code',
        'POST /invites/:code/accept',
        'POST /trees/:id/media/upload-url',
        'GET /trees/:id/media/:mediaId/url',
        'POST /public/removal-requests',
        'GET /trees/:id/export',
        'POST /trees/:id/checkout',
        // Stage 3 additions.
        'DELETE /me',
        'GET /trees/:id/invites',
        'DELETE /trees/:id/invites/:inviteId',
        'POST /trees/:id/messages',
        'GET /trees/:id/messages',
        'DELETE /trees/:id/messages/:messageId',
        // Profile and session additions.
        'POST /me',
        'POST /auth/logout-all',
        // Import.
        'POST /trees/:id/import',
        'GET /trees/:id/import-order',
        // Copying photos from the old site.
        'POST /trees/:id/media/fetch-remote',
        // The caller's own Google photo.
        'GET /me/google-photo',
      ].sort(),
    );
  });

  it.each(names)('%s is internally consistent', (name) => {
    const route: RouteDef = ROUTES[name];
    const paramNames = route.path
      .split('/')
      .filter((s) => s.startsWith(':'))
      .map((s) => s.slice(1));
    if (paramNames.length === 0) expect(route.params).toBeNull();
    else {
      expect(route.params).toBeInstanceOf(z.ZodObject);
      const shape = (route.params as z.AnyZodObject).shape as Record<string, unknown>;
      expect(Object.keys(shape).sort()).toEqual([...paramNames].sort());
      const params = Object.fromEntries(paramNames.map((p) => [p, examples[p] ?? 'x']));
      expect(route.params?.safeParse(params).success).toBe(true);
    }
    if (route.method !== 'POST') expect(route.request).toBeNull();
    if (route.responseType === 'json') expect(route.response).not.toBeNull();
    else expect(route.response).toBeNull();
    // Every route resolves back to itself.
    const params = Object.fromEntries(paramNames.map((p) => [p, examples[p] ?? 'x']));
    const path = buildPath(route.path, params as never);
    expect(findRoute(route.method, path)).toMatchObject({ name, params });
    expect(findRoute(route.method.toLowerCase(), `${path}/`)?.name).toBe(name);
  });

  it('public routes are exactly sign-in, invite preview and removal requests', () => {
    expect(names.filter((n) => ROUTES[n].auth === 'public').sort()).toEqual(['authEmailStart', 'authEmailVerify', 'authMethods', 'previewInvite', 'removalRequest']);
  });

  it('no two routes with the same method can match the same path', () => {
    for (const a of names) {
      for (const b of names) {
        if (a >= b || ROUTES[a].method !== ROUTES[b].method) continue;
        const sa = ROUTES[a].path.split('/');
        const sb = ROUTES[b].path.split('/');
        const disjoint = sa.length !== sb.length || sa.some((s, i) => !s.startsWith(':') && !sb[i]!.startsWith(':') && s !== sb[i]);
        expect(disjoint, `${a} vs ${b}`).toBe(true);
      }
    }
  });

  it('findRoute rejects unknown paths and methods', () => {
    expect(findRoute('GET', '/nope')).toBeNull();
    expect(findRoute('PUT', '/trees')).toBeNull();
    expect(findRoute('GET', '/trees/t1/media/upload-url')).toBeNull();
    expect(findRoute('POST', '/trees/t1/media/upload-url')?.name).toBe('mediaUploadUrl');
    expect(findRoute('GET', '/trees/t1/media/m1/url')).toMatchObject({ name: 'mediaUrl', params: { id: 't1', mediaId: 'm1' } });
  });

  it('buildPath encodes values and requires every parameter', () => {
    expect(buildPath('/trees/:id/media/:mediaId/url', { id: 'a b', mediaId: 'x/y' })).toBe('/trees/a%20b/media/x%2Fy/url');
    expect(buildPath('/me', {})).toBe('/me');
    expect(() => buildPath('/trees/:id', {} as never)).toThrow(/id/);
    expect(() => buildPath('/trees/:id', { id: '' })).toThrow(/id/);
  });

  it('buildPath refuses dot segments, which URL parsers resolve to another route', () => {
    // new URL('/trees/..', base).pathname === '/', so DELETE buildPath('/trees/:id', { id: '..' }) would hit a different path.
    expect(() => buildPath('/trees/:id', { id: '..' })).toThrow(/id/);
    expect(() => buildPath('/trees/:id/media/:mediaId/url', { id: 't1', mediaId: '.' })).toThrow(/mediaId/);
    expect(buildPath('/trees/:id', { id: '...' })).toBe('/trees/...');
    expect(new URL(buildPath('/trees/:id', { id: '.x.' }), 'https://app.example').pathname).toBe('/trees/.x.');
  });

  it('matchPath decodes parameters and rejects malformed encodings', () => {
    expect(matchPath('/trees/:id', '/trees/a%20b')).toEqual({ id: 'a b' });
    expect(matchPath('/trees/:id', '/trees/%E0%A4')).toBeNull();
    expect(matchPath('/trees/:id', '/trees')).toBeNull();
    expect(matchPath('/trees/:id', '/forests/1')).toBeNull();
    const p = matchPath('/x/:__proto__', '/x/1');
    expect(p && Object.prototype.hasOwnProperty.call(p, '__proto__')).toBe(true);
  });

  it('DELETE /me deletes the account; GET /me still reads it', () => {
    expect(findRoute('DELETE', '/me')?.name).toBe('deleteAccount');
    expect(findRoute('GET', '/me')?.name).toBe('me');
    expect(findRoute('DELETE', '/trees/t1/invites/inv-1')).toMatchObject({ name: 'revokeInvite', params: { id: 't1', inviteId: 'inv-1' } });
    expect(findRoute('GET', '/trees/t1/invites')?.name).toBe('listInvites');
  });

  it('request types follow the schemas', () => {
    const invite: RouteRequest<'createInvite'> = { role: 'viewer' };
    expect(ROUTES.createInvite.request.parse(invite)).toMatchObject({ expiresInDays: 14 });
  });
});

// ───────────── every route: one valid example per schema, then systematic invalid variants ─────────────

type Example = { request?: Record<string, unknown>; response?: unknown };
const ROUTE_EXAMPLES: { [N in RouteName]: Example } = {
  authEmailStart: { request: { email: 'asha@example.com' }, response: { ok: true } },
  authMethods: { response: { email: false, testCodes: true, google: true } },
  authEmailVerify: { request: { email: 'asha@example.com', code: '123456' }, response: { user } },
  authLogout: { response: { ok: true } },
  authLogoutAll: { response: { ok: true } },
  me: { response: { user, trees: [summary], hasGooglePhoto: true } },
  googlePhoto: {},
  updateMe: { request: { displayName: 'Asha Joshi', locale: 'mr-IN' }, response: { user } },
  createTree: { request: { name: 'Joshi', packs: ['india'], defaultVariant: 'india/mr', referenceLocation: location }, response: { treeId: 't1' } },
  listTrees: { response: [summary] },
  getTree: { response: summary },
  deleteTree: { response: { ok: true } },
  leaveTree: { response: { ok: true } },
  createInvite: { request: { personId: 'p1', role: 'viewer', expiresInDays: 7, maxUses: 2, autoApprove: true }, response: { code: 'Ab3dE6gh', url: 'https://app.example/i/Ab3dE6gh', expiresAt: NOW } },
  previewInvite: { response: { treeName: 'Joshi', inviterName: 'Ravi', personLabel: 'Asha', role: 'viewer', expired: false } },
  acceptInvite: { response: { treeId: 't1', claimId: 'c1' } },
  mediaUploadUrl: { request: { kind: 'photo', mime: 'image/jpeg', bytes: 10, personIds: ['p1'], caption: 'c' }, response: { mediaId: 'm1', uploadUrl: 'https://r2.example/put', storageKey: 'trees/t1/m1', expiresAt: NOW } },
  mediaUrl: { response: { url: 'https://r2.example/get', expiresAt: NOW } },
  fetchRemoteMedia: { request: { url: 'https://lh3.googleusercontent.com/abc=s0' } },
  removalRequest: { request: { treeHint: 'Ab3dE6gh', personDescription: 'My grandmother', requesterName: 'Meera', requesterContact: 'meera@example.com', reason: 'No consent' }, response: { requestId: 'r1' } },
  exportTree: {},
  checkout: { request: { plan: 'family', provider: 'stripe', period: 'year' }, response: { url: 'https://checkout.stripe.com/c/pay/x' } },
  deleteAccount: { response: { ok: true } },
  listInvites: { response: [{ id: 'inv-1', role: 'viewer', expiresAt: NOW, maxUses: 1, uses: 0, autoApprove: false, createdAt: NOW, expired: false }] },
  revokeInvite: { response: { ok: true } },
  sendAdminMessage: { request: { text: 'Please correct my name', personId: 'p1' }, response: { messageId: 'msg-1' } },
  listAdminMessages: { response: [{ id: 'msg-1', fromUserId: 'u1', fromName: 'Asha', fromEmail: 'asha@example.com', personId: 'p1', text: 'Please correct my name', createdAt: NOW }] },
  closeAdminMessage: { response: { ok: true } },
  importTree: {
    request: {
      source: 'gedcom',
      records: { persons: [minimalPerson], names: [], parentLinks: [], unions: [], ties: [], events: [], attributes: [], places: [], notes: [] },
    },
    response: { counts: { persons: 1, names: 0, parentLinks: 0, unions: 0, ties: 0, events: 0, attributes: 0, places: 0, notes: 0 }, seq: 2, commits: 1 },
  },
  importOrder: { response: { groups: [{ parentId: 'p1', childIds: ['p2', 'p3'] }] } },
};

/** Top-level keys a schema cannot do without (an object schema, possibly wrapped in refinements). */
function requiredKeys(schema: z.ZodTypeAny): string[] {
  let s: z.ZodTypeAny = schema;
  while (s instanceof z.ZodEffects) s = s.innerType();
  if (!(s instanceof z.ZodObject)) return [];
  return Object.entries(s.shape as Record<string, z.ZodTypeAny>)
    .filter(([, f]) => !f.isOptional() && !(f instanceof z.ZodDefault))
    .map(([k]) => k);
}

describe('every route schema', () => {
  const names = Object.keys(ROUTES) as RouteName[];

  it.each(names)('%s: the example is valid, unknown keys and missing required keys are not', (name) => {
    const route: RouteDef = ROUTES[name];
    const ex = ROUTE_EXAMPLES[name];
    for (const [part, schema, value] of [
      ['request', route.request, ex.request],
      ['response', route.response, ex.response],
    ] as const) {
      expect(value === undefined, `${name} ${part}: example present iff schema present`).toBe(schema === null);
      if (!schema || value === undefined) continue;
      ok(schema, value);
      const objects = Array.isArray(value) ? value : [value];
      for (const obj of objects as Record<string, unknown>[]) {
        const withExtra = { ...obj, unexpected: 1 };
        bad(schema, Array.isArray(value) ? [withExtra] : withExtra);
        let inner: z.ZodTypeAny = schema;
        if (inner instanceof z.ZodArray) inner = inner.element as z.ZodTypeAny;
        for (const k of requiredKeys(inner)) {
          const { [k]: _dropped, ...rest } = obj;
          bad(schema, Array.isArray(value) ? [rest] : rest);
        }
      }
    }
  });
});
