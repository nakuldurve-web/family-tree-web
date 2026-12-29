import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  DEFAULT_DISPLAY_NAME,
  EmailSchema,
  GOOGLE_START_PATH,
  ProfileNameSchema,
  type AuthMethodsResponse,
  type GoogleSignInError,
} from '@ft/api-contract';
import { api, ApiError } from '../api/client';
import { localMessage, t, type MessageKey } from '../i18n';
import { navigate, safeNext } from '../router';
import { useSession } from '../session';
import { safeLocalStorage } from '../sync/storage';
import { WelcomeArt } from '../ui/Brand';
import { LanguageButton } from '../ui/LanguageButton';
import { Field, Link } from '../ui/common';
import { JoinSteps } from '../help/JoinSteps';
import { errorText } from '../ui/errors';

const TESTER_KEY = 'ft.testerKey';

type Step = { name: 'email' } | { name: 'code'; email: string; testCode?: string } | { name: 'displayName' };

/** The `next` path for the Google flow: the path itself, so Google returns there signed in. */
export function googleHref(next: string): string {
  const n = safeNext(next);
  return n === '/' ? GOOGLE_START_PATH : `${GOOGLE_START_PATH}?next=${encodeURIComponent(n)}`;
}

function signinErrorKey(code: GoogleSignInError | 'unknown'): MessageKey {
  return `signin.error.${code}` as MessageKey;
}

export function SignInScreen({ next, signinError, usedInvite }: { next: string; signinError?: GoogleSignInError | 'unknown'; usedInvite?: boolean }) {
  const { refresh, me } = useSession();
  const [methods, setMethods] = useState<AuthMethodsResponse | null>(null);
  const [methodsError, setMethodsError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ name: 'email' });
  const [email, setEmail] = useState('');
  const [testerKey, setTesterKey] = useState(() => safeLocalStorage()?.getItem(TESTER_KEY) ?? '');
  const [code, setCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(signinError ? t(signinErrorKey(signinError)) : null);
  const id = useId();
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    api
      .authMethods()
      .then((m) => live && setMethods(m))
      .catch((err) => live && setMethodsError(errorText(err)));
    return () => {
      live = false;
    };
  }, []);

  // Already signed in (e.g. came back to /signin): go on.
  useEffect(() => {
    if (me && step.name !== 'displayName') navigate(safeNext(next), { replace: true });
  }, [me, next, step.name]);

  useEffect(() => {
    if (step.name === 'code') codeRef.current?.focus();
  }, [step.name]);

  async function start(e?: FormEvent) {
    e?.preventDefault();
    const parsed = EmailSchema.safeParse(email);
    if (!parsed.success) {
      setError(t('signin.invalidEmail'));
      return;
    }
    setBusy(true);
    setError(null);
    const key = testerKey.trim();
    try {
      if (methods?.testCodes) {
        try {
          if (key) safeLocalStorage()?.setItem(TESTER_KEY, key);
          else safeLocalStorage()?.removeItem(TESTER_KEY);
        } catch {
          // Not remembered; it still works for this sign-in.
        }
      }
      const res = await api.call('authEmailStart', { body: { email: parsed.data, ...(methods?.testCodes && key ? { testKey: key } : {}) } });
      setCode('');
      setStep({ name: 'code', email: parsed.data, ...(res.testCode ? { testCode: res.testCode } : {}) });
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'unavailable' ? t('signin.unavailable') : err instanceof ApiError && err.code === 'validation-failed' ? t('signin.invalidEmail') : errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e?: FormEvent, override?: string) {
    e?.preventDefault();
    if (step.name !== 'code') return;
    const value = (override ?? code).trim();
    if (!/^[0-9]{6}$/.test(value)) {
      setError(t('signin.invalidCode'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.call('authEmailVerify', { body: { email: step.email, code: value } });
      if (res.user.displayName === DEFAULT_DISPLAY_NAME) {
        setStep({ name: 'displayName' });
        setBusy(false);
        return;
      }
      await refresh();
      navigate(safeNext(next), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'invalid-code' ? t('signin.invalidCode') : errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveName(e: FormEvent) {
    e.preventDefault();
    const parsed = ProfileNameSchema.safeParse(displayName);
    if (!parsed.success) {
      setError(localMessage(parsed.error.issues[0]?.message ?? t('common.error'), 'validation-failed'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.call('updateMe', { body: { displayName: parsed.data } });
      await refresh();
      navigate(safeNext(next), { replace: true });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const noMethods = methods && !methods.email && !methods.google && !methods.testCodes;
  const emailOn = methods && (methods.email || methods.testCodes);

  return (
    <main className="auth-page">
      <WelcomeArt className="auth-hero" />
      <div className="auth-card">
        <LanguageButton />
        <h1 className="brand">{t('app.name')}</h1>
        {step.name === 'email' && (
          <>
            {usedInvite ? <p className="banner">{t('join.used.signin')}</p> : <p className="muted">{t('signin.intro')}</p>}
            {error && (
              <p className="banner banner-error" role="alert">
                {error}
              </p>
            )}
            {!methods && !methodsError && <p aria-busy="true">{t('common.loading')}</p>}
            {methodsError && <p className="banner banner-error">{methodsError}</p>}
            {noMethods && <p className="banner">{t('signin.noMethods')}</p>}
            {methods?.google && (
              <a className="button button-google" href={googleHref(next)}>
                <span aria-hidden="true" className="g-mark">
                  G
                </span>
                {t('signin.google')}
              </a>
            )}
            {methods?.google && !usedInvite && next.startsWith('/join/') && <JoinSteps />}
            {methods?.google && emailOn && <p className="divider">{t('signin.or')}</p>}
            {emailOn && (
              <form onSubmit={start} className="stack" noValidate>
                <Field label={t('signin.email')} htmlFor={`${id}-email`}>
                  <input
                    id={`${id}-email`}
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </Field>
                {methods?.testCodes && (
                  <Field label={t('signin.testerKey')} help={t('signin.testerKeyHelp')} htmlFor={`${id}-key`}>
                    <input id={`${id}-key`} type="password" autoComplete="off" value={testerKey} onChange={(e) => setTesterKey(e.target.value)} />
                  </Field>
                )}
                <button type="submit" className="button" disabled={busy}>
                  {busy ? t('signin.sending') : t('signin.sendCode')}
                </button>
              </form>
            )}
            <p className="small">
              <Link to="/help">{t('help.title')}</Link>
            </p>
          </>
        )}

        {step.name === 'code' && (
          <form onSubmit={verify} className="stack" noValidate>
            {step.testCode ? (
              <div className="test-code" aria-live="polite">
                <p>{t('signin.testCode')}</p>
                <p className="test-code-value" data-testid="test-code">
                  {step.testCode}
                </p>
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    setCode(step.testCode ?? '');
                    void verify(undefined, step.testCode);
                  }}
                >
                  {t('signin.useCode')}
                </button>
              </div>
            ) : (
              <p className="banner">{t('signin.codeSent', { email: step.email })}</p>
            )}
            {error && (
              <p className="banner banner-error" role="alert">
                {error}
              </p>
            )}
            <Field label={t('signin.code')} htmlFor={`${id}-code`}>
              <input
                id={`${id}-code`}
                ref={codeRef}
                className="code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
              />
            </Field>
            <button type="submit" className="button" disabled={busy || code.length !== 6}>
              {busy ? t('signin.verifying') : t('signin.verify')}
            </button>
            <div className="row-between">
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setStep({ name: 'email' });
                  setError(null);
                }}
              >
                {t('signin.otherEmail')}
              </button>
              <button type="button" className="link-button" disabled={busy} onClick={() => void start()}>
                {t('signin.resend')}
              </button>
            </div>
          </form>
        )}

        {step.name === 'displayName' && (
          <form onSubmit={saveName} className="stack">
            <h2>{t('signin.nameTitle')}</h2>
            <p className="muted">{t('signin.nameHelp')}</p>
            {error && (
              <p className="banner banner-error" role="alert">
                {error}
              </p>
            )}
            <Field label={t('signin.name')} htmlFor={`${id}-name`}>
              <input id={`${id}-name`} autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={200} required autoFocus />
            </Field>
            <button type="submit" className="button" disabled={busy || displayName.trim() === ''}>
              {busy ? t('common.saving') : t('signin.continue')}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
