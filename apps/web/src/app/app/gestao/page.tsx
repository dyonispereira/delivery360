'use client';

import { PageHeader, SectionNav } from '@/components/shell';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatBRL } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useCurrentTenant } from '../tenant-context';
import { Accounts } from './accounts';
import { Dre } from './dre';
import { Entries } from './entries';
import { Gerente } from './gerente';
import { Margin } from './margin';
import { Indicadores } from './indicadores';
import { Channels } from './channels';
import { Pessoas } from './pessoas';
import { Promocoes, type LossResult } from './promocoes';
import { Settings } from './settings';
import { monthEnd, monthLabel, monthStart } from './shared';

type Tab = 'resumo' | 'indicadores' | 'pagar' | 'receber' | 'dre' | 'canais' | 'margem' | 'promocoes' | 'gerente' | 'pessoas' | 'contas' | 'impostos';
const GROUPS: { title: string; items: { id: Tab; label: string }[] }[] = [
  {
    title: 'Resultado',
    items: [
      { id: 'resumo', label: 'Resumo' },
      { id: 'indicadores', label: 'Indicadores' },
      { id: 'dre', label: 'DRE (resultado)' },
      { id: 'gerente', label: 'Gerente de lucro' },
    ],
  },
  {
    title: 'Contas',
    items: [
      { id: 'pagar', label: 'Contas a pagar' },
      { id: 'receber', label: 'Contas a receber' },
    ],
  },
  {
    title: 'Vendas e preços',
    items: [
      { id: 'canais', label: 'Canais de venda' },
      { id: 'margem', label: 'Margem dos produtos' },
      { id: 'promocoes', label: 'Promoções e prejuízo' },
    ],
  },
  { title: 'Equipe', items: [{ id: 'pessoas', label: 'Pessoas e folha' }] },
  {
    title: 'Configurar',
    items: [
      { id: 'contas', label: 'Plano de contas' },
      { id: 'impostos', label: 'Impostos e taxas' },
    ],
  },
];
const TABS = GROUPS.flatMap((g) => g.items);

interface Bucket {
  count: number;
  cents: number;
}
interface Summary {
  today: string;
  payable: { overdue: Bucket; today: Bucket; next7: Bucket; total: Bucket };
  receivable: { overdue: Bucket; today: Bucket; next7: Bucket; total: Bucket };
  month: { from: string; grossCents: number; netProfitCents: number; cashInCents: number; cashOutCents: number; orders: { count: number; ticketCents: number } };
}

export default function GestaoPage() {
  const tenant = useCurrentTenant();
  const [tab, setTab] = useState<Tab>('resumo');

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('aba') as Tab | null;
    if (t && TABS.some((x) => x.id === t)) setTab(t);
  }, []);
  const go = (t: Tab) => {
    setTab(t);
    window.history.replaceState(null, '', `?aba=${t}`);
  };

  if (!tenant.activeModules.includes('gestao')) {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo Gestão não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-zinc-900 underline underline-offset-4">Voltar ao início</Link>
      </div>
    );
  }
  if (tenant.role === 'STAFF') return <ErrorBox message="O financeiro é visto só pelo dono e pelo gerente." />;

  return (
    <div className="space-y-5">
      <PageHeader title="Gestão" />
      <SectionNav groups={GROUPS} value={tab} onChange={go} label="Seções da gestão">
      {tab === 'resumo' && <Resumo go={go} />}
      {tab === 'indicadores' && <Indicadores />}
      {tab === 'pagar' && <Entries type="PAYABLE" />}
      {tab === 'receber' && <Entries type="RECEIVABLE" />}
      {tab === 'dre' && <Dre />}
      {tab === 'canais' && <Channels />}
      {tab === 'margem' && <Margin />}
      {tab === 'promocoes' && <Promocoes />}
      {tab === 'gerente' && <Gerente />}
      {tab === 'pessoas' && <Pessoas />}
      {tab === 'contas' && <Accounts />}
      {tab === 'impostos' && <Settings />}
      </SectionNav>
    </div>
  );
}

function Resumo({ go }: { go: (t: Tab) => void }) {
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loss, setLoss] = useState<LossResult | null>(null);
  const load = useCallback(() => api<Summary>('/gestao/summary', { tenant: true }).then(setS).catch((e) => setError(e.message)), []);
  useEffect(() => {
    void load();
    // Alerta de prejuízo do mês (promoção dos apps abaixo do custo). Se falhar, o resumo segue sem o aviso.
    const m = monthStart();
    api<LossResult>(`/gestao/prejuizo?from=${m}&to=${monthEnd(m)}`, { tenant: true }).then(setLoss).catch(() => undefined);
  }, [load]);
  if (!s) return error ? <ErrorBox message={error} /> : <Spinner />;

  const m = s.month;
  const profit = m.netProfitCents;
  return (
    <div className="space-y-5">
      {loss && loss.totalLossCents < 0 && (
        <button
          onClick={() => go('promocoes')}
          className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-left text-red-900 hover:border-red-300"
        >
          <span className="font-semibold">Atenção: {formatBRL(-loss.totalLossCents)} perdidos este mês com vendas abaixo do custo</span>
          <span className="text-sm">{loss.channels.map((c) => `${c.label} ${formatBRL(-c.lossCents)}`).join(' · ')}</span>
          <span className="ml-auto text-sm underline">Ver o que vendeu com prejuízo</span>
        </button>
      )}
      <section className="grid gap-px overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-200 sm:grid-cols-2 2xl:grid-cols-4">
        <Kpi
          label={`Receita bruta em ${monthLabel(m.from).toLowerCase()}`}
          value={formatBRL(m.grossCents)}
          hint={`Preço de tabela, antes dos descontos (eles saem na DRE). ${m.orders.count} pedidos entregues · ticket médio ${formatBRL(m.orders.ticketCents)} pelo valor pago, com entrega`}
        />
        <Kpi
          label="Resultado do mês até hoje"
          value={formatBRL(profit)}
          tone={profit < 0 ? 'text-red-600' : 'text-emerald-700'}
          hint={profit < 0 ? 'Prejuízo: veja a DRE' : 'Lucro líquido pela DRE'}
          onClick={() => go('dre')}
        />
        <Kpi label="Entrou no caixa no mês" value={formatBRL(m.cashInCents)} tone="text-emerald-700" hint="Recebimentos com baixa" />
        <Kpi label="Saiu do caixa no mês" value={formatBRL(m.cashOutCents)} tone="text-red-600" hint={`Saldo do mês: ${formatBRL(m.cashInCents - m.cashOutCents)}`} />
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <DueCard title="Contas a pagar" data={s.payable} onOpen={() => go('pagar')} danger />
        <DueCard title="Contas a receber" data={s.receivable} onOpen={() => go('receber')} />
      </section>

      <p className="text-xs text-zinc-500">
        Vendas da loja online, custo dos motoboys, devoluções e gorjetas entram aqui sozinhos. Aluguel, fornecedores, salários e outras contas você lança em
        Contas a pagar.
      </p>
    </div>
  );
}

function Kpi({ label, value, hint, tone = '', onClick }: { label: string; value: string; hint?: string; tone?: string; onClick?: () => void }) {
  const body = (
    <>
      <span className="block text-sm text-zinc-600 first-letter:uppercase">{label}</span>
      <span className={`figure block text-2xl font-bold ${tone}`}>{value}</span>
      {hint && <span className="mt-1 block text-xs text-zinc-500">{hint}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="bg-white p-4 text-left hover:bg-zinc-50" onClick={onClick}>{body}</button>
  ) : (
    <div className="bg-white p-4">{body}</div>
  );
}

function DueCard({ title, data, onOpen, danger }: { title: string; data: Summary['payable']; onOpen: () => void; danger?: boolean }) {
  const row = (label: string, b: Bucket, tone = '') => (
    <div className="flex items-center justify-between py-1.5">
      <span className={tone}>{label}</span>
      <span className={`font-medium ${tone}`}>
        {formatBRL(b.cents)} <span className="text-xs font-normal text-zinc-500">({b.count})</span>
      </span>
    </div>
  );
  return (
    <section className="card">
      <header className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">{title}</h2>
        <button className="text-sm text-zinc-900 underline underline-offset-4" onClick={onOpen}>Ver todas</button>
      </header>
      <div className="divide-y divide-zinc-100 text-sm">
        {row('Vencidas', data.overdue, data.overdue.count ? (danger ? 'text-red-600' : 'text-amber-700') : '')}
        {row('Vencem hoje', data.today, data.today.count ? 'text-amber-700' : '')}
        {row('Próximos 7 dias', data.next7)}
        {row('Total em aberto', data.total, 'font-semibold')}
      </div>
    </section>
  );
}
