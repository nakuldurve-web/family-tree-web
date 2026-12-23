/** "Save a backup": collects the tree and its photos into one file on this device, then hands it over. */
import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { Modal } from '../ui/common';
import { errorText } from '../ui/errors';
import { backupFileName } from './format';
import type { Backup } from './makeBackup';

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

export function BackupDialog(props: { treeId: string; treeName: string; unsent: number; onClose(): void }) {
  return (
    <Modal title={t('backup.title')} onClose={props.onClose} wide>
      <div className="stack">
        <p>{t('backup.intro')}</p>
        <p className="muted small">{t('backup.without')}</p>
        <SaveBackup treeId={props.treeId} treeName={props.treeName} unsent={props.unsent} />
        <p className="muted small">{t('backup.restore')}</p>
      </div>
    </Modal>
  );
}
