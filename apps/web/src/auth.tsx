import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { AdminRole } from './departments';
import { api, clearAccessToken, publicApi } from './lib';
import { FirstPassword } from './change-password';
import { t } from './i18n/t.ts';

/**
 * `departments`: the categories this account sees; empty means every department (Tahap 6 of
 * docs/DEPARTMENT-SCOPING-PLAN.md). Optional because a session saved before it existed lacks it
 * until /auth/me answers. Read it through `departments.ts`.
 */
export interface AdminUser { id: string; email: string; display_name: string; role: AdminRole; departments?: string[]; must_change_password?: boolean; has_password?: boolean; }
interface AuthContextValue { user: AdminUser | null; loading: boolean; login(email: string, password: string): Promise<void>; loginWithGoogle(ticket: string, nonce: string): Promise<void>; changePassword(current: string, next: string): Promise<void>; logout(): void; }
interface Session { access_token: string; user: AdminUser }
const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<AdminUser | null>(() => {
    try { return JSON.parse(localStorage.getItem('integra_user') ?? 'null') as AdminUser | null; } catch { return null; }
  });
  const [loading, setLoading] = useState(Boolean(localStorage.getItem('integra_access_token')));

  useEffect(() => {
    const unauthorized = () => { queryClient.clear(); setUser(null); setLoading(false); };
    window.addEventListener('integra:unauthorized', unauthorized);
    if (localStorage.getItem('integra_access_token')) {
      api<AdminUser>('/auth/me').then((current) => { setUser(current); localStorage.setItem('integra_user', JSON.stringify(current)); }).catch(() => { clearAccessToken(); setUser(null); }).finally(() => setLoading(false));
    }
    return () => window.removeEventListener('integra:unauthorized', unauthorized);
  }, [queryClient]);

  const keep = (session: Session) => {
    localStorage.setItem('integra_access_token', session.access_token);
    localStorage.setItem('integra_user', JSON.stringify(session.user));
    setUser(session.user);
  };

  const value = useMemo<AuthContextValue>(() => ({
    user, loading,
    async login(email, password) {
      keep(await publicApi<Session>('/auth/login', { email, password }));
    },
    async loginWithGoogle(ticket, nonce) { keep(await publicApi<Session>('/auth/google/finish', { ticket, nonce })); },
    async changePassword(current, next) {
      keep(await api<Session>('/auth/password', { method: 'POST', body: JSON.stringify({ current_password: current, new_password: next }) }));
    },
    logout() { clearAccessToken(); queryClient.clear(); setUser(null); },
  }), [user, loading, queryClient]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth(); const location = useLocation();
  if (loading) return <div className="grid min-h-dvh place-items-center bg-page" role="status">
    <div className="flex flex-col items-center gap-3">
      <div aria-hidden="true" className="h-7 w-7 animate-spin rounded-full border-2 border-hairline border-t-advance"/>
      <div className="text-small text-muted">{t('Checking your session…')}</div>
    </div>
  </div>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }}/>;
  if (user.must_change_password) return <FirstPassword/>;
  return children;
}
