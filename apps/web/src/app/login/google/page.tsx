'use client';

import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { readGoogleReturn } from '@/lib/google-login';
import { useSession, type LoginOutcome } from '@/lib/session-context';
import { LoginFlow } from '../login-page';

/** Para onde o Google devolve a pessoa: termina o login, ou liga o Google à conta de quem já está dentro. */
export default function GoogleReturnPage() {
  const { loginWithGoogle } = useSession();
  const router = useRouter();

  const resume = useCallback(async (): Promise<LoginOutcome> => {
    const found = readGoogleReturn();
    if (!found) throw new Error('A entrada pelo Google foi cancelada. Tente de novo ou use a senha.');
    if (found.purpose === 'login') return loginWithGoogle(found.back);
    const result = await api('/auth/google/link', { method: 'POST', body: found.back }).then(() => 'ligado', (e: Error) => e.message);
    router.replace(`/conta?google=${encodeURIComponent(result)}`);
    return new Promise<never>(() => undefined);
  }, [loginWithGoogle, router]);

  return <LoginFlow resume={resume} />;
}
