import { useEffect, useState } from 'react';
import type { AuthMethodsResponse, RouteResponse } from '@ft/api-contract';
import { api, ApiError } from '../api/client';
import { t, type MessageKey } from '../i18n';
import { navigate, routePath, type Route } from '../router';
import { useSession, type Me } from '../session';
import { JoinSteps } from '../help/JoinSteps';
import { AccountMenu } from '../ui/AccountMenu';
import { LanguageButton } from '../ui/LanguageButton';
import { errorText } from '../ui/errors';
import { BrandMark, WelcomeArt } from '../ui/Brand';
import { Link } from '../ui/common';
import { googleHref } from './SignIn';

type Preview = RouteResponse<'previewInvite'>;

export function JoinScreen({ code, me }: { code: string; me: Me | null }) {
  const { refresh } = useSession();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [methods, setMethods] = useState<AuthMethodsResponse | null>(null);
  const google = methods && methods.google;

  // Straight to Google from here where it is offered: one screen less for an invitee.
  useEffect(() => {
    if (me) return;
    let live = true;
    api
      .authMethods()
      .then((m) => live && setMethods(m))
      .catch(() => live && setMethods({ google: false, email: true, testCodes: false }));
    return () => {
      live = false;
    };
  }, [me]);

  useEffect(() => {
    let live = true;
    api
      .call('previewInvite', { params: { code } })
      .then(async (p) => {
        if (!live) return;
        if (!p.expired) return setPreview(p);
        // Used up or expired: whoever already joined goes to their tree, anyone else to the home page.
        const joined = me ? await api.call('acceptInvite', { params: { code } }).catch(() => null) : null;
        if (live) leave(joined ? { name: 'tree', treeId: joined.treeId } : { name: 'home', usedInvite: code });
      })
      .catch((err) => {
        if (!live) return;
        forget();
        setError(err instanceof ApiError && (err.code === 'not-found' || err.code === 'validation-failed') ? t('join.invalid') : errorText(err));
      });
    return () => {
      live = false;
    };
  }, [code, me]);

  function forget() {
    try {
      sessionStorage.removeItem('ft.pendingInvite');
    } catch {
      // Nothing stored.
    }
  }
  function leave(to: Route) {
    forget();
    navigate(routePath(to), { replace: true });
  }

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.call('acceptInvite', { params: { code } });
      forget();
      await refresh();
      navigate(routePath({ name: 'tree', treeId: res.treeId }), { replace: true });
    } catch (err) {
      // The last use was taken, or it expired, while this page was open.
      const spent = err instanceof ApiError && (err.code === 'gone' || err.code === 'conflict') && (await api.call('previewInvite', { params: { code } }).catch(() => null))?.expired;
      if (spent) return leave({ name: 'home', usedInvite: code });
      setError(err instanceof ApiError && err.code === 'not-found' ? t('join.invalid') : errorText(err));
      setBusy(false);
    }
  }

  const here = routePath({ name: 'join', code });

  function remember() {
    try {
      sessionStorage.setItem('ft.pendingInvite', code);
    } catch {
      // The next parameter carries it anyway.
    }
  }
  const otherSignIn = () => {
    remember();
    navigate(routePath({ name: 'signin', next: here }));
  };

  return (
    <div className="page">
      <header className="topbar">
        <span className="brand">
          <BrandMark size={32} />
          {t('app.name')}
        </span>
        <LanguageButton />
        {me && <AccountMenu me={me} />}
      </header>
      <main className="content narrow">
        <WelcomeArt className="join-art" />
        <div className="card stack">
          <h1>{t('join.title')}</h1>
          {!preview && !error && <p aria-busy="true">{t('common.loading')}</p>}
          {error && (
            <p className="banner banner-error" role="alert">
              {error}
            </p>
          )}
          {error && !preview && (
            <p>
              <Link to="/">{t('join.home')}</Link>
            </p>
          )}
          {preview && (
            <>
              <p className="lead">{t('join.invited', { inviter: preview.inviterName || t('review.someone'), tree: preview.treeName })}</p>
              <p className="muted">{t(`join.can.${preview.role}` as MessageKey)}</p>
              {preview.personLabel && <p className="banner">{t('join.isThisYou', { person: preview.personLabel })}</p>}
              {me ? (
                <button type="button" className="button" disabled={busy} onClick={() => void accept()}>
                  {busy ? t('join.accepting') : t('join.accept')}
                </button>
              ) : google === null ? (
                <p aria-busy="true">{t('common.loading')}</p>
              ) : google ? (
                <>
                  <a className="button button-google" href={googleHref(here)} onClick={remember}>
                    <span aria-hidden="true" className="g-mark">
                      G
                    </span>
                    {t('signin.google')}
                  </a>
                  <JoinSteps />
                  {/* Without email codes the only other way is for testers: say so, or it looks like the way in without Google. */}
                  {(methods?.email || methods?.testCodes) && (
                    <button type="button" className="link-button align-start" onClick={otherSignIn}>
                      {t(methods.email ? 'join.otherSignIn' : 'join.testerSignIn')}
                    </button>
                  )}
                </>
              ) : (
                <button type="button" className="button" onClick={otherSignIn}>
                  {t('join.signIn')}
                </button>
              )}
              {(me || google === false) && (
                <p className="small">
                  <Link to="/help#joining">{t('join.next.help')}</Link>
                </p>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
