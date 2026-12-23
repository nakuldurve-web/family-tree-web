/** "Leave this tree" (members) and "Delete this tree" (the owner, after typing its name). */
import { useId, useState, type FormEvent } from 'react';
import type { Role } from '@ft/core';
import { api } from '../api/client';
import { sameName } from '../domain/members';
import { t } from '../i18n';
import { Field, Modal } from '../ui/common';
import { errorText } from '../ui/errors';
import { useToast } from '../ui/toast';

export function EndTree({ treeId, treeName, role, onDone, onClose }: { treeId: string; treeName: string; role: Role; onDone(): Promise<void>; onClose(): void }) {
  const id = useId();
  const toast = useToast();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Fixed while open: a role or name that changes meanwhile must not turn one question into another.
  const [owner] = useState(role === 'owner');
  const [tree] = useState(treeName);
  const word = tree.trim() || 'DELETE';

  async function run(e: FormEvent) {
    e.preventDefault();
    if (owner && !sameName(typed, word)) return;
    setBusy(true);
    setError(null);
    try {
      await api.call(owner ? 'deleteTree' : 'leaveTree', { params: { id: treeId } });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      return;
    }
    await onDone();
    toast.show(t(owner ? 'end.deleted' : 'end.left', { tree }), { ms: 6000 });
  }

  return (
    <Modal title={t(owner ? 'end.deleteTitle' : 'end.leaveTitle', { tree })} onClose={() => !busy && onClose()}>
      <form className="stack" onSubmit={run}>
        <p>{t(owner ? 'end.deleteHelp' : 'end.leaveHelp')}</p>
        {!owner && role === 'admin' && <p className="muted">{t('end.leaveAdmin')}</p>}
        {owner && (
          <>
            <p className="muted">{t('end.deleteInstead')}</p>
            <div>
              <a className="button button-secondary" href={`/trees/${encodeURIComponent(treeId)}/export?format=json`} download>
                {t('end.download')}
              </a>
              <p className="muted small">{t('end.downloadHelp')}</p>
            </div>
            <Field label={t('end.type', { word })} htmlFor={`${id}-word`}>
              <input id={`${id}-word`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCorrect="off" spellCheck={false} />
            </Field>
          </>
        )}
        {error && (
          <p className="banner banner-error" role="alert">
            {error}
          </p>
        )}
        <div className="row-end">
          <button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="button button-danger" disabled={busy || (owner && !sameName(typed, word))}>
            {t(busy ? (owner ? 'end.deleting' : 'end.leaving') : owner ? 'end.deleteConfirm' : 'end.leave')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
