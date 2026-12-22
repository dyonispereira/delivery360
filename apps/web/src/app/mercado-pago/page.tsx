'use client';

import { useEffect, useState } from 'react';

/** Volta do dono depois de autorizar a conexão no Mercado Pago. */
export default function MercadoPagoReturn() {
  const [q, setQ] = useState<URLSearchParams | null>(null);
  useEffect(() => setQ(new URLSearchParams(window.location.search)), []);
  if (!q) return null;
  const ok = q.get('ok') === '1';
  return (
    <main className="mx-auto flex min-h-screen max-w-md items-center p-4">
      <div className="card w-full space-y-2 text-center">
        <h1 className="text-xl font-semibold">{ok ? 'Mercado Pago conectado' : 'Não deu para conectar'}</h1>
        {ok ? (
          <p className="text-sm text-zinc-600">
            {q.get('loja') ? <><strong>{q.get('loja')}</strong> já pode</> : 'A loja já pode'} receber Pix e cartão pelo site na conta do Mercado Pago. Pode fechar esta página.
          </p>
        ) : (
          <p className="text-sm text-zinc-600">{q.get('erro') ?? 'Tente de novo.'} Peça um novo link à Restora360 ou gere outro no painel da loja.</p>
        )}
      </div>
    </main>
  );
}
