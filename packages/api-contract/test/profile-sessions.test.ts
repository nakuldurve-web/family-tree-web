/**
 * Profile and session routes: updateMe (POST /me), authLogoutAll
 * (POST /auth/logout-all), the optional first-sign-in displayName on
 * authEmailVerify and the neutral default display name. All additions are
 * backward compatible: every request and response that parsed before still
 * parses. All data is fictional.
 */
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  DEFAULT_DISPLAY_NAME,
  EmailVerifyRequestSchema,
  EmailVerifyResponseSchema,
  findRoute,
  MAX_NAME,
  MeUserSchema,
  OkResponseSchema,
  ProfileNameSchema,
  ROUTES,
  SESSION_MAX_AGE_DAYS,
  UpdateMeRequestSchema,
  UpdateMeResponseSchema,
} from '../src/index';

const ok = (s: z.ZodTypeAny, v: unknown): unknown => {
  const r = s.safeParse(v);
  expect(r.success, r.success ? '' : JSON.stringify(r.error.issues)).toBe(true);
  return r.success ? r.data : undefined;
};
const bad = (s: z.ZodTypeAny, v: unknown) => expect(s.safeParse(v).success, JSON.stringify(v).slice(0, 200)).toBe(false);

const user = { id: 'u-1', email: 'asha@example.com', displayName: 'Asha', locale: 'mr-IN', country: 'IN' };

describe('updateMe (POST /me)', () => {
  it('is a session route with a strict body and the user as its answer', () => {
    expect(ROUTES.updateMe).toMatchObject({ method: 'POST', path: '/me', auth: 'session', params: null, query: null, responseType: 'json' });
    expect(ROUTES.updateMe.request).toBe(UpdateMeRequestSchema);
    expect(ROUTES.updateMe.response).toBe(UpdateMeResponseSchema);
    expect(findRoute('POST', '/me')?.name).toBe('updateMe');
    // GET and DELETE /me keep their routes.
    expect(findRoute('GET', '/me')?.name).toBe('me');
    expect(findRoute('DELETE', '/me')?.name).toBe('deleteAccount');
    ok(UpdateMeResponseSchema, { user });
    bad(UpdateMeResponseSchema, { user, trees: [] });
  });

  it('takes a display name, a locale or both, and nothing else', () => {
    expect(ok(UpdateMeRequestSchema, { displayName: '  Asha Joshi  ' })).toEqual({ displayName: 'Asha Joshi' });
    ok(UpdateMeRequestSchema, { locale: 'hi-IN' });
    ok(UpdateMeRequestSchema, { displayName: 'आशा जोशी', locale: 'mr' });
    bad(UpdateMeRequestSchema, {});
    bad(UpdateMeRequestSchema, { displayName: 'Asha', email: 'other@example.com' });
    bad(UpdateMeRequestSchema, { country: 'IN' });
    bad(UpdateMeRequestSchema, { locale: 'not a locale' });
    bad(UpdateMeRequestSchema, { locale: '' });
    bad(UpdateMeRequestSchema, { displayName: null });
  });

  it('refuses empty, overlong and control-character names but keeps joiners that Indic scripts need', () => {
    bad(ProfileNameSchema, '');
    bad(ProfileNameSchema, '   ');
    bad(ProfileNameSchema, 'x'.repeat(MAX_NAME + 1));
    ok(ProfileNameSchema, 'x'.repeat(MAX_NAME));
    bad(ProfileNameSchema, 'Asha\nJoshi');
    bad(ProfileNameSchema, 'Asha\u0000');
    // Bidi overrides can disguise a name; they are refused.
    bad(ProfileNameSchema, 'Asha\u202Eihsoj');
    bad(ProfileNameSchema, 'Asha\u2066x');
    // Zero-width joiner and non-joiner are part of Devanagari and Malayalam spelling.
    ok(ProfileNameSchema, 'क्\u200Dष');
    ok(ProfileNameSchema, 'क्\u200Cष');
  });
});

describe('authLogoutAll (POST /auth/logout-all)', () => {
  it('is a session route without a body that answers ok', () => {
    expect(ROUTES.authLogoutAll).toMatchObject({ method: 'POST', path: '/auth/logout-all', auth: 'session', params: null, query: null, request: null, responseType: 'json' });
    expect(ROUTES.authLogoutAll.response).toBe(OkResponseSchema);
    expect(findRoute('POST', '/auth/logout-all')?.name).toBe('authLogoutAll');
    expect(findRoute('POST', '/auth/logout')?.name).toBe('authLogout');
  });
});

describe('authEmailVerify', () => {
  it('still accepts the old body, and an optional display name for a first sign-in', () => {
    ok(EmailVerifyRequestSchema, { email: 'asha@example.com', code: '123456' });
    expect(ok(EmailVerifyRequestSchema, { email: 'asha@example.com', code: '123456', displayName: ' Asha ' })).toMatchObject({ displayName: 'Asha' });
    bad(EmailVerifyRequestSchema, { email: 'asha@example.com', code: '123456', displayName: '' });
    bad(EmailVerifyRequestSchema, { email: 'asha@example.com', code: '123456', displayName: 'a\tb' });
    bad(EmailVerifyRequestSchema, { email: 'asha@example.com', code: '123456', locale: 'mr' });
    ok(EmailVerifyResponseSchema, { user });
  });

  it('names a neutral default display name that is a valid profile name', () => {
    expect(DEFAULT_DISPLAY_NAME).toBe('New member');
    ok(ProfileNameSchema, DEFAULT_DISPLAY_NAME);
    ok(MeUserSchema, { ...user, displayName: DEFAULT_DISPLAY_NAME });
  });

  it('documents the absolute session lifetime', () => {
    expect(SESSION_MAX_AGE_DAYS).toBe(90);
  });
});
