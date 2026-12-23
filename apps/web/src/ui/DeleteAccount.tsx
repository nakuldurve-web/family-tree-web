import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { t } from '../i18n';
import { navigate } from '../router';
import { useSession, type Me } from '../session';
import { errorText } from './errors';
import { useToast } from './toast';

/** "Delete my account", inside the account dialog. Owners hand their trees over first (the server insists). */
export function DeleteAccount({ me, onCancel, onDeleted }: { me: Me; onCancel(): void; onDeleted(): void }) {
  const { refresh, signOut } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A tree handed over a moment ago is no longer theirs.
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const owned = me.trees.filter((x) => x.role === 'owner');

  async function run() {
    setBusy(true);
    setError(null);
    try {
      await api.call('deleteAccount', {});
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      return;
    }
    await signOut(); // Clears this device's copies.
    toast.show(t('account.deleted'), { ms: 8000 });
    onDeleted();
    navigate('/signin', { replace: true });
  }

  return (
    <div className="stack">
      {owned.length > 0 ? (
        <>
          <p>{t('account.deleteOwner', { trees: owned.map((x) => `“${x.name}”`).join(', ') })}</p>
          <p className="muted">{t('account.deleteOwnerHow')}</p>
        </>
      ) : (
        <>
          <p>{t('account.deleteHelp')}</p>
          <p className="muted">{t('account.deleteStays')}</p>
        </>
      )}
      {error && (
        <p className="banner banner-error" role="alert">
          {error}
        </p>
      )}
      <div className="row-end">
        <button type="button" className="button button-secondary" disabled={busy} onClick={onCancel}>
          {t(owned.length > 0 ? 'common.back' : 'common.cancel')}
        </button>
        {owned.length === 0 && (
          <button type="button" className="button button-danger" disabled={busy} onClick={() => void run()}>
            {t(busy ? 'account.deleting' : 'account.deleteConfirm')}
          </button>
        )}
      </div>
    </div>
  );
}
