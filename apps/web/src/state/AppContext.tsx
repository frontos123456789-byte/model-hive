import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, api, post } from '../lib/api';
import type { AuthConfig, Theme, UserProfile } from '../types';

export interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'warn' | 'error';
}

interface AppContextValue {
  user: UserProfile | null;
  authConfig: AuthConfig | null;
  loading: boolean;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  setUser: (user: UserProfile | null) => void;
  refreshUser: () => Promise<void>;
  loginDev: () => Promise<void>;
  logout: () => Promise<void>;
  toast: (message: string, tone?: Toast['tone']) => void;
  toasts: Toast[];
  dismissToast: (id: number) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function initialTheme(): Theme {
  const stored = localStorage.getItem('mh-theme');
  if (stored === 'light' || stored === 'dark') return stored;
  // Paper (light) is the default look; ink (dark) stays one click away.
  return 'light';
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((message: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, 5_000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const setTheme = useCallback(
    (next: Theme) => {
      setThemeState(next);
      localStorage.setItem('mh-theme', next);
      document.documentElement.dataset.theme = next;
      if (user) {
        void api('/api/profile', { method: 'PATCH', body: JSON.stringify({ theme: next }) })
          .then((result) => {
            const updated = (result as { user: UserProfile }).user;
            setUser(updated);
          })
          .catch(() => undefined);
      }
    },
    [user],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const refreshUser = useCallback(async () => {
    try {
      const result = await api<{ user: UserProfile }>('/api/auth/me');
      setUser(result.user);
      if (result.user.theme) {
        setThemeState(result.user.theme);
        localStorage.setItem('mh-theme', result.user.theme);
        document.documentElement.dataset.theme = result.user.theme;
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setUser(null);
      else throw error;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const config = await api<AuthConfig>('/api/auth/config');
        if (!cancelled) setAuthConfig(config);
        await refreshUser();
      } catch (error) {
        console.error(error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshUser]);

  const loginDev = useCallback(async () => {
    const result = await post<{ user: UserProfile }>('/api/auth/dev');
    setUser(result.user);
    if (result.user.theme) {
      setThemeState(result.user.theme);
      document.documentElement.dataset.theme = result.user.theme;
    }
  }, []);

  const logout = useCallback(async () => {
    await post('/api/auth/logout');
    setUser(null);
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      user,
      authConfig,
      loading,
      theme,
      setTheme,
      setUser,
      refreshUser,
      loginDev,
      logout,
      toast,
      toasts,
      dismissToast,
    }),
    [user, authConfig, loading, theme, setTheme, refreshUser, loginDev, logout, toast, toasts, dismissToast],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside AppProvider');
  return value;
}
