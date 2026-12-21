import { useEffect, useState } from 'react';
import type { RouteResponse } from '@ft/api-contract';
import { api, ApiError } from '../api/client';
import { t, type MessageKey } from '../i18n';
import { navigate, routePath } from '../router';
import { useSession, type Me } from '../session';
import { AccountMenu } from '../ui/AccountMenu';
import { errorText } from '../ui/errors';
import { BrandMark, WelcomeArt } from '../ui/Brand';

type Preview = RouteResponse<'previewInvite'>;

export function JoinScreen({ code, me }: { code: string; me: Me | null }) {
  const { refresh } = useSession();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .call('previewInvite', { params: { code } })
      .then((p) => live && setPreview(p))
      .catch((err) => {
        if (!live) return;
        try {
          sessionStorage.removeItem('ft.pendingInvite');
        } catch {
          // Nothing stored.
        }
        setError(err instanceof ApiError && (err.code === 'not-found' || err.code === 'validation-failed') ? t('join.invalid') : err instanceof ApiError && err.code === 'gone' ? t('join.expired') : errorText(err));
      });
    return () => {
      live = false;
    };
  }, [code]);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.call('acceptInvite', { params: { code } });
      try {
        sessionStorage.removeItem('ft.pendingInvite');
      } catch {
        // Nothing stored.
      }
      await refresh();
      navigate(routePath({ name: 'tree', treeId: res.treeId }), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'gone' ? t('join.expired') : err instanceof ApiError && err.code === 'not-found' ? t('join.invalid') : errorText(err));
      setBusy(false);
    }
  }

  const here = routePath({ name: 'join', code });

  return (
    <div className="page">
      <header className="topbar">
        <span className="brand">
          <BrandMark size={32} />
          {t('app.name')}
        </span>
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
          {preview && (
            <>
              <p className="lead">{t('join.invited', { inviter: preview.inviterName || t('review.someone'), tree: preview.treeName })}</p>
              <p className="muted">{t('join.asRole', { role: t(`role.help.${preview.role}` as MessageKey) })}</p>
              {preview.personLabel && <p className="banner">{t('join.isThisYou', { person: preview.personLabel })}</p>}
              {preview.expired ? (
                <p className="banner banner-error">{t('join.expired')}</p>
              ) : me ? (
                <button type="button" className="button" disabled={busy} onClick={() => void accept()}>
                  {busy ? t('join.accepting') : t('join.accept')}
                </button>
              ) : (
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    try {
                      sessionStorage.setItem('ft.pendingInvite', code);
                    } catch {
                      // The next parameter carries it anyway.
                    }
                    navigate(routePath({ name: 'signin', next: here }));
                  }}
                >
                  {t('join.signIn')}
                </button>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
