'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatBRL } from '@delivery360/shared';
import { api } from '@/lib/api';
import { useCurrentTenant } from './tenant-context';

interface MonthSavings {
  month: string;
  label: string;
  orders: number;
  salesCents: number;
  ifoodCents: number;
  restoraCents: number;
  savedCents: number;
}

/** Resposta de GET /cardapio/economia-ifood. */
interface Savings {
  rates: { commissionBps: number; paymentFeeBps: number; label: string; fromSettings: boolean };
  current: MonthSavings;
  previous: MonthSavings;
}

/**
 * Home: "Este mês você deixou de pagar R$ X ao iFood".
 * Conta os pedidos de entrega e retirada do canal próprio (site, WhatsApp e telefone); é uma estimativa.
 */
export function IfoodSavingsCard() {
  const tenant = useCurrentTenant();
  const [data, setData] = useState<Savings | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    setFailed(false);
    api<Savings>('/cardapio/economia-ifood', { tenant: tenant.id })
      .then((d) => alive && setData(d))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [tenant.id]);

  // Erro aqui não atrapalha a Home: o cartão só não aparece.
  if (failed) return null;
  if (!data) return <div className="card h-32 animate-pulse bg-zinc-50" />;

  const { current, previous, rates } = data;
  return (
    <div className="card relative overflow-hidden border-l-4 border-l-emerald-500 p-4 sm:p-5" data-testid="ifood-savings-card">
      <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Economia com o iFood · {current.label}</p>
      {current.orders > 0 ? (
        <>
          <p className="mt-1 text-lg font-bold text-zinc-900 sm:text-xl">
            Você deixou de pagar <span className="text-emerald-700">{formatBRL(current.savedCents)}</span> ao iFood
          </p>
          <p className="mt-1 text-sm text-zinc-600">
            {current.orders} {current.orders === 1 ? 'pedido veio' : 'pedidos vieram'} pelo seu cardápio, WhatsApp e telefone ({formatBRL(current.salesCents)}). No iFood, a
            taxa seria de {formatBRL(current.ifoodCents)}
            {current.restoraCents > 0 ? `; a comissão da Restora360 nos que foram pagos online foi ${formatBRL(current.restoraCents)}.` : '.'}
          </p>
        </>
      ) : (
        <p className="mt-1 text-sm text-zinc-600">
          Ainda não entrou pedido de entrega ou retirada pelo seu cardápio este mês. Cada um deles é taxa que não vai para o iFood.
        </p>
      )}
      <p className="mt-2 text-xs text-zinc-500">
        {previous.orders > 0 && <>{previous.label}: {formatBRL(previous.savedCents)} de economia. </>}
        Estimativa com a taxa do iFood de {rates.label}
        {rates.fromSettings ? ' (a que você cadastrou)' : ' (plano Básico do iFood)'}.{' '}
        <Link href="/app/cardapio?aba=canais" className="font-semibold text-[var(--brand)] underline">
          {rates.fromSettings ? 'Mudar a taxa' : 'Usar a minha taxa'}
        </Link>
      </p>
    </div>
  );
}
