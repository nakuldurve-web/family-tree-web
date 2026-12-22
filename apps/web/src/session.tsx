import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { RouteResponse } from '@ft/api-contract';
import { api } from './api/client';
import { clearGooglePhoto } from './media/googlePhoto';
import { clearUserData } from './sync/storage';

export type Me = RouteResponse<'me'>;

interface Session {
  /** undefined while loading, null when signed out. */
  me: Me | null | undefined;
  loadError: unknown;
  refresh(): Promise<Me | null>;
  signOut(everywhere?: boolean): Promise<void>;
}

const Ctx = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<unknown>(null);

  const refresh = useCallback(async () => {
    try {
      const m = await api.meOrNull();
      setMe(m);
      setLoadError(null);
      return m;
    } catch (err) {
      setLoadError(err);
      setMe((prev) => (prev === undefined ? null : prev));
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signOut = useCallback(
    async (everywhere = false) => {
      const userId = me?.user.id;
      try {
        await api.call(everywhere ? 'authLogoutAll' : 'authLogout', {});
      } catch {
        // Already signed out, or offline: the local copy is cleared either way.
      }
      if (userId) await clearUserData(userId).catch(() => {});
      clearGooglePhoto();
      setMe(null);
    },
    [me],
  );

  const value = useMemo(() => ({ me, loadError, refresh, signOut }), [me, loadError, refresh, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
