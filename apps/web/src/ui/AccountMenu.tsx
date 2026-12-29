import { useId, useState } from 'react';
import { ProfileNameSchema } from '@ft/api-contract';
import { api } from '../api/client';
import { useGooglePhoto } from '../media/googlePhoto';
import { localMessage, t, type MessageKey } from '../i18n';
import { setAppearance, TEXT_SIZES, THEME_MODES, useAppearance } from '../theme/appearance';
import { SEEDS } from '../theme/seeds';
import { initialOf } from './Avatar';
import { Icon } from './Icon';
import { navigate } from '../router';
import { useSession, type Me } from '../session';
import { Field, Modal } from './common';
import { DeleteAccount } from './DeleteAccount';
import { errorText } from './errors';
import { LanguageButton } from './LanguageButton';
import { useToast } from './toast';

export function AccountMenu({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  const photo = useGooglePhoto(me);
  return (
    <>
      <button type="button" className="avatar-button" aria-label={t('account.menu')} onClick={() => setOpen(true)}>
        {photo ? <img src={photo} alt="" draggable={false} /> : initialOf(me.user.displayName)}
      </button>
      {open && <AccountDialog me={me} onClose={() => setOpen(false)} />}
    </>
  );
}

function AccountDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const { refresh, signOut } = useSession();
  const toast = useToast();
  const photo = useGooglePhoto(me);
  const [name, setName] = useState(me.user.displayName);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    const parsed = ProfileNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(localMessage(parsed.error.issues[0]?.message ?? t('common.error'), 'validation-failed'));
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

  if (deleting) {
    return (
      <Modal title={t('account.delete')} onClose={onClose}>
        <DeleteAccount me={me} onCancel={() => setDeleting(false)} onDeleted={onClose} />
      </Modal>
    );
  }

  return (
    <Modal title={me.user.displayName} onClose={onClose}>
      <div className="account-who">
        {photo && <img src={photo} alt="" width={56} height={56} draggable={false} />}
        <p className="muted">{t('account.signedInAs', { email: me.user.email })}</p>
      </div>
      <LanguageButton long />
      <form onSubmit={saveName} className="stack">
        <Field label={t('account.changeName')} htmlFor={`${id}-name`} error={error}>
          <input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoComplete="name" required />
        </Field>
        <button type="submit" className="button" disabled={busy || name.trim() === me.user.displayName}>
          {busy ? t('common.saving') : t('common.save')}
        </button>
      </form>
      <hr />
      <AppearanceSettings />
      <hr />
      <div className="stack">
        <button
          type="button"
          className="button button-secondary"
          onClick={() => {
            onClose();
            navigate('/help');
          }}
        >
          {t('help.title')}
        </button>
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => void out(false)}>
          <Icon name="logout" size={20} />
          {t('account.signOut')}
        </button>
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => void out(true)}>
          {t('account.signOutAll')}
        </button>
        <button type="button" className="button button-danger" disabled={busy} onClick={() => setDeleting(true)}>
          {t('account.delete')}
        </button>
      </div>
    </Modal>
  );
}

/** Colour, light or dark, and text size: applied at once and remembered on this device. */
function AppearanceSettings() {
  const a = useAppearance();
  const id = useId();
  return (
    <section className="appearance" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>
        <Icon name="palette" size={22} />
        {t('appearance.title')}
      </h3>
      <fieldset>
        <legend>{t('appearance.colour')}</legend>
        <div className="swatches">
          {SEEDS.map((s) => (
            <label key={s.id} className={`swatch swatch-${s.id}${a.seed === s.id ? ' swatch-on' : ''}`}>
              <input type="radio" name={`${id}-seed`} checked={a.seed === s.id} onChange={() => setAppearance({ seed: s.id })} />
              <span className="swatch-dot" aria-hidden="true">
                {a.seed === s.id && <Icon name="check" size={22} />}
              </span>
              {t(`appearance.seed.${s.id}` as MessageKey)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>{t('appearance.theme')}</legend>
        <div className="segmented connected">
          {THEME_MODES.map((m) => (
            <label key={m} className={a.theme === m ? 'seg seg-on' : 'seg'}>
              <input type="radio" name={`${id}-theme`} checked={a.theme === m} onChange={() => setAppearance({ theme: m })} />
              {t(`appearance.theme.${m}` as MessageKey)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>{t('appearance.text')}</legend>
        <div className="segmented connected">
          {TEXT_SIZES.map((m) => (
            <label key={m} className={a.text === m ? 'seg seg-on' : 'seg'}>
              <input type="radio" name={`${id}-text`} checked={a.text === m} onChange={() => setAppearance({ text: m })} />
              {t(`appearance.text.${m}` as MessageKey)}
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );
}
