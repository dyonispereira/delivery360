'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatBRL, type CashSessionView, type ReceiptKind } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useCurrentTenant } from '../tenant-context';
import { CashPanel, OpenCash } from './cash';
import { SalesList } from './sales';
import { PhoneOrders } from './phone';
import { FiadoPanel } from './fiado';
import { SellView } from './sell';
import { PdvSettings } from './settings';
import { TotemSettings } from './totems';
import { storeTz } from '@/lib/timezone';

export interface Machine {
  id: string;
  name: string;
  provider: 'mercadopago' | 'stone';
}
export interface PdvState {
  session: CashSessionView | null;
  nfce: { available: boolean; defaultReceipt: ReceiptKind; environment: string };
  /** A loja tem conta Asaas: o Pix do balcão sai com QR Code na tela. */
  pixQr: boolean;
  /** Maquininhas integradas (Mercado Pago Point ou Stone) ligadas a este caixa. */
  machines: Machine[];
}

type Tab = 'vender' | 'telefone' | 'caixa' | 'vendas' | 'fiado' | 'totens' | 'config';

/**
 * PDV de balcão: o caixa abre com o fundo de troco, lança a venda, recebe (dividido, com troco)
 * e imprime o cupom não fiscal ou a NFC-e. No fim do turno, fecha o caixa contando a gaveta.
 */
export default function PdvPage() {
  const tenant = useCurrentTenant();
  const canManage = tenant.role === 'OWNER' || tenant.role === 'MANAGER' || tenant.role === null;
  const [state, setState] = useState<PdvState | null>(null);
  const [tab, setTab] = useState<Tab>('vender');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api<PdvState>('/cardapio/pdv/caixa', { tenant: true }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!tenant.activeModules.includes('pdv')) {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo PDV e NFC-e não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-[var(--brand)] underline">Voltar ao início</Link>
      </div>
    );
  }
  if (!state) return error ? <ErrorBox message={error} /> : <Spinner />;

  const tabs: { id: Tab; label: string }[] = [
    { id: 'vender', label: 'Vender' },
    { id: 'telefone', label: 'Pedidos por telefone' },
    { id: 'caixa', label: 'Caixa' },
    { id: 'vendas', label: 'Vendas' },
    { id: 'fiado', label: 'Fiado' },
    ...(canManage ? [{ id: 'totens' as const, label: 'Totens' }, { id: 'config' as const, label: 'Nota fiscal, impressoras e maquininha' }] : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">PDV (balcão)</h1>
          <p className="text-sm text-zinc-500">
            {state.session
              ? `Caixa aberto por ${state.session.openedByName ?? 'alguém da equipe'} às ${new Date(state.session.openedAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })} · ${state.session.summary.salesCount} vendas · ${formatBRL(state.session.summary.salesCents)}`
              : 'Caixa fechado. Abra o caixa para começar a vender.'}
          </p>
        </div>
        <nav className="flex max-w-full gap-1 overflow-x-auto whitespace-nowrap rounded-xl bg-zinc-100 p-1 text-sm" aria-label="Seções do PDV">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                // Ao trocar de aba, busca o caixa de novo (outra pessoa pode ter vendido ou cancelado).
                void load();
              }}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${tab === t.id ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'}`}
              aria-current={tab === t.id ? 'page' : undefined}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </div>
      {state.session?.stale && (
        <button
          type="button"
          onClick={() => setTab('caixa')}
          className="w-full rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-left text-sm text-red-900 hover:border-red-300"
        >
          <b>O caixa aberto é de {new Date(state.session.openedAt).toLocaleDateString('pt-BR', { timeZone: storeTz() })}.</b> As vendas ficam travadas até fechar esse caixa e abrir o de hoje.{' '}
          <span className="underline">Ir para o fechamento</span>
        </button>
      )}
      <ErrorBox message={error} />

      {tab === 'vender' && (!state.session ? <OpenCash onOpened={load} /> : state.session.stale ? <CashPanel session={state.session} onChange={load} /> : <SellView state={state} onSold={load} />)}
      {tab === 'telefone' && <PhoneOrders nfceAvailable={state.nfce.available} onChange={load} />}
      {tab === 'caixa' && <CashPanel session={state.session} onChange={load} />}
      {tab === 'vendas' && <SalesList canManage={canManage} nfceAvailable={state.nfce.available} onChange={load} />}
      {tab === 'fiado' && <FiadoPanel canManage={canManage} cashOpen={!!state.session} onChange={load} />}
      {tab === 'totens' && canManage && <TotemSettings />}
      {tab === 'config' && canManage && <PdvSettings onSaved={load} />}
    </div>
  );
}
