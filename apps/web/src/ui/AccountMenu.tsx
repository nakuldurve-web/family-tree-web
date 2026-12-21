import { useId, useState } from 'react';
import { ProfileNameSchema } from '@ft/api-contract';
import { api } from '../api/client';
import { t } from '../i18n';
import { navigate } from '../router';
import { useSession, type Me } from '../session';
import { Field, Modal } from './common';
import { errorText } from './errors';
import { useToast } from './toast';

export function AccountMenu({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  const initial = (me.user.displayName.trim()[0] ?? '?').toUpperCase();
  return (
    <>
      <button type="button" className="avatar-button" aria-label={t('account.menu')} onClick={() => setOpen(true)}>
        {initial}
      </button>
      {open && <AccountDialog me={me} onClose={() => setOpen(false)} />}
    </>
  );
}

function AccountDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const { refresh, signOut } = useSession();
  const toast = useToast();
  const [name, setName] = useState(me.user.displayName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    const parsed = ProfileNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? t('common.error'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.call('updateMe', { body: { displayName: parsed.data } });
      await refresh();
      toast.show(t('account.nameSaved'));
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function out(everywhere: boolean) {
    setBusy(true);
    await signOut(everywhere);
    onClose();
    navigate('/signin', { replace: true });
  }

  return (
    <Modal title={me.user.displayName} onClose={onClose}>
      <p className="muted">{t('account.signedInAs', { email: me.user.email })}</p>
      <form onSubmit={saveName} className="stack">
        <Field label={t('account.changeName')} htmlFor={`${id}-name`} error={error}>
          <input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoComplete="name" required />
        </Field>
        <button type="submit" className="button" disabled={busy || name.trim() === me.user.displayName}>
          {busy ? t('common.saving') : t('common.save')}
        </button>
      </form>
      <hr />
      <div className="stack">
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => void out(false)}>
          {t('account.signOut')}
        </button>
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => void out(true)}>
          {t('account.signOutAll')}
        </button>
      </div>
    </Modal>
  );
}
