'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';

/** Aviso no topo do painel quando há fatura da Restora360 em atraso. */
export function OverdueBanner({ tenantId }: { tenantId: string }) {
  const [state, setState] = useState<{ overdue: boolean; blocked: boolean } | null>(null);
  useEffect(() => {
    api<{ overdue: boolean; blocked: boolean }>('/commission-invoices', { tenant: true })
      .then(setState)
      .catch(() => setState(null));
  }, [tenantId]);
  if (!state?.overdue) return null;
  return (
    <div className={`mb-4 rounded-xl p-3 text-sm ${state.blocked ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
      {state.blocked
        ? 'A loja não recebe pedidos novos (site, telefone, balcão, mesas, totem, iFood, 99Food e Keeta): há fatura da Restora360 em atraso. Pedidos já abertos podem ser terminados. '
        : 'Você tem fatura da Restora360 em atraso. '}
      <Link href="/app/faturas" className="font-semibold underline">Ver faturas</Link>
    </div>
  );
}
