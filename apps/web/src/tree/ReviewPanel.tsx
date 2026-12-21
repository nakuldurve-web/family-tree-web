import type { Id, Op, OpBody, Role, TreeState, UserId } from '@ft/core';
import type { Namer } from '../domain/culture';
import { decideClaimOp, decideSuggestionOp } from '../domain/ops';
import { canReview, isAdmin } from '../domain/roles';
import { summarizeOps } from '../domain/summary';
import { t } from '../i18n';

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
}: {
  state: TreeState;
  userId: UserId;
  role: Role | null;
  namer: Namer;
  submit(body: OpBody): Op | null;
  onSelect(id: Id): void;
}) {
  const member = (u: UserId) => state.members[u]?.displayName || t('review.someone');
  const suggestions = Object.values(state.suggestions)
    .filter((s) => s.status === 'pending')
    .sort((a, b) => a.createdAt - b.createdAt);
  const reviewable = canReview(role) ? suggestions : [];
  const mine = suggestions.filter((s) => s.authorUserId === userId && !canReview(role));
  const claims = isAdmin(role) ? Object.values(state.claims).filter((c) => c.status === 'pending') : [];

  return (
    <div className="content narrow stack">
      <h2>{t('review.title')}</h2>
      {reviewable.length === 0 && claims.length === 0 && mine.length === 0 && <p className="muted">{t('review.none')}</p>}

      {claims.length > 0 && (
        <section className="stack">
          <h3>{t('review.claims')}</h3>
          {claims.map((c) => (
            <div key={c.id} className="card review-card">
              <p>
                {t('review.claim', { user: member(c.userId) })}{' '}
                <button type="button" className="link-button" onClick={() => onSelect(c.personId)}>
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
    </div>
  );
}
