import { useEffect, useId, useState, type FormEvent } from 'react';
import type { GoogleSignInError } from '@ft/api-contract';
import { api } from '../api/client';
import { VARIANTS, variantLabel } from '../domain/culture';
import { t, type MessageKey } from '../i18n';
import { navigate } from '../router';
import { useSession, type Me } from '../session';
import { AccountMenu } from '../ui/AccountMenu';
import { LanguageButton } from '../ui/LanguageButton';
import { BrandMark, WelcomeArt } from '../ui/Brand';
import { Field, Link } from '../ui/common';
import { Icon } from '../ui/Icon';
import { errorText } from '../ui/errors';

export function HomeScreen({ me, signinError, usedInvite }: { me: Me; signinError?: GoogleSignInError | 'unknown'; usedInvite?: boolean }) {
  const { refresh } = useSession();
  const [name, setName] = useState('');
  const [variant, setVariant] = useState('india/mr');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(me.trees.length === 0);
  const id = useId();

  // An invitation opened before signing in (if the sign-in lost its way back): resume it.
  useEffect(() => {
    let code: string | null = null;
    try {
      code = sessionStorage.getItem('ft.pendingInvite');
    } catch {
      code = null;
    }
    if (code) navigate(`/join/${encodeURIComponent(code)}`, { replace: true });
  }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (name.trim() === '') return;
    setBusy(true);
    setError(null);
    try {
      const { treeId } = await api.call('createTree', { body: { name: name.trim(), packs: ['india'], defaultVariant: variant } });
      void refresh();
      navigate(`/t/${encodeURIComponent(treeId)}`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <header className="topbar">
        <span className="brand">
          <BrandMark size={32} />
          {t('app.name')}
        </span>
        <LanguageButton />
        <AccountMenu me={me} />
      </header>
      <main className="content narrow home">
        {signinError && <p className="banner banner-error">{t(`signin.error.${signinError}` as MessageKey)}</p>}
        {usedInvite && <p className="banner">{t('join.used.home')}</p>}
        <div className="hero">
          <WelcomeArt />
          <div>
            <h1>{t('home.title')}</h1>
            {me.trees.length === 0 && <p className="muted">{t('home.empty')}</p>}
          </div>
        </div>
        <ul className="tree-list">
          {me.trees.map((tr) => (
            <li key={tr.id}>
              <Link to={`/t/${encodeURIComponent(tr.id)}`} className="tree-card">
                <span className="tree-card-icon" aria-hidden="true">
                  <Icon name="tree" />
                </span>
                <span className="tree-card-text">
                  <span className="tree-card-name">{tr.name}</span>
                  <span className="muted small">
                    {t(`role.${tr.role}` as MessageKey)}
                    {tr.memberCount !== undefined && ` · ${tr.memberCount === 1 ? t('home.oneMember') : t('home.members', { n: tr.memberCount })}`}
                  </span>
                </span>
                <Icon name="chevron" />
              </Link>
            </li>
          ))}
        </ul>
        {!showCreate ? (
          <button type="button" className="fab" onClick={() => setShowCreate(true)}>
            <Icon name="add" />
            {t('home.create')}
          </button>
        ) : (
          <form className="card stack" onSubmit={create}>
            <h2>{t('home.create')}</h2>
            <Field label={t('home.treeName')} htmlFor={`${id}-name`} error={error}>
              <input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('home.treeNamePlaceholder')} maxLength={200} required />
            </Field>
            <Field label={t('home.language')} help={t('home.languageHelp')} htmlFor={`${id}-variant`}>
              <select id={`${id}-variant`} value={variant} onChange={(e) => setVariant(e.target.value)}>
                {VARIANTS.map((v) => (
                  <option key={v.id} value={v.id}>
                    {variantLabel(v.id)}
                  </option>
                ))}
              </select>
            </Field>
            <button type="submit" className="button" disabled={busy || name.trim() === ''}>
              {busy ? t('home.creating') : t('home.create')}
            </button>
          </form>
        )}
        <p>
          <Link to="/help">{t('help.title')}</Link>
        </p>
      </main>
    </div>
  );
}
