/**
 * "Import a family file": the owner of a new, empty tree picks a file, sees what
 * it holds, confirms, and the records are loaded in one step (POST
 * /trees/:id/import). The file is converted on this device by a lazily loaded
 * chunk (./parse); only the records are sent. Warnings may name people: they
 * are shown to the user and never logged.
 */
import { useId, useRef, useState } from 'react';
import { MAX_IMPORT_BODY_BYTES, type ApiIssue, type ImportTreeCounts } from '@ft/api-contract';
import { ApiError, api } from '../api/client';
import { t, type MessageKey } from '../i18n';
import { Modal } from '../ui/common';
import { errorText } from '../ui/errors';
import type { ExternalPhoto } from '@ft/import-export/portable';
import type { TermOverride } from '@ft/core';
import type { BackupPhoto } from '../backup/format';
import { TemplateLink } from './TemplateLink';
import { ImportProblem, type ParsedImport } from './types';

export const IMPORT_ACCEPT = '.zip,.xlsx,.ged,.gedcom,.json';

type Problem = { message: string; issues?: string[] };
type Step =
  | { name: 'choose'; problem?: Problem }
  | { name: 'reading'; fileName: string }
  | { name: 'preview'; parsed: ParsedImport; problem?: Problem }
  | { name: 'sending'; parsed: ParsedImport }
  | { name: 'done'; people: number; photos: ExternalPhoto[]; backup: BackupPhoto[] };

const mb = (bytes: number): string => (bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0);

/** What to tell the user about a file that cannot be imported. */
export function problemOf(err: unknown): Problem {
  if (err instanceof ImportProblem) {
    switch (err.code) {
      case 'sheet':
        return { message: t('import.error.sheet'), issues: err.issues };
      case 'unreadable':
        return { message: t('import.error.unreadable', { message: err.message }), ...(err.issues.length ? { issues: err.issues } : {}) };
      case 'too-large':
        return { message: t('import.error.too-large', { mb: mb(Number.parseInt(err.message, 10) || 0), limit: mb(MAX_IMPORT_BODY_BYTES) }) };
      default:
        return { message: t(`import.error.${err.code}` as MessageKey) };
    }
  }
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'conflict':
        return { message: t('import.error.conflict') };
      case 'forbidden':
        return { message: t('import.error.forbidden') };
      case 'payload-too-large':
        return { message: t('import.error.too-large', { mb: '?', limit: mb(MAX_IMPORT_BODY_BYTES) }) };
      case 'validation-failed':
        return { message: t('import.error.invalid'), issues: (err.issues ?? []).map((i: ApiIssue) => i.message) };
      default:
        return { message: errorText(err) };
    }
  }
  return { message: t('import.error.unreadable', { message: err instanceof Error ? err.message : String(err) }) };
}

const COUNT_KEYS: Array<[keyof ImportTreeCounts, MessageKey]> = [
  ['persons', 'import.count.persons'],
  ['unions', 'import.count.unions'],
  ['parentLinks', 'import.count.parentLinks'],
  ['events', 'import.count.events'],
  ['places', 'import.count.places'],
  ['notes', 'import.count.notes'],
];

export interface ImportDialogProps {
  treeId: string;
  treeName: string;
  ownerId: string;
  onClose(): void;
  /** After a successful import: 'people' to find oneself in the list, 'tree' to see the tree. */
  onFinished(view: 'people' | 'tree'): void;
  /** After a successful import whose file links photos on the old site: copy them now. */
  onCopyPhotos?(photos: ExternalPhoto[]): void;
  /** After importing a backup with photos: add them now. */
  onAddPhotos?(photos: BackupPhoto[]): void;
  /** The family's words of an imported backup, for the tree. */
  onTerms?(terms: TermOverride[]): void;
  /** After a successful import: fill in what the file could not say ("Tidy up"). */
  onTidy?(): void;
}

export function ImportDialog({ treeId, treeName, ownerId, onClose, onFinished, onCopyPhotos, onAddPhotos, onTerms, onTidy }: ImportDialogProps) {
  const [step, setStep] = useState<Step>({ name: 'choose' });
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  async function choose(file: File | undefined) {
    if (!file) return;
    setStep({ name: 'reading', fileName: file.name });
    try {
      const { parseImportFile } = await import('./parse');
      const parsed = await parseImportFile({ name: file.name, data: file }, { owner: ownerId, now: Date.now(), treeName });
      setStep({ name: 'preview', parsed });
    } catch (err) {
      setStep({ name: 'choose', problem: problemOf(err) });
    } finally {
      if (input.current) input.current.value = '';
    }
  }

  async function send(parsed: ParsedImport) {
    setStep({ name: 'sending', parsed });
    try {
      const res = await api.call('importTree', { params: { id: treeId }, body: { source: parsed.source, records: parsed.records } });
      if (parsed.terms.length > 0) onTerms?.(parsed.terms);
      setStep({ name: 'done', people: res.counts.persons, photos: parsed.photos, backup: parsed.backup });
    } catch (err) {
      setStep({ name: 'preview', parsed, problem: problemOf(err) });
    }
  }

  const busy = step.name === 'reading' || step.name === 'sending';
  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Modal title={step.name === 'done' ? t('import.done.title') : t('import.title')} onClose={close} wide>
      {step.name === 'choose' && (
        <div className="stack import-choose">
          {step.problem && <ProblemBanner problem={step.problem} />}
          <p>{t('import.intro', { tree: treeName })}</p>
          <ul className="summary-list">
            <li>{t('import.kind.sheet')}</li>
            <li>{t('import.kind.json')}</li>
            <li>{t('import.kind.legacy')}</li>
            <li>{t('import.kind.gedcom')}</li>
          </ul>
          <section className="card stack" aria-label={t('template.title')}>
            <p>{t('template.help')}</p>
            <TemplateLink />
          </section>
          <p className="muted small">{t('import.privacy')}</p>
          <label htmlFor={`${id}-file`} className="button">
            {t('import.choose')}
          </label>
          <input
            ref={input}
            id={`${id}-file`}
            className="offscreen"
            type="file"
            accept={IMPORT_ACCEPT}
            aria-label={t('import.file')}
            onChange={(e) => void choose(e.target.files?.[0])}
          />
        </div>
      )}

      {step.name === 'reading' && (
        <p className="center-page" aria-busy="true">
          {t('import.reading', { file: step.fileName })}
        </p>
      )}

      {(step.name === 'preview' || step.name === 'sending') && (
        <Preview
          parsed={step.parsed}
          treeName={treeName}
          sending={step.name === 'sending'}
          problem={step.name === 'preview' ? step.problem : undefined}
          onConfirm={() => void send(step.parsed)}
          onBack={() => setStep({ name: 'choose' })}
        />
      )}

      {step.name === 'done' && (
        <div className="stack import-done">
          <p className="lead">{t('import.done.count', { n: step.people })}</p>
          <p>{t('import.done.body')}</p>
          {onAddPhotos && step.backup.length > 0 && (
            <div className="card stack copy-offer">
              <p>{t('copy.backupOffer', { n: step.backup.length })}</p>
              <button type="button" className="button" onClick={() => onAddPhotos(step.backup)}>
                {t('copy.backupStart', { n: step.backup.length })}
              </button>
            </div>
          )}
          {onCopyPhotos && step.photos.length > 0 && (
            <div className="card stack copy-offer">
              <p>{t('copy.offerHelp', { n: step.photos.length })}</p>
              <button type="button" className="button" onClick={() => onCopyPhotos(step.photos)}>
                {t('copy.offer', { n: step.photos.length })}
              </button>
            </div>
          )}
          {onTidy && (
            <div className="card stack tidy-offer">
              <p>{t('tidy.offer')}</p>
              <button type="button" className="button button-secondary" onClick={onTidy}>
                {t('tidy.offerButton')}
              </button>
            </div>
          )}
          <button type="button" className="button" onClick={() => onFinished('people')}>
            {t('import.done.findMe')}
          </button>
          <button type="button" className="button button-secondary" onClick={() => onFinished('tree')}>
            {t('import.done.show')}
          </button>
        </div>
      )}
    </Modal>
  );
}

function ProblemBanner({ problem }: { problem: Problem }) {
  return (
    <div className="banner banner-error" role="alert">
      <p>{problem.message}</p>
      {problem.issues && problem.issues.length > 0 && (
        <ul className="import-issues">
          {problem.issues.slice(0, 20).map((m, i) => (
            <li key={i}>{m}</li>
          ))}
          {problem.issues.length > 20 && <li>{t('import.moreWarnings', { n: problem.issues.length - 20 })}</li>}
        </ul>
      )}
    </div>
  );
}

function Preview(props: { parsed: ParsedImport; treeName: string; sending: boolean; problem: Problem | undefined; onConfirm(): void; onBack(): void }) {
  const { parsed, sending } = props;
  const facts: string[] = [];
  if (parsed.backup.length > 0) facts.push(t('import.backupPhotos', { n: parsed.backup.length }));
  if (parsed.skipped.media > 0) facts.push(t(parsed.source === 'ft-json' ? 'import.skipped.mediaBackup' : 'import.skipped.media', { n: parsed.skipped.media }));
  if (parsed.skipped.deleted > 0) facts.push(t('import.skipped.deleted', { n: parsed.skipped.deleted }));
  if (parsed.skipped.termOverrides > 0) facts.push(t('import.skipped.terms', { n: parsed.skipped.termOverrides }));
  if (parsed.report.merged > 0) facts.push(t('import.report.merged', { n: parsed.report.merged }));
  if (parsed.report.sexGuessed > 0) facts.push(t('import.report.sexGuessed', { n: parsed.report.sexGuessed }));
  if (parsed.report.sexUnknown > 0) facts.push(t('import.report.sexUnknown', { n: parsed.report.sexUnknown }));
  return (
    <div className="stack import-preview">
      <p className="muted">
        {t('import.preview.from', { file: parsed.fileName, kind: t(`import.source.${parsed.source}` as MessageKey) })}
      </p>
      <ul className="import-counts" aria-label={t('import.preview.counts')}>
        {COUNT_KEYS.map(([k, key]) => (
          <li key={k} data-kind={k}>
            <strong>{parsed.counts[k]}</strong> {t(key)}
          </li>
        ))}
      </ul>
      {facts.length > 0 && (
        <ul className="summary-list">
          {facts.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      {parsed.warnings.length > 0 && (
        <details className="import-warnings" open={parsed.warnings.length <= 5}>
          <summary>{t('import.warnings', { n: parsed.warnings.length })}</summary>
          <ul>
            {parsed.warnings.slice(0, 500).map((w, i) => (
              <li key={i}>{w}</li>
            ))}
            {parsed.warnings.length > 500 && <li>{t('import.moreWarnings', { n: parsed.warnings.length - 500 })}</li>}
          </ul>
        </details>
      )}
      <p className="muted small">{t('import.keepsName', { tree: props.treeName })}</p>
      {props.problem && <ProblemBanner problem={props.problem} />}
      <button type="button" className="button" disabled={sending} onClick={props.onConfirm}>
        {sending ? t('import.importing') : t('import.confirm', { n: parsed.counts.persons })}
      </button>
      <button type="button" className="button button-secondary" disabled={sending} onClick={props.onBack}>
        {t('import.back')}
      </button>
    </div>
  );
}
