/**
 * "What do I call them?" in the person panel: the word for the viewer's relationship to this
 * person, how it comes about, the language, and "Correct this word" (for the whole tree or
 * only for oneself; domain/terms.ts). A correction holds for everyone related the same way.
 */
import { useId, useRef, useState, type FormEvent } from 'react';
import type { Op, OpBody, Role, TreeState, UserId } from '@ft/core';
import type { KinshipResult } from '@ft/kinship';
import { VARIANTS, variantLabel } from '../domain/culture';
import { canEditOthers, canPropose } from '../domain/roles';
import { languageTag, MAX_TERM, resetTermOp, saveTermOp, suggestedTerm, termTarget, type TermScope } from '../domain/terms';
import { t } from '../i18n';
import { Field } from '../ui/common';
import { useToast } from '../ui/toast';

interface Props {
  state: TreeState;
  userId: UserId;
  role: Role | null;
  /** Null when there is no known relationship; undefined when the viewer has no place in the tree yet. */
  term: KinshipResult | null | undefined;
  variant: string;
  onVariant(v: string): void;
  submit(body: OpBody): Op | null;
  undo(opId: string): Op | null;
}

export function KinTerm({ state, userId, role, term, variant, onVariant, submit, undo }: Props) {
  const id = useId();
  const toast = useToast();
  const box = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState(false);
  const suggested = term ? suggestedTerm(term, variant) : '';
  const corrected = term?.source === 'override-user' || term?.source === 'override-family';
  // A viewer cannot take back the family's word, only use their own instead.
  const canReset = term?.source === 'override-user' || (term?.source === 'override-family' && canPropose(role));

  function send(body: OpBody | null, done: string) {
    if (body) {
      const op = submit(body);
      if (!op) return;
      toast.show(done, { action: { label: t('common.undo'), run: () => undo(op.opId) && toast.show(t('tree.undone')) } });
    }
    setEditing(false);
    // The form was taller than the word: bring the word back into view.
    requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'nearest' }));
  }

  return (
    <section ref={box} className="kin-box" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>{t('person.callThem')}</h3>
      {term === undefined ? (
        <p className="muted small">{t('person.noViewer')}</p>
      ) : term ? (
        <>
          <p className="kin-term" lang={languageTag(variant)}>
            {term.label}
          </p>
          {term.description && term.description !== term.label && (
            <p className="muted small" lang={languageTag(variant)}>
              {term.description}
            </p>
          )}
          {corrected && (
            <p className="muted small">
              {t(term.source === 'override-user' ? 'term.yours' : 'term.familys')}
              {/* Without a word of its own the app only had the description, which is shown above. */}
              {suggested !== term.description && ` ${t('term.suggested', { term: suggested })}`}
            </p>
          )}
          {editing ? (
            <TermForm
              key={variant}
              term={term}
              variant={variant}
              role={role}
              onCancel={() => setEditing(false)}
              onSave={(word, scope) =>
                send(
                  saveTermOp({ state, userId, now: Date.now() }, role, term, variant, scope, word),
                  scope === 'family' && !canEditOthers(role) ? t('term.sent') : t('term.saved'),
                )
              }
            />
          ) : (
            <p className="kin-actions">
              <button type="button" className="link-button" onClick={() => setEditing(true)}>
                {t(term.term ? 'term.correct' : 'term.add')}
              </button>
              {canReset && (
                <button type="button" className="link-button" onClick={() => send(resetTermOp(state, userId, term, variant), t('term.wasReset'))}>
                  {t('term.reset')}
                </button>
              )}
            </p>
          )}
        </>
      ) : (
        <p className="muted small">—</p>
      )}
      <div className="kin-variant">
        <label htmlFor={`${id}-v`} className="small">
          {t('person.callIn')}
        </label>
        <select id={`${id}-v`} value={variant} onChange={(e) => onVariant(e.target.value)}>
          {VARIANTS.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

function TermForm({ term, variant, role, onSave, onCancel }: { term: KinshipResult; variant: string; role: Role | null; onSave(word: string, scope: TermScope): void; onCancel(): void }) {
  const id = useId();
  const mayShare = canPropose(role);
  const [word, setWord] = useState(term.term ?? '');
  const [scope, setScope] = useState<TermScope>(mayShare && term.source !== 'override-user' ? 'family' : 'me');
  const who = term.path ? termTarget(term.path, variant).description : '';

  function save(e: FormEvent) {
    e.preventDefault();
    if (word.trim() !== '') onSave(word, scope);
  }

  return (
    <form className="kin-form" onSubmit={save}>
      <Field label={t('term.word', { language: variantLabel(variant) })} htmlFor={`${id}-w`}>
        <input id={`${id}-w`} lang={languageTag(variant)} value={word} maxLength={MAX_TERM} onChange={(e) => setWord(e.target.value)} autoComplete="off" autoFocus required />
      </Field>
      <p className="muted small">
        {t('term.appliesTo')} <span lang={languageTag(variant)}>{who}</span>
      </p>
      {mayShare && (
        <fieldset className="fieldset">
          <legend>{t('term.who')}</legend>
          {(['family', 'me'] as const).map((s) => (
            <label key={s} className="check">
              <input type="radio" name={`${id}-s`} checked={scope === s} onChange={() => setScope(s)} />
              {t(s === 'family' ? 'term.who.family' : 'term.who.me')}
            </label>
          ))}
        </fieldset>
      )}
      <div className="kin-form-actions">
        <button type="submit" className="button" disabled={word.trim() === ''}>
          {t('common.save')}
        </button>
        <button type="button" className="button button-secondary" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
