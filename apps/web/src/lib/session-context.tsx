'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { LoginResponse, MeResponse, TwoFactorChallenge } from '@delivery360/shared';
import { api, session } from './api';

/** Entrou, ou falta o código dos 2 fatores (`ticket` vai junto com ele em `verifyCode`). */
export type LoginOutcome = { user: MeResponse } | { ticket: string };

/** Tela inicial de cada perfil. */
export const homeFor = (user: MeResponse) => (user.staffRole === 'SELLER' ? '/vendas' : user.staffRole ? '/admin' : '/app');

interface SessionState {
  user: MeResponse | null;
  loading: boolean;
  /** `app` = entrou pelo app do dono: a sessão dura 30 dias. */
  login: (email: string, password: string, app?: boolean) => Promise<LoginOutcome>;
  verifyCode: (ticket: string, code: string, trustDevice: boolean) => Promise<MeResponse>;
  /** Volta do Google: termina o login com o que veio no endereço. */
  loginWithGoogle: (back: { code: string; state: string; verifier: string }) => Promise<LoginOutcome>;
  logout: () => void;
  refresh: () => Promise<void>;
}

const device = () => {
  const deviceToken = session.getDevice();
  return deviceToken ? { deviceToken } : {};
};

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!session.getToken()) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      setUser(await api<MeResponse>('/auth/me'));
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const open = useCallback((res: LoginResponse) => {
    session.setToken(res.accessToken);
    // Usuário de restaurante com um só restaurante já entra nele.
    if (!res.user.staffRole && res.user.tenants.length > 0) session.setTenantId(res.user.tenants[0].id);
    setUser(res.user);
    return res.user;
  }, []);

  const outcome = useCallback((res: LoginResponse | TwoFactorChallenge): LoginOutcome => ('twoFactor' in res ? { ticket: res.twoFactor.ticket } : { user: open(res) }), [open]);

  const login = useCallback(
    async (email: string, password: string, app?: boolean) =>
      outcome(await api('/auth/login', { method: 'POST', anonymous: true, body: { email, password, ...(app ? { app } : {}), ...device() } })),
    [outcome],
  );

  const loginWithGoogle = useCallback(
    async (back: { code: string; state: string; verifier: string }) => outcome(await api('/auth/google/finish', { method: 'POST', anonymous: true, body: { ...back, ...device() } })),
    [outcome],
  );

  const verifyCode = useCallback(
    async (ticket: string, code: string, trustDevice: boolean) => {
      const res = await api<LoginResponse & { deviceToken?: string }>('/auth/two-factor/verify', { method: 'POST', anonymous: true, body: { ticket, code, trustDevice } });
      if (res.deviceToken) session.setDevice(res.deviceToken);
      return open(res);
    },
    [open],
  );

  const logout = useCallback(() => {
    session.clear();
    setUser(null);
    window.location.href = '/login';
  }, []);

  const value = useMemo(() => ({ user, loading, login, verifyCode, loginWithGoogle, logout, refresh }), [user, loading, login, verifyCode, loginWithGoogle, logout, refresh]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession precisa estar dentro de SessionProvider');
  return ctx;
}
