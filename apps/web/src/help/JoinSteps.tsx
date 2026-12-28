import { t } from '../i18n';
import { Link } from '../ui/common';

/** For invitees, beside the sign-in button: what happens after "Continue with Google". */
export function JoinSteps() {
  return (
    <section className="join-steps" aria-labelledby="join-steps-title">
      <h2 id="join-steps-title">{t('join.next')}</h2>
      <ol>
        <li>{t('join.next.google')}</li>
        <li>{t('join.next.choose')}</li>
        <li>{t('join.next.back')}</li>
      </ol>
      <p className="muted small">
        {t('join.next.safe')} <Link to="/help#joining">{t('join.next.help')}</Link>
      </p>
      <div className="join-no-google">
        <h3>{t('join.noGoogle')}</h3>
        <p>{t('join.noGoogle.how')}</p>
        <p className="muted small">
          <Link to="/help#no-google">{t('join.noGoogle.more')}</Link>
        </p>
      </div>
    </section>
  );
}
