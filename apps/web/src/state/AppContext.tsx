import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, api, post } from '../lib/api';
import type { AuthConfig, Theme, UserProfile } from '../types';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'warn' | 'error';
  action?: ToastAction;
}

interface ToastOptions {
  action?: ToastAction;
  duration?: number;
}

interface AppContextValue {
  user: UserProfile | null;
  authConfig: AuthConfig | null;
  authConfigError: string | null;
  retryAuthConfig: () => Promise<void>;
  loading: boolean;
  theme: Theme;
  resolvedTheme: 'dark' | 'light';
  setTheme: (theme: Theme) => void;
  setUser: (user: UserProfile | null) => void;
  refreshUser: () => Promise<void>;
  loginDev: () => Promise<void>;
  logout: () => Promise<void>;
  toast: (message: string, tone?: Toast['tone'], options?: ToastOptions) => void;
  toasts: Toast[];
  dismissToast: (id: number) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function initialTheme(): Theme {
  const stored = localStorage.getItem('mh-theme');
  if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  return 'system';
}

export function resolveTheme(preference: Theme): 'dark' | 'light' {
  if (preference === 'dark' || preference === 'light') return preference;
  if (typeof window === 'undefined') return 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function isAuthConfig(value: unknown): value is AuthConfig {
  if (!value || typeof value !== 'object') return false;
  const config = value as AuthConfig;
  return typeof config.googleConfigured === 'boolean' && typeof config.devAuth === 'boolean';
}

function describeAuthConfigError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.message === `HTTP ${error.status}`) {
      return 'Не удалось получить настройки входа. Сервер ответил ошибкой.';
    }
    return error.message;
  }
  if (error instanceof TypeError) return 'Не удалось связаться с сервером. Проверьте подключение и повторите.';
  if (error instanceof Error && error.message) return error.message;
  return 'Не удалось получить настройки входа.';
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [authConfigError, setAuthConfigError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const [resolvedTheme, setResolvedTheme] = useState<'dark' | 'light'>(() => resolveTheme(initialTheme()));
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((message: string, tone: Toast['tone'] = 'info', options?: ToastOptions) => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current.slice(-3), { id, message, tone, action: options?.action }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, options?.duration ?? 5_000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const setTheme = useCallback(
    (next: Theme) => {
      setThemeState(next);
      localStorage.setItem('mh-theme', next);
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
    const apply = () => {
      const next = resolveTheme(theme);
      setResolvedTheme(next);
      document.documentElement.dataset.theme = next;
      document.documentElement.dataset.themePreference = theme;
    };
    apply();
    if (theme !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const sync = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      document.documentElement.style.setProperty('--keyboard-inset', `${Math.round(inset)}px`);
    };
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    sync();
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
    };
  }, []);

  const applyProfileTheme = useCallback((next: Theme | undefined) => {
    if (next !== 'dark' && next !== 'light' && next !== 'system') return;
    setThemeState(next);
    localStorage.setItem('mh-theme', next);
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const result = await api<{ user: UserProfile }>('/api/auth/me');
      setUser(result.user);
      applyProfileTheme(result.user.theme);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setUser(null);
      else throw error;
    }
  }, [applyProfileTheme]);

  const retryAuthConfig = useCallback(async () => {
    setLoading(true);
    setAuthConfigError(null);
    try {
      const config = await api<AuthConfig>('/api/auth/config');
      if (!isAuthConfig(config)) {
        throw new Error('Сервер вернул неожиданный ответ вместо настроек входа.');
      }
      setAuthConfig(config);
      try {
        await refreshUser();
      } catch (error) {
        console.error(error);
      }
    } catch (error) {
      setAuthConfigError(describeAuthConfigError(error));
    } finally {
      setLoading(false);
    }
  }, [refreshUser]);

  useEffect(() => {
    void retryAuthConfig();
  }, [retryAuthConfig]);

  const loginDev = useCallback(async () => {
    const result = await post<{ user: UserProfile }>('/api/auth/dev');
    setUser(result.user);
    applyProfileTheme(result.user.theme);
  }, [applyProfileTheme]);

  const logout = useCallback(async () => {
    await post('/api/auth/logout');
    setUser(null);
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      user,
      authConfig,
      authConfigError,
      retryAuthConfig,
      loading,
      theme,
      resolvedTheme,
      setTheme,
      setUser,
      refreshUser,
      loginDev,
      logout,
      toast,
      toasts,
      dismissToast,
    }),
    [user, authConfig, authConfigError, retryAuthConfig, loading, theme, resolvedTheme, setTheme, refreshUser, loginDev, logout, toast, toasts, dismissToast],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside AppProvider');
  return value;
}
