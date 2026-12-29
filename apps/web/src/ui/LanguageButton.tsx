import { useState } from 'react';
import { getLocale, setLocale, t, useLocale } from '../i18n';
import { Icon } from './Icon';
import { useToast } from './toast';

/**
 * Switches the whole site between English and Marathi in Devanagari, on this device. Named in
 * the other language, so that whoever cannot read this one finds it. `long` says it in full.
 */
export function LanguageButton({ long, menu, onDone }: { long?: boolean; menu?: boolean; onDone?: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const other = useLocale() === 'mr' ? 'en' : 'mr';
  const change = async () => {
    setBusy(true);
    try {
      await setLocale(other);
      onDone?.();
    } catch {
      toast.show(t('lang.failed'), { kind: 'error' });
    }
    setBusy(false);
  };
  return (
    <button type="button" className={menu ? 'menu-item' : long ? 'button button-secondary' : 'button button-secondary lang-button'} data-lang={other} disabled={busy} onClick={() => void change()}>
      <Icon name="language" size={menu ? 24 : 20} />
      {menu || long ? t('lang.switch') : getLocale() === 'mr' ? 'English' : 'मराठी'}
    </button>
  );
}
