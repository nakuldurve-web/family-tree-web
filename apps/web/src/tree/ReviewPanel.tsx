import type { AdminMessage } from '@ft/api-contract';
import type { Id, Op, OpBody, Role, TreeState, UserId } from '@ft/core';
import type { Namer } from '../domain/culture';
import { decideClaimOp, decideSuggestionOp } from '../domain/ops';
import { canReview, isAdmin } from '../domain/roles';
import { summarizeOps } from '../domain/summary';
import type { TidyCounts, TidySection } from '../domain/tidy';
import { mailtoHref } from '../domain/profile';
import { t, type MessageKey } from '../i18n';

/** Pending suggestions and claims the viewer can act on (and their own suggestions). */
export function pendingCounts(state: TreeState, userId: UserId, role: Role | null): number {
  let n = 0;
  if (canReview(role)) n += Object.values(state.suggestions).filter((s) => s.status === 'pending').length;
  if (isAdmin(role)) n += Object.values(state.claims).filter((c) => c.status === 'pending' && c.userId !== userId).length;
  return n;
}

export function ReviewPanel({
  state,
  userId,
  role,
  namer,
  submit,
  onSelect,
  tidyCounts,
  onTidy,
  treeName,
  messages,
  onMessageDone,
}: {
  state: TreeState;
  userId: UserId;
  role: Role | null;
  namer: Namer;
  submit(body: OpBody): Op | null;
  onSelect(id: Id): void;
  /** Details left to check (null while counting); with onTidy, only for those who may tidy up. */
  tidyCounts?: TidyCounts | null;
  onTidy?(section: TidySection): void;
  treeName: string;
  /** Members' messages (empty unless the viewer is an admin). */
  messages: AdminMessage[];
  onMessageDone(id: string): void;
}) {
  const member = (u: UserId) => state.members[u]?.displayName || t('review.someone');
  const suggestions = Object.values(state.suggestions)
    .filter((s) => s.status === 'pending')
    .sort((a, b) => a.createdAt - b.createdAt);
  const reviewable = canReview(role) ? suggestions : [];
  const mine = suggestions.filter((s) => s.authorUserId === userId && !canReview(role));
  const claims = isAdmin(role) ? Object.values(state.claims).filter((c) => c.status === 'pending') : [];

  const gaps = onTidy && tidyCounts ? (Object.entries(tidyCounts) as Array<[TidySection, number]>).filter(([, n]) => n > 0) : [];
  const gapTotal = gaps.reduce((n, [, c]) => n + c, 0);

  return (
    <div className="content narrow stack">
      <h2>{t('review.title')}</h2>
      {reviewable.length === 0 && claims.length === 0 && mine.length === 0 && messages.length === 0 && <p className="muted">{t(gapTotal > 0 ? 'review.noSuggestions' : 'review.none')}</p>}

      {messages.length > 0 && (
        <section className="stack">
          <h3>{t('review.messages')}</h3>
          {messages.map((m) => {
            const mail = mailtoHref(m.fromEmail);
            const about = m.personId && state.persons[m.personId]?.deletedAt === undefined && state.persons[m.personId] ? m.personId : null;
            return (
              <div key={m.id} className="card review-card">
                <p className="muted small">
                  {m.fromName || t('review.someone')} · {new Date(m.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                </p>
                {about && (
                  <p>
                    {t('review.messageAbout')}{' '}
                    <button type="button" className="link-button person-name" onClick={() => onSelect(about)}>
                      {namer(about) || t('tree.noName')}
                    </button>
                  </p>
                )}
                <p className="message-text">{m.text}</p>
                <div className="row-end">
                  {mail && (
                    <a className="button button-secondary" href={`${mail}?subject=${encodeURIComponent(treeName)}`}>
                      {t('review.messageReply')}
                    </a>
                  )}
                  <button type="button" className="button" onClick={() => onMessageDone(m.id)}>
                    {t('review.messageDone')}
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {claims.length > 0 && (
        <section className="stack">
          <h3>{t('review.claims')}</h3>
          {claims.map((c) => (
            <div key={c.id} className="card review-card">
              <p>
                {t('review.claim', { user: member(c.userId) })}{' '}
                <button type="button" className="link-button person-name" onClick={() => onSelect(c.personId)}>
                  {namer(c.personId) || t('tree.noName')}
                </button>
              </p>
              <div className="row-end">
                <button type="button" className="button button-secondary" onClick={() => submit(decideClaimOp(c.id, 'rejected'))}>
                  {t('review.reject')}
                </button>
                <button type="button" className="button" onClick={() => submit(decideClaimOp(c.id, 'approved'))}>
                  {t('review.approve')}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {reviewable.map((s) => (
        <div key={s.id} className="card review-card">
          <p className="muted small">{t('review.suggestedBy', { name: member(s.authorUserId) })}</p>
          <ul className="summary-list">
            {summarizeOps(s.ops, state, namer).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
            {s.hiddenOps ? <li className="muted">{t('review.hiddenOps', { n: s.hiddenOps })}</li> : null}
          </ul>
          {s.comment && <p className="small">“{s.comment}”</p>}
          <div className="row-end">
            <button type="button" className="button button-secondary" onClick={() => submit(decideSuggestionOp(s.id, 'rejected'))}>
              {t('review.reject')}
            </button>
            <button type="button" className="button" onClick={() => submit(decideSuggestionOp(s.id, 'approved'))}>
              {t('review.approve')}
            </button>
          </div>
        </div>
      ))}

      {mine.length > 0 && (
        <section className="stack">
          <h3>{t('review.mine')}</h3>
          {mine.map((s) => (
            <div key={s.id} className="card review-card">
              <ul className="summary-list">
                {summarizeOps(s.ops, state, namer).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
              <div className="row-end">
                <button type="button" className="button button-secondary" onClick={() => submit({ type: 'suggestion.decide', id: s.id, status: 'withdrawn' })}>
                  {t('review.withdraw')}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {onTidy && gapTotal > 0 && (
        <section className="stack review-tidy">
          <h3>{t('review.tidy', { n: gapTotal })}</h3>
          <p className="muted small">{t('review.tidyHelp')}</p>
          <ul className="tidy-sections" aria-label={t('tidy.sections')}>
            {gaps.map(([s, n]) => (
              <li key={s}>
                <button type="button" className="tidy-section-button" onClick={() => onTidy(s)}>
                  <span className="tidy-section-text">
                    <strong>{t(`tidy.section.${s}` as MessageKey)}</strong>
                    <span className="muted small">{t(`tidy.section.${s}.short` as MessageKey)}</span>
                  </span>
                  <span className="badge tidy-count" aria-label={t('tidy.left', { n })}>
                    {n}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
