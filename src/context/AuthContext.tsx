import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { UserRole, AutoEcole, Eleve, UserSessionState } from '../types';

interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  autoEcoleId?: string;
  autoEcoleName?: string;
  codeEleveUnique?: string;
  eleveId?: string;
  lastSessionState?: UserSessionState | null;
}

interface AuthContextType {
  user: AuthUser | null;
  autoEcole: AutoEcole | null;
  eleve: Eleve | null;
  token: string | null;
  loading: boolean;
  sessionRevokedMessage: string | null;
  clearSessionRevokedMessage: () => void;
  login: (data: { user: AuthUser; autoEcole?: AutoEcole; eleve?: Eleve; token: string }) => void;
  logout: (revokedReason?: string) => void;
  updateAutoEcoleBranding: (updated: Partial<AutoEcole>) => void;
  updateUserProfile: (updated: Partial<AuthUser>) => void;
  syncSessionState: (patch: Partial<UserSessionState>) => void;
}

const REVOKED_MSG_STORAGE_KEY = 'matoa_session_revoked_msg';
const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [autoEcole, setAutoEcole] = useState<AutoEcole | null>(null);
  const [eleve, setEleve] = useState<Eleve | null>(null);
  const [token, setToken] = useState<string | null>(localStorage.getItem('matoa_token'));
  const [loading, setLoading] = useState<boolean>(true);
  const [sessionRevokedMessage, setSessionRevokedMessage] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(REVOKED_MSG_STORAGE_KEY);
    } catch {
      return null;
    }
  });

  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  // Apply CSS variables for driving school branding
  useEffect(() => {
    if (autoEcole?.couleursTheme) {
      document.documentElement.style.setProperty('--ae-primary', autoEcole.couleursTheme.primaryColor || '#2563eb');
      document.documentElement.style.setProperty('--ae-secondary', autoEcole.couleursTheme.secondaryColor || '#059669');
    } else {
      document.documentElement.style.setProperty('--ae-primary', '#2563eb');
      document.documentElement.style.setProperty('--ae-secondary', '#059669');
    }
  }, [autoEcole]);

  const clearSessionRevokedMessage = useCallback(() => {
    setSessionRevokedMessage(null);
    try {
      sessionStorage.removeItem(REVOKED_MSG_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  const logout = useCallback((revokedReason?: string) => {
    const activeToken = tokenRef.current;
    if (!revokedReason && activeToken) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${activeToken}` },
      }).catch(() => {});
    }

    localStorage.removeItem('matoa_token');
    setToken(null);
    setUser(null);
    setAutoEcole(null);
    setEleve(null);

    if (revokedReason) {
      setSessionRevokedMessage(revokedReason);
      try {
        sessionStorage.setItem(REVOKED_MSG_STORAGE_KEY, revokedReason);
      } catch {
        // ignore
      }
    } else {
      setSessionRevokedMessage(null);
      try {
        sessionStorage.removeItem(REVOKED_MSG_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  }, []);

  // Verify session on mount
  useEffect(() => {
    async function verifySession() {
      if (!token) {
        setLoading(false);
        return;
      }

      try {
        const res = await fetch('/api/auth/me', {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        if (res.ok) {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('application/json')) {
            const data = await res.json();
            setUser(data.user);
            if (data.autoEcole) setAutoEcole(data.autoEcole);
            if (data.eleve) setEleve(data.eleve);
          }
        } else {
          const errData = await res.json().catch(() => ({}));
          const reason =
            errData.sessionReplaced || errData.isSessionRevoked || errData.isBlocked
              ? errData.error
              : undefined;
          logout(reason);
        }
      } catch (err) {
        console.error('Erreur vérification session :', err);
      } finally {
        setLoading(false);
      }
    }

    verifySession();
  }, [token, logout]);

  // Real-time single-session & active-status verification for immediate eviction
  useEffect(() => {
    if (!token || !user) return;

    let cancelled = false;
    const originalFetch = window.fetch.bind(window);

    // Intercept any API 401/403 caused by session replacement or suspension so active actions kick out immediately
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await originalFetch(input, init);
      try {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const isApiCall = urlStr.includes('/api/');
        const isAuthLifecycle =
          urlStr.includes('/api/auth/login') ||
          urlStr.includes('/api/auth/logout') ||
          urlStr.includes('/api/auth/me');

        if (!cancelled && isApiCall && !isAuthLifecycle && (response.status === 401 || response.status === 403)) {
          const cloned = response.clone();
          const errData = await cloned.json().catch(() => ({}));
          if (errData.sessionReplaced || errData.isSessionRevoked || errData.isBlocked) {
            logout(
              errData.error ||
                'Votre session a été fermée car une nouvelle connexion a été détectée sur ce compte.'
            );
          }
        }
      } catch {
        // ignore clone/parse errors
      }
      return response;
    };

    const verifyActiveSession = async () => {
      if (cancelled || !tokenRef.current) return;
      try {
        const res = await originalFetch('/api/auth/me', {
          headers: { Authorization: `Bearer ${tokenRef.current}` },
        });

        if (!res.ok && !cancelled) {
          const errData = await res.json().catch(() => ({}));
          if (
            res.status === 403 ||
            res.status === 401 ||
            errData.isBlocked ||
            errData.sessionReplaced ||
            errData.isSessionRevoked
          ) {
            console.warn('⚡ Session révoquée ou compte suspendu ! Déconnexion immédiate...');
            logout(
              errData.error ||
                'Votre session a été fermée car une nouvelle connexion a été détectée sur ce compte.'
            );
          }
        }
      } catch {
        // Ignore temporary network check errors
      }
    };

    const interval = setInterval(verifyActiveSession, 2500);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        verifyActiveSession();
      }
    };
    window.addEventListener('focus', verifyActiveSession);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      window.fetch = originalFetch;
      clearInterval(interval);
      window.removeEventListener('focus', verifyActiveSession);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [token, user?.id, logout]);

  const login = (data: { user: AuthUser; autoEcole?: AutoEcole; eleve?: Eleve; token: string }) => {
    clearSessionRevokedMessage();
    localStorage.setItem('matoa_token', data.token);
    setToken(data.token);
    setUser(data.user);
    if (data.autoEcole) setAutoEcole(data.autoEcole);
    if (data.eleve) setEleve(data.eleve);
  };

  const updateAutoEcoleBranding = (updated: Partial<AutoEcole>) => {
    if (autoEcole) {
      setAutoEcole((prev) => (prev ? { ...prev, ...updated } : null));
    }
  };

  const updateUserProfile = (updated: Partial<AuthUser>) => {
    setUser((prev) => (prev ? { ...prev, ...updated } : null));
  };

  const syncSessionState = useCallback((patch: Partial<UserSessionState>) => {
    const activeToken = tokenRef.current;
    if (!activeToken) return;

    setUser((prev) =>
      prev
        ? {
            ...prev,
            lastSessionState: {
              ...(prev.lastSessionState || {}),
              ...patch,
              updatedAt: new Date().toISOString(),
            },
          }
        : null
    );

    fetch('/api/auth/session-state', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify(patch),
    }).catch(() => {});
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        autoEcole,
        eleve,
        token,
        loading,
        sessionRevokedMessage,
        clearSessionRevokedMessage,
        login,
        logout,
        updateAutoEcoleBranding,
        updateUserProfile,
        syncSessionState,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth doit être utilisé à l\'intérieur d\'un AuthProvider');
  }
  return context;
};
