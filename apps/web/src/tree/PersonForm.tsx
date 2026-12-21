import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { LivingStatus, Sex } from '@ft/core';
import type { PersonInput } from '../domain/ops';
import { isoInputOf, parseIsoInput, type DateInput } from '../domain/dates';
import { t, type MessageKey } from '../i18n';
import { Field } from '../ui/common';

const SEXES: Sex[] = ['female', 'male', 'other', 'unknown'];
const LIVING: LivingStatus[] = ['living', 'deceased', 'unknown'];

export const emptyPerson = (sex: Sex = 'unknown', living: LivingStatus = 'living'): PersonInput => ({
  given: '',
  surname: '',
  otherGiven: '',
  otherSurname: '',
  sex,
  living,
  birth: {},
  death: {},
});

/** Year in range, or a message. */
function yearProblem(d: DateInput | undefined): string | null {
  if (!d || d.year === undefined) return null;
  return Number.isInteger(d.year) && d.year >= 1 && d.year <= 2200 ? null : t('form.badYear');
}

export function PersonForm({
  initial,
  extras,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
  lockSex,
}: {
  initial: PersonInput;
  extras?: ReactNode;
  submitLabel?: string;
  busy?: boolean;
  onSubmit(input: PersonInput): void;
  onCancel(): void;
  lockSex?: boolean;
}) {
  const [v, setV] = useState<PersonInput>(initial);
  const [showOther, setShowOther] = useState(!!(initial.otherGiven || initial.otherSurname));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const id = useId();
  const set = <K extends keyof PersonInput>(k: K, val: PersonInput[K]) => setV((x) => ({ ...x, [k]: val }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (v.given.trim() === '') errs.given = t('form.givenRequired');
    const b = yearProblem(v.birth);
    if (b) errs.birth = b;
    const d = v.living === 'deceased' ? yearProblem(v.death) : null;
    if (d) errs.death = d;
    setErrors(errs);
    if (Object.keys(errs).length) return;
    onSubmit(v);
  }

  return (
    <form className="stack person-form" onSubmit={submit} noValidate>
      <div className="grid-2">
        <Field label={t('form.given')} htmlFor={`${id}-given`} error={errors.given ?? null}>
          <input id={`${id}-given`} value={v.given} onChange={(e) => set('given', e.target.value)} autoComplete="off" autoCapitalize="words" maxLength={200} required autoFocus />
        </Field>
        <Field label={t('form.surname')} htmlFor={`${id}-surname`}>
          <input id={`${id}-surname`} value={v.surname} onChange={(e) => set('surname', e.target.value)} autoComplete="off" autoCapitalize="words" maxLength={200} />
        </Field>
      </div>
      {!showOther ? (
        <button type="button" className="link-button align-start" onClick={() => setShowOther(true)}>
          + {t('form.other')}
        </button>
      ) : (
        <fieldset className="fieldset">
          <legend>{t('form.other')}</legend>
          <p className="help">{t('form.otherHelp')}</p>
          <div className="grid-2">
            <Field label={t('form.otherGiven')} htmlFor={`${id}-og`}>
              <input id={`${id}-og`} value={v.otherGiven ?? ''} onChange={(e) => set('otherGiven', e.target.value)} autoComplete="off" lang="hi" maxLength={200} />
            </Field>
            <Field label={t('form.otherSurname')} htmlFor={`${id}-os`}>
              <input id={`${id}-os`} value={v.otherSurname ?? ''} onChange={(e) => set('otherSurname', e.target.value)} autoComplete="off" lang="hi" maxLength={200} />
            </Field>
          </div>
        </fieldset>
      )}
      {!lockSex && (
        <fieldset className="fieldset">
          <legend>{t('form.sex')}</legend>
          <div className="segmented" role="radiogroup">
            {SEXES.map((s) => (
              <label key={s} className={v.sex === s ? 'seg seg-on' : 'seg'}>
                <input type="radio" name={`${id}-sex`} value={s} checked={v.sex === s} onChange={() => set('sex', s)} />
                {t(`form.sex.${s}` as MessageKey)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <Field label={t('form.living')} htmlFor={`${id}-living`}>
        <select id={`${id}-living`} value={v.living} onChange={(e) => set('living', e.target.value as LivingStatus)}>
          {LIVING.map((l) => (
            <option key={l} value={l}>
              {t(`form.living.${l}` as MessageKey)}
            </option>
          ))}
        </select>
      </Field>
      <DateField label={t('form.birth')} value={v.birth ?? {}} onChange={(d) => set('birth', d)} error={errors.birth ?? null} />
      {v.living === 'deceased' && <DateField label={t('form.death')} value={v.death ?? {}} onChange={(d) => set('death', d)} error={errors.death ?? null} />}
      {extras}
      <div className="row-end">
        <button type="button" className="button button-secondary" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="button" disabled={busy}>
          {busy ? t('common.saving') : (submitLabel ?? t('common.save'))}
        </button>
      </div>
    </form>
  );
}

/** A year, or (switch) an exact date, plus "approximate". */
export function DateField({ label, value, onChange, error }: { label: string; value: DateInput; onChange(d: DateInput): void; error: string | null }) {
  const id = useId();
  const [exact, setExact] = useState(value.day !== undefined);
  return (
    <fieldset className="fieldset">
      <legend>{label}</legend>
      <div className="date-row">
        {exact ? (
          <Field label={t('form.date')} htmlFor={`${id}-date`} error={error}>
            <input
              id={`${id}-date`}
              type="date"
              value={isoInputOf(value)}
              max="2200-12-31"
              onChange={(e) => onChange({ ...parseIsoInput(e.target.value), ...(value.about ? { about: true } : {}) })}
            />
          </Field>
        ) : (
          <Field label={t('form.year')} htmlFor={`${id}-year`} error={error}>
            <input
              id={`${id}-year`}
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={4}
              value={value.year ?? ''}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '').slice(0, 4);
                onChange(digits ? { year: Number(digits), ...(value.about ? { about: true } : {}) } : {});
              }}
            />
          </Field>
        )}
      </div>
      <div className="checks">
        <label className="check">
          <input
            type="checkbox"
            checked={exact}
            onChange={(e) => {
              setExact(e.target.checked);
              if (!e.target.checked && value.year !== undefined) onChange({ year: value.year, ...(value.about ? { about: true } : {}) });
            }}
          />
          {t('form.exactDate')}
        </label>
        <label className="check">
          <input type="checkbox" checked={!!value.about} onChange={(e) => onChange({ ...value, about: e.target.checked || undefined })} />
          {t('form.about')}
        </label>
      </div>
    </fieldset>
  );
}
