'use client';

import { use, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ErrorBox, Spinner } from '@/components/ui';

interface Info {
  store: string;
  optedOut: boolean;
}

/** "Não quero mais receber": link que vai no fim das mensagens de WhatsApp da loja. */
export default function SairPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<Info>(`/public/whatsapp/sair/${encodeURIComponent(token)}`).then(setInfo).catch((e) => setError(e.message));
  }, [token]);

  async function set(optOut: boolean) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      setInfo(await api<Info>(`/public/whatsapp/sair/${encodeURIComponent(token)}`, { method: 'POST', body: { optOut } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6 text-center">
      {!info ? (
        error ? <ErrorBox message={error} /> : <Spinner />
      ) : info.optedOut ? (
        <>
          <h1 className="text-xl font-semibold">Pronto, você saiu da lista</h1>
          <p className="text-zinc-600">A {info.store} não vai mais mandar promoções no seu WhatsApp. Os avisos dos seus pedidos continuam chegando.</p>
          <button className="btn-ghost" disabled={saving} onClick={() => void set(false)}>Quero voltar a receber</button>
        </>
      ) : (
        <>
          <h1 className="text-xl font-semibold">Não quer mais receber?</h1>
          <p className="text-zinc-600">Você para de receber promoções da {info.store} no WhatsApp. Os avisos dos seus pedidos continuam.</p>
          <button className="btn-primary" disabled={saving} onClick={() => void set(true)}>{saving ? 'Salvando...' : 'Não quero mais receber'}</button>
        </>
      )}
      <ErrorBox message={info ? error : null} />
    </main>
  );
}
