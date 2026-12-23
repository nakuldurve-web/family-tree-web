import { useId, useState, type FormEvent } from 'react';
import { MAX_ADMIN_MESSAGE } from '@ft/api-contract';
import type { Id, TreeState } from '@ft/core';
import { api } from '../api/client';
import type { Namer } from '../domain/culture';
import { isAdmin } from '../domain/roles';
import { t } from '../i18n';
import { routePath } from '../router';
import type { Me } from '../session';
import { Field, Modal } from '../ui/common';
import { errorText } from '../ui/errors';
import { useToast } from '../ui/toast';
import { whatsappLink } from './InvitePanel';

/** "Message the admin": who the admins are, and a message they read under Review. */
export function AskAdmin({ me, treeId, treeName, state, personId, namer, onClose }: { me: Me; treeId: string; treeName: string; state: TreeState; personId?: Id; namer: Namer; onClose(): void }) {
  const id = useId();
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const admins = Object.values(state.members)
    .filter((m) => m.removedAt === undefined && isAdmin(m.role))
    .map((m) => m.displayName || t('review.someone'))
    .sort((a, b) => a.localeCompare(b));
  const about = personId ? namer(personId) || t('tree.noName') : null;

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.call('sendAdminMessage', { params: { id: treeId }, body: { text, ...(personId ? { personId } : {}) } });
      toast.show(t('ask.sent'));
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const link = `${location.origin}${routePath({ name: 'tree', treeId, ...(personId ? { personId } : {}) })}`;
  const whatsapp = [t('ask.whatsappText', { tree: treeName }), about, text.trim(), link].filter(Boolean).join('\n');

  return (
    <Modal title={t('ask.title')} onClose={onClose}>
      <form className="stack" onSubmit={send}>
        <p>{t(admins.length === 1 ? 'ask.admin' : 'ask.admins', { names: admins.join(', ') })}</p>
        {about && <p className="banner">{t('ask.about', { name: about })}</p>}
        <Field label={t('ask.message')} help={t('ask.seen', { email: me.user.email })} error={error} htmlFor={`${id}-text`}>
          <textarea id={`${id}-text`} rows={4} maxLength={MAX_ADMIN_MESSAGE} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('ask.placeholder')} required />
        </Field>
        <div className="row-wrap">
          <button type="submit" className="button" disabled={busy || text.trim() === ''}>
            {busy ? t('ask.sending') : t('ask.send')}
          </button>
          <a className="button button-secondary" href={whatsappLink(whatsapp)} target="_blank" rel="noopener noreferrer">
            {t('ask.whatsapp')}
          </a>
        </div>
      </form>
    </Modal>
  );
}
