import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, fetchMe, login as apiLogin, signup as apiSignup } from '../lib/api';
import type { PublicUser } from '../types/api';

const TOKEN_STORAGE_KEY = 'krikbuzz_auth_token';

export type AuthModalMode = 'login' | 'signup';

interface AuthContextValue {
  user: PublicUser | null;
  token: string | null;
  authLoading: boolean;
  modalOpen: boolean;
  modalMode: AuthModalMode;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
  openAuthModal: (mode?: AuthModalMode) => void;
  closeAuthModal: () => void;
  setModalMode: (mode: AuthModalMode) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors (private browsing / quota)
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => readStoredToken());
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(() => Boolean(readStoredToken()));
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<AuthModalMode>('login');

  useEffect(() => {
    if (!token) {
      setUser(null);
      setAuthLoading(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setAuthLoading(true);

    fetchMe(token, controller.signal)
      .then(({ user: loadedUser }) => {
        if (!cancelled) {
          setUser(loadedUser);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          writeStoredToken(null);
          setToken(null);
          setUser(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAuthLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [token]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiLogin({ email, password });
    writeStoredToken(res.token);
    setToken(res.token);
    setUser(res.user);
    setModalOpen(false);
  }, []);

  const signup = useCallback(async (name: string, email: string, password: string) => {
    const res = await apiSignup({ name, email, password });
    writeStoredToken(res.token);
    setToken(res.token);
    setUser(res.user);
    setModalOpen(false);
  }, []);

  const logout = useCallback(() => {
    writeStoredToken(null);
    setToken(null);
    setUser(null);
  }, []);

  const openAuthModal = useCallback((mode: AuthModalMode = 'login') => {
    setModalMode(mode);
    setModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      authLoading,
      modalOpen,
      modalMode,
      login,
      signup,
      logout,
      openAuthModal,
      closeAuthModal,
      setModalMode,
    }),
    [
      user,
      token,
      authLoading,
      modalOpen,
      modalMode,
      login,
      signup,
      logout,
      openAuthModal,
      closeAuthModal,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
