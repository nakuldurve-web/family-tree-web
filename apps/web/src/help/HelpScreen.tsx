import { useEffect } from 'react';
import { localeData, t, useLocale } from '../i18n';
import type { Me } from '../session';
import { AccountMenu } from '../ui/AccountMenu';
import { LanguageButton } from '../ui/LanguageButton';
import { BrandMark } from '../ui/Brand';
import { Link } from '../ui/common';
import { Icon } from '../ui/Icon';
import { TemplateLink } from '../import/TemplateLink';
import { FAQ, type Faq } from './faq';

/** Help & FAQ (/help, /help#question). Open to everyone: invitees read it before signing in. */
export function HelpScreen({ me }: { me: Me | null }) {
  const locale = useLocale();
  const faq = localeData()?.faq ?? FAQ;
  // The app is drawn after the page loads, so the browser has not found the #question yet.
  useEffect(() => {
    document.title = `${t('help.title')} · ${t('app.name')}`;
    const open = () => {
      const el = document.getElementById(location.hash.slice(1));
      if (el instanceof HTMLDetailsElement) el.open = true;
      el?.scrollIntoView();
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [locale]);

  return (
    <div className="page">
      <header className="topbar">
        {/* Back to where the reader was: an invitation, the tree, or (opened in a new tab) home. */}
        <button type="button" className="icon-button back" aria-label={t('common.back')} onClick={() => (history.length > 1 ? history.back() : location.assign('/'))}>
          <Icon name="back" />
        </button>
        <span className="brand">
          <BrandMark size={32} />
          {t('app.name')}
        </span>
        <LanguageButton />
        {me && <AccountMenu me={me} />}
      </header>
      <main className="content narrow help">
        <h1>{t('help.title')}</h1>
        <p className="lead">{t('help.intro')}</p>
        <nav aria-label={t('help.topics')} className="row-wrap">
          {faq.map((s) => (
            <a
              key={s.id}
              className="chip"
              href={`#${s.id}`}
              onClick={(e) => {
                // Without a history entry, so that Back leaves the help page.
                e.preventDefault();
                history.replaceState(null, '', `#${s.id}`);
                document.getElementById(s.id)?.scrollIntoView();
              }}
            >
              {s.title}
            </a>
          ))}
        </nav>
        {faq.map((s) => (
          <section key={s.id} aria-labelledby={s.id}>
            <h2 id={s.id}>{s.title}</h2>
            {s.items.map((f) => (
              <Answer key={f.id} f={f} />
            ))}
          </section>
        ))}
        <p>
          <Link to="/" className="button">
            {t(me ? 'notFound.home' : 'signin.title')}
          </Link>
        </p>
      </main>
    </div>
  );
}

function Answer({ f }: { f: Faq }) {
  return (
    <details id={f.id} className="faq">
      <summary>
        <span>{f.q}</span>
        <Icon name="chevron" />
      </summary>
      <div className="faq-body">
        {f.a?.map((p) => <p key={p}>{p}</p>)}
        {f.steps && (
          <ol>
            {f.steps.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ol>
        )}
        {f.notes?.map((p) => <p key={p}>{p}</p>)}
        {f.template && <TemplateLink />}
      </div>
    </details>
  );
}
