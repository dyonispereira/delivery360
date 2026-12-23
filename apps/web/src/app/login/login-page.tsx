'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import localFont from 'next/font/local';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { goToGoogle } from '@/lib/google-login';
import { homeFor, useSession, type LoginOutcome } from '@/lib/session-context';
import { LoginScreen, type LoginActions, type LoginResult } from './login-screen';

/** A mesma letra do site restora360.com.br. */
const jakarta = localFont({ src: './plus-jakarta-sans.woff2', weight: '200 800', display: 'swap' });

/** A tela de entrar ligada à API. `resume` = termina um login que já começou (volta do Google). */
export function LoginFlow({ resume }: { resume?: () => Promise<LoginOutcome> }) {
  const { login, verifyCode } = useSession();
  const router = useRouter();
  const [google, setGoogle] = useState(false);
  /** Senha (ou Google) certa: fica guardada só na memória até o código chegar. */
  const ticket = useRef('');

  useEffect(() => {
    // Sem resposta, a tela segue só com e-mail e senha.
    api<{ google: boolean }>('/auth/options', { anonymous: true }).then((o) => setGoogle(o.google)).catch(() => undefined);
  }, []);

  const steps = useMemo(() => {
    const toResult = (res: LoginOutcome): LoginResult => {
      if ('user' in res) return res;
      ticket.current = res.ticket;
      return { needsCode: true };
    };
    const actions: LoginActions = {
      password: async (email, password) => toResult(await login(email, password)),
      code: (code, trust) => verifyCode(ticket.current, code, trust),
      ...(google ? { google: () => goToGoogle('login') } : {}),
    };
    return { actions, resume: resume && (async () => toResult(await resume())) };
  }, [login, verifyCode, google, resume]);

  return (
    <div className={jakarta.className}>
      <LoginScreen actions={steps.actions} resume={steps.resume} onEnter={(user) => router.replace(homeFor(user))} />
    </div>
  );
}
