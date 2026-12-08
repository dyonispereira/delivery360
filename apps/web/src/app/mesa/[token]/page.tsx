'use client';

import { use, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { ErrorBox, Spinner } from '@/components/ui';

/** Endereço do QR Code colado na mesa: abre o cardápio da loja no modo "pedido da mesa". */
export default function MesaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState<{ storeName: string; tableName: string } | null>(null);

  useEffect(() => {
    api<{ slug: string; enabled: boolean; storeName: string; tableName: string }>(`/public/mesa/${encodeURIComponent(token)}`)
      .then((m) => (m.enabled ? router.replace(`/loja/${m.slug}?mesa=${encodeURIComponent(token)}`) : setOff(m)))
      .catch((e) => setError(e.message));
  }, [token, router]);

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-3 p-6 text-center">
      {error ? (
        <ErrorBox message={error} />
      ) : off ? (
        <>
          <h1 className="text-xl font-semibold">{off.storeName} · {off.tableName}</h1>
          <p className="text-zinc-600">O pedido pelo celular está desligado agora. Chame o garçom, por favor.</p>
        </>
      ) : (
        <Spinner label="Abrindo o cardápio da mesa..." />
      )}
    </main>
  );
}
