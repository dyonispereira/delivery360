'use client';

import { PageHeader, Tabs } from '@/components/shell';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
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
  /** Loja fechada pelo horário ou pelo botão: não recebe pedido novo. */
  storeClosed: boolean;
  nfce: { available: boolean; defaultReceipt: ReceiptKind; environment: string };
  /** A loja tem conta Asaas: o Pix do balcão sai com QR Code na tela. */
  pixQr: boolean;
  /** Maquininhas integradas (Mercado Pago Point ou Stone) ligadas a este caixa. */
  machines: Machine[];
}

type Tab = 'vender' | 'telefone' | 'caixa' | 'vendas' | 'fiado' | 'totens' | 'config';

export default function PdvPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <Pdv />
    </Suspense>
  );
}

/**
 * PDV de balcão: o caixa abre com o fundo de troco, lança a venda, recebe (dividido, com troco)
 * e imprime o cupom não fiscal ou a NFC-e. No fim do turno, fecha o caixa contando a gaveta.
 */
function Pdv() {
  const tenant = useCurrentTenant();
  const canManage = tenant.role === 'OWNER' || tenant.role === 'MANAGER' || tenant.role === null;
  const [state, setState] = useState<PdvState | null>(null);
  // Atalhos do celular abrem direto na aba (?aba=caixa).
  const wanted = useSearchParams().get('aba');
  const [tab, setTab] = useState<Tab>('vender');
  useEffect(() => {
    if (wanted && ['vender', 'telefone', 'caixa', 'vendas', 'fiado'].includes(wanted)) setTab(wanted as Tab);
  }, [wanted]);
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
    // A loja abre e fecha pelo horário com o PDV ligado o dia todo: o aviso acompanha.
    const timer = setInterval(() => {
      void api<PdvState>('/cardapio/pdv/caixa', { tenant: true }).then(
        ({ storeClosed }) => setState((s) => (s && s.storeClosed !== storeClosed ? { ...s, storeClosed } : s)),
        () => undefined,
      );
    }, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  if (!tenant.activeModules.includes('pdv')) {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo PDV e NFC-e não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-zinc-900 underline underline-offset-4">Voltar ao início</Link>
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
      <PageHeader
        title="Balcão"
        note={
          state.session
            ? `Caixa aberto por ${state.session.openedByName ?? 'alguém da equipe'} às ${new Date(state.session.openedAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })}. ${state.session.summary.salesCount} vendas, ${formatBRL(state.session.summary.salesCents)} até agora.`
            : 'Caixa fechado. Abra o caixa para começar a vender.'
        }
      />
      <Tabs
        items={tabs}
        value={tab}
        label="Seções do balcão"
        onChange={(t) => {
          setTab(t);
          // Ao trocar de aba, busca o caixa de novo (outra pessoa pode ter vendido ou cancelado).
          void load();
        }}
      />
      {state.storeClosed && (
        <Link href="/app/cardapio?aba=loja" className="block rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900 hover:border-red-300">
          <b>A loja está fechada.</b> Nenhum pedido novo entra, nem no balcão nem por telefone. O que já foi pedido pode ser recebido.{' '}
          <span className="underline">Abrir a loja ou ajustar o horário</span>
        </Link>
      )}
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
