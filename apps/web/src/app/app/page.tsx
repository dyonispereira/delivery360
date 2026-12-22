'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CHANNEL_LABELS, MODULES, MODULE_CODES, ORDER_STATUS_LABELS, formatBRL, type OrderStatus, type SalesChannel } from '@delivery360/shared';
import { PageHeader } from '@/components/shell';
import { api } from '@/lib/api';
import { useCurrentTenant } from './tenant-context';
import { DigitalMenuCard } from './digital-menu-card';
import { IfoodSavingsCard } from './ifood-savings-card';
import { storeTz } from '@/lib/timezone';

interface OrderRow {
  id: string;
  number: number;
  status: OrderStatus;
  customerName: string;
  totalCents: number;
  createdAt: string;
  channel?: SalesChannel;
}
interface Campaign {
  id: string;
  title: string;
  subtitle: string | null;
  imageUrl: string;
  label: string | null;
  participating: boolean;
}

const ACTIVE: OrderStatus[] = ['PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY'];
/** O caminho do pedido, na ordem em que ele anda pela loja. */
const STAGES: { status: OrderStatus; label: string; empty: string }[] = [
  { status: 'PAID', label: 'Novos', empty: 'Nada esperando' },
  { status: 'IN_PREPARATION', label: 'Em preparo', empty: 'Fogão livre' },
  { status: 'READY', label: 'Prontos', empty: 'Balcão vazio' },
  { status: 'OUT_FOR_DELIVERY', label: 'Na rua', empty: 'Ninguém na rua' },
];
const LATE_MIN = 30;

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
};

export default function RestaurantHome() {
  const tenant = useCurrentTenant();
  const hasMenu = tenant.activeModules.includes('cardapio');
  const canMoney = tenant.role !== 'STAFF';
  const inactive = MODULE_CODES.filter((m) => !tenant.activeModules.includes(m));
  const services = tenant.activeModules.filter((m) => MODULES[m].service);
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);

  useEffect(() => {
    if (!hasMenu) return;
    const load = () =>
      api<OrderRow[]>('/cardapio/orders', { tenant: true })
        .then(setOrders)
        .catch(() => setOrders([]));
    load();
    api<Campaign[]>('/cardapio/campaigns', { tenant: true })
      .then((c) => setCampaigns(c.filter((x) => x.participating)))
      .catch(() => undefined);
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [hasMenu]);

  const stats = useMemo(() => {
    if (!orders) return null;
    const today = dayKey(new Date());
    const valid = orders.filter((o) => o.status !== 'CANCELLED');
    const todays = valid.filter((o) => dayKey(new Date(o.createdAt)) === today);
    const revenue = todays.reduce((s, o) => s + o.totalCents, 0);
    const week = Array.from({ length: 7 }, (_, k) => {
      const d = new Date();
      d.setDate(d.getDate() - (6 - k));
      const key = dayKey(d);
      const list = valid.filter((o) => dayKey(new Date(o.createdAt)) === key);
      return { label: d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''), cents: list.reduce((s, o) => s + o.totalCents, 0), count: list.length };
    });
    return {
      count: todays.length,
      revenue,
      ticket: todays.length ? Math.round(revenue / todays.length) : 0,
      live: orders.filter((o) => ACTIVE.includes(o.status)).length,
      stages: STAGES.map((st) => {
        const list = orders.filter((o) => o.status === st.status);
        const oldest = list.reduce((m, o) => Math.max(m, Math.floor((Date.now() - new Date(o.createdAt).getTime()) / 60_000)), 0);
        return { ...st, count: list.length, oldest };
      }),
      week,
      max: Math.max(1, ...week.map((w) => w.cents)),
      recent: orders.slice(0, 6),
    };
  }, [orders]);

  const inactiveNames = inactive.map((m) => MODULES[m].name).join(', ');

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <PageHeader title={tenant.name} note={`${greeting()}. ${stats ? (stats.live ? `${stats.live} ${stats.live === 1 ? 'pedido em andamento' : 'pedidos em andamento'}.` : 'Nenhum pedido em andamento.') : ''}`}>
        {hasMenu && <DigitalMenuCard key={tenant.id} />}
      </PageHeader>

      {hasMenu && (
        <section aria-label="Pedidos em andamento">
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-200 lg:grid-cols-4">
            {(stats?.stages ?? STAGES.map((st) => ({ ...st, count: 0, oldest: 0 }))).map((st) => {
              const call = st.status === 'PAID' && st.count > 0;
              const late = st.count > 0 && st.oldest >= LATE_MIN;
              return (
                <Link key={st.status} href={st.status === 'OUT_FOR_DELIVERY' && tenant.activeModules.includes('entregas') ? '/app/motoboy' : '/app/pedidos'} className={`group p-4 transition-colors sm:p-5 ${call ? 'bg-[var(--brand)] text-white hover:bg-orange-700' : 'bg-white hover:bg-zinc-50'}`}>
                  <span className={`text-sm font-medium ${call ? 'text-white' : 'text-zinc-600'}`}>{st.label}</span>
                  <span className={`num block text-5xl leading-none sm:text-6xl ${stats ? '' : 'opacity-20'} mt-2`}>{stats ? st.count : '0'}</span>
                  <span className={`mt-3 block text-sm ${call ? 'text-white' : late ? 'font-semibold text-red-700' : 'text-zinc-500'}`}>
                    {st.count ? `O mais antigo tem ${st.oldest} min` : st.empty}
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {hasMenu && stats && (
        <div className="grid items-start gap-6 lg:grid-cols-[1.55fr_1fr]">
          <div className="space-y-6">
            {canMoney && (
              <section className="card">
                <div className="flex flex-wrap gap-x-10 gap-y-4">
                  <div>
                    <h2 className="text-sm font-medium text-zinc-600">Vendido hoje</h2>
                    <p className="figure text-4xl">{formatBRL(stats.revenue)}</p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-zinc-600">Pedidos</p>
                    <p className="figure mt-1.5 text-2xl">{stats.count}</p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-zinc-600">Ticket médio</p>
                    <p className="figure mt-1.5 text-2xl">{formatBRL(stats.ticket)}</p>
                  </div>
                </div>
                <div className="mt-6 flex items-baseline justify-between border-t border-zinc-200 pt-4">
                  <h3 className="text-sm font-semibold">Últimos sete dias</h3>
                  <span className="text-sm text-zinc-600">{formatBRL(stats.week.reduce((s, w) => s + w.cents, 0))} no total</span>
                </div>
                <div className="mt-4 flex h-44 items-end gap-2 sm:gap-4">
                  {stats.week.map((w, k) => (
                    <div key={k} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5" title={`${formatBRL(w.cents)}, ${w.count} pedidos`}>
                      <span className={`text-xs tabular-nums [font-stretch:88%] ${k === 6 ? 'font-semibold text-zinc-900' : 'text-zinc-500'}`}>{Math.round(w.cents / 100).toLocaleString('pt-BR')}</span>
                      <div className={`w-full max-w-16 rounded-t-[4px] ${k === 6 ? 'bg-zinc-900' : 'bg-zinc-300'}`} style={{ height: `${Math.max(1.5, (w.cents / stats.max) * 76)}%` }} />
                      <span className={`text-xs ${k === 6 ? 'font-semibold text-zinc-900' : 'text-zinc-500'}`}>{k === 6 ? 'hoje' : w.label}</span>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-xs text-zinc-500">Em reais, pelo valor que o cliente pagou. Loja e apps, sem os cancelados.</p>
              </section>
            )}
            {(tenant.role === 'OWNER' || tenant.role === 'MANAGER') && <IfoodSavingsCard />}
          </div>

          <div className="space-y-6">
            <section className="card">
              <div className="flex items-baseline justify-between">
                <h2 className="font-semibold">Últimos pedidos</h2>
                <Link href="/app/pedidos" className="text-sm font-medium underline underline-offset-4">Ver todos</Link>
              </div>
              {stats.recent.length === 0 ? (
                <p className="mt-4 text-sm text-zinc-600">Os pedidos aparecem aqui assim que chegarem. Divulgue o link do seu cardápio para receber o primeiro.</p>
              ) : (
                <ul className="mt-2 divide-y divide-zinc-200">
                  {stats.recent.map((o) => (
                    <li key={o.id} className="flex items-center gap-4 py-3">
                      <span className="num w-10 text-xl">{o.number}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{o.customerName}</div>
                        <div className="text-xs text-zinc-500">
                          {new Date(o.createdAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })}
                          {o.channel && o.channel !== 'LOJA' ? ` pelo ${CHANNEL_LABELS[o.channel]}` : ''}
                        </div>
                      </div>
                      <div className="text-right">
                        {canMoney && <div className="text-sm font-semibold tabular-nums">{formatBRL(o.totalCents)}</div>}
                        <div className={`text-xs ${o.status === 'PAID' ? 'font-semibold text-[var(--brand)]' : 'text-zinc-500'}`}>{ORDER_STATUS_LABELS[o.status]}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {campaigns.length > 0 && (
              <section className="card">
                <div className="flex items-baseline justify-between">
                  <h2 className="font-semibold">Campanhas ativas na sua loja</h2>
                  <Link href="/app/cardapio?aba=cupons" className="text-sm font-medium underline underline-offset-4">Ver</Link>
                </div>
                <ul className="mt-2 space-y-2 text-sm">
                  {campaigns.slice(0, 3).map((c) => (
                    <li key={c.id}>
                      <span className="font-medium">{c.title}</span>
                      {c.subtitle && <span className="block text-zinc-600">{c.subtitle}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>
      )}

      {(services.length > 0 || inactive.length > 0) && (
        <p className="border-t border-zinc-300 pt-4 text-sm text-zinc-600">
          {services.length > 0 && <>Nossa equipe cuida de: {services.map((m) => MODULES[m].name).join(', ')}. </>}
          {inactive.length > 0 && <>Fora do seu plano: {inactiveNames}. Para ativar, fale com o seu gestor de conta.</>}
        </p>
      )}
    </div>
  );
}
