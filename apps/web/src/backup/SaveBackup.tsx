/**
 * "Save a backup": collects the tree and its photos into one file on this device, then hands it
 * over; or, for reading and editing in Excel, the tree as the family spreadsheet.
 */
import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { Modal } from '../ui/common';
import { errorText } from '../ui/errors';
import { backupFileName } from './format';
import type { Backup } from './makeBackup';
import type { Spreadsheet } from './makeSpreadsheet';
import { TemplateLink } from '../import/TemplateLink';

const mb = (bytes: number): string => (bytes < 10_000_000 ? Math.max(0.1, bytes / 1_000_000).toFixed(1) : (bytes / 1_000_000).toFixed(0));

type Step = { name: 'start'; problem?: string } | { name: 'working'; done: number; total: number } | { name: 'ready'; backup: Backup; url: string; fileName: string };

export function SaveBackup({ treeId, treeName, unsent }: { treeId: string; treeName: string; unsent: number }) {
  const [step, setStep] = useState<Step>({ name: 'start' });
  const stop = useRef<AbortController | null>(null);
  const url = step.name === 'ready' ? step.url : null;
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  async function make() {
    const ctl = new AbortController();
    stop.current = ctl;
    setStep({ name: 'working', done: 0, total: 0 });
    try {
      const { makeBackup } = await import('./makeBackup');
      const backup = await makeBackup(treeId, { signal: ctl.signal, onProgress: (done, total) => !ctl.signal.aborted && setStep({ name: 'working', done, total }) });
      setStep({ name: 'ready', backup, url: URL.createObjectURL(backup.file), fileName: backupFileName(treeName, new Date()) });
    } catch (err) {
      if (!ctl.signal.aborted) setStep({ name: 'start', problem: errorText(err) });
    }
  }

  if (step.name === 'working') {
    return (
      <div className="stack" aria-busy="true">
        <p className="lead" aria-live="polite">
          {step.total ? t('backup.photos', { done: step.done, total: step.total }) : t('backup.working')}
        </p>
        <progress className="copy-bar" {...(step.total ? { max: step.total, value: step.done } : {})} aria-label={t('backup.working')} />
        <p className="muted small">{t('backup.keepOpen')}</p>
      </div>
    );
  }
  if (step.name === 'ready') {
    const { backup } = step;
    return (
      <div className="stack">
        <p className="lead">{t('backup.ready', { people: backup.people, photos: backup.photos, mb: mb(backup.file.size) })}</p>
        {backup.missing > 0 && (
          <div className="banner banner-error" role="alert">
            <p>{t('backup.missing', { n: backup.missing })}</p>
            <button type="button" className="link-button" onClick={() => void make()}>
              {t('common.retry')}
            </button>
          </div>
        )}
        <a className="button" href={step.url} download={step.fileName}>
          {t('backup.save')}
        </a>
        <p className="muted small">{t('backup.private')}</p>
      </div>
    );
  }
  return (
    <div className="stack">
      {step.problem && (
        <p className="banner banner-error" role="alert">
          {step.problem}
        </p>
      )}
      {unsent > 0 && <p className="banner">{t('backup.unsent', { n: unsent })}</p>}
      <button type="button" className="button align-start" onClick={() => void make()}>
        {t('backup.make')}
      </button>
    </div>
  );
}

type SheetStep = { name: 'start'; problem?: string } | { name: 'working' } | { name: 'ready'; sheet: Spreadsheet; url: string; fileName: string };

function SaveSpreadsheet({ treeId, treeName, unsent }: { treeId: string; treeName: string; unsent: number }) {
  const [step, setStep] = useState<SheetStep>({ name: 'start' });
  const stop = useRef<AbortController | null>(null);
  const url = step.name === 'ready' ? step.url : null;
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  async function make() {
    const ctl = new AbortController();
    stop.current = ctl;
    setStep({ name: 'working' });
    try {
      const { makeSpreadsheet } = await import('./makeSpreadsheet');
      const sheet = await makeSpreadsheet(treeId, ctl.signal);
      setStep({ name: 'ready', sheet, url: URL.createObjectURL(sheet.file), fileName: backupFileName(treeName, new Date(), 'xlsx') });
    } catch (err) {
      if (!ctl.signal.aborted) setStep({ name: 'start', problem: errorText(err) });
    }
  }

  if (step.name === 'ready') {
    const { photos, other } = step.sheet.leftOut;
    return (
      <>
        <p className="lead">{t('sheet.ready', { people: step.sheet.people })}</p>
        {photos + other > 0 && <p>{t('sheet.leftOut', { photos, other })}</p>}
        <a className="button" href={step.url} download={step.fileName}>
          {t('sheet.save')}
        </a>
        <p className="muted small">{t('backup.private')}</p>
      </>
    );
  }
  return (
    <>
      {step.name === 'start' && step.problem && (
        <p className="banner banner-error" role="alert">
          {step.problem}
        </p>
      )}
      {unsent > 0 && <p className="banner">{t('backup.unsent', { n: unsent })}</p>}
      <button type="button" className="button align-start" disabled={step.name === 'working'} onClick={() => void make()}>
        {t(step.name === 'working' ? 'sheet.working' : 'sheet.make')}
      </button>
    </>
  );
}

export function BackupDialog(props: { treeId: string; treeName: string; unsent: number; onClose(): void }) {
  return (
    <Modal title={t('backup.title')} onClose={props.onClose} wide>
      <div className="stack">
        <section className="card stack" aria-labelledby="backup-all">
          <h3 id="backup-all">{t('backup.all')}</h3>
          <p>{t('backup.intro')}</p>
          <p className="muted small">{t('backup.without')}</p>
          <SaveBackup treeId={props.treeId} treeName={props.treeName} unsent={props.unsent} />
        </section>
        <section className="card stack" aria-labelledby="backup-sheet">
          <h3 id="backup-sheet">{t('sheet.title')}</h3>
          <p>{t('sheet.intro')}</p>
          <p className="muted small">{t('sheet.without')}</p>
          <SaveSpreadsheet treeId={props.treeId} treeName={props.treeName} unsent={props.unsent} />
        </section>
        <section className="card stack" aria-labelledby="backup-template">
          <h3 id="backup-template">{t('template.title')}</h3>
          <p>{t('template.other')}</p>
          <TemplateLink />
        </section>
        <p className="muted small">{t('backup.restore')}</p>
      </div>
    </Modal>
  );
}
