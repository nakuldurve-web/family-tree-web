import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n';
import { Icon } from './Icon';

export interface ToastAction {
  label: string;
  run: () => void;
}

interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  action?: ToastAction;
}

interface ToastApi {
  show(text: string, opts?: { kind?: 'info' | 'error'; action?: ToastAction; ms?: number }): void;
}

const Ctx = createContext<ToastApi>({ show: () => {} });

export function useToast(): ToastApi {
  return useContext(Ctx);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((x) => x.id !== id)), []);
  const show = useCallback<ToastApi['show']>(
    (text, opts = {}) => {
      const id = next.current++;
      setToasts((ts) => [...ts.slice(-2), { id, text, kind: opts.kind ?? 'info', ...(opts.action ? { action: opts.action } : {}) }]);
      setTimeout(() => dismiss(id), opts.ms ?? (opts.action ? 8000 : 5000));
    },
    [dismiss],
  );
  const api = useMemo(() => ({ show }), [show]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} className={`toast toast-${x.kind}`}>
            <span>{x.text}</span>
            {x.action && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  x.action?.run();
                  dismiss(x.id);
                }}
              >
                {x.action.label}
              </button>
            )}
            <button type="button" className="icon-button" aria-label={t('common.close')} onClick={() => dismiss(x.id)}>
              <Icon name="close" />
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
