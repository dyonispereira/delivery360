'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CHANNEL_LABELS, MODULES, MODULE_CODES, ORDER_STATUS_LABELS, formatBRL, isStoreBoss, type OrderStatus, type SalesChannel, waitLabel } from '@delivery360/shared';
import { Icon, type IconName } from '@/components/icons';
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
const STAGES: { status: OrderStatus; label: string; empty: string; icon: IconName }[] = [
  { status: 'PAID', label: 'Novos', empty: 'Nada esperando', icon: 'bell' },
  { status: 'IN_PREPARATION', label: 'Em preparo', empty: 'Fogão livre', icon: 'flame' },
  { status: 'READY', label: 'Prontos', empty: 'Balcão vazio', icon: 'check' },
  { status: 'OUT_FOR_DELIVERY', label: 'Na rua', empty: 'Ninguém na rua', icon: 'bike' },
];
const LATE_MIN = 30;

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
/** Hora do pedido; se não for de hoje (no fuso da loja), mostra também o dia. */
const orderTime = (iso: string) => {
  const day = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit' });
  const at = new Date(iso);
  const time = at.toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' });
  return day(at) === day(new Date()) ? time : `${day(at)} às ${time}`;
};
const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
};

export default function RestaurantHome() {
  const tenant = useCurrentTenant();
  const hasMenu = tenant.activeModules.includes('cardapio');
  const canMoney = isStoreBoss(tenant.role);
  const inactive = MODULE_CODES.filter((m) => !tenant.activeModules.includes(m));
  const services = tenant.activeModules.filter((m) => MODULES[m].service);
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  // Semana somada no servidor: a lista de pedidos traz só os 100 mais novos.
  const [weekDays, setWeekDays] = useState<{ day: string; cents: number; count: number }[] | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);

  useEffect(() => {
    if (!hasMenu) return;
    const load = () => {
      api<OrderRow[]>('/cardapio/orders', { tenant: true })
        .then(setOrders)
        .catch(() => setOrders([]));
      api<{ days: { day: string; cents: number; count: number }[] }>('/cardapio/orders/semana', { tenant: true })
        .then((r) => setWeekDays(r.days))
        .catch(() => setWeekDays(null));
    };
    load();
    api<Campaign[]>('/cardapio/campaigns', { tenant: true })
      .then((c) => setCampaigns(c.filter((x) => x.participating)))
      .catch(() => undefined);
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [hasMenu]);

  const stats = useMemo(() => {
    if (!orders) return null;
    const weekday = (day: string) =>
      new Date(`${day}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
    let week: { label: string; cents: number; count: number }[];
    if (weekDays) {
      week = weekDays.map((d) => ({ label: weekday(d.day), cents: d.cents, count: d.count }));
    } else {
      // Sem o resumo do servidor: conta pela lista (só os 100 pedidos mais novos).
      const valid = orders.filter((o) => o.status !== 'CANCELLED');
      week = Array.from({ length: 7 }, (_, k) => {
        const d = new Date();
        d.setDate(d.getDate() - (6 - k));
        const key = dayKey(d);
        const list = valid.filter((o) => dayKey(new Date(o.createdAt)) === key);
        return { label: d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''), cents: list.reduce((s, o) => s + o.totalCents, 0), count: list.length };
      });
    }
    const today = week[6];
    const revenue = today.cents;
    return {
      count: today.count,
      revenue,
      ticket: today.count ? Math.round(revenue / today.count) : 0,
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
  }, [orders, weekDays]);

  const inactiveNames = inactive.map((m) => MODULES[m].name).join(', ');

  const week = stats?.week.reduce((s, w) => s + w.cents, 0) ?? 0;

  return (
    <div className="space-y-3">
      <PageHeader title={tenant.name} note={`${greeting()}. ${stats ? (stats.live ? `${stats.live} ${stats.live === 1 ? 'pedido em andamento' : 'pedidos em andamento'}.` : 'Nenhum pedido em andamento.') : ''}`}>
        {hasMenu && <DigitalMenuCard key={tenant.id} />}
      </PageHeader>

      {hasMenu && (
        <div className={`grid gap-3 ${canMoney ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1.9fr)]' : ''}`}>
          {canMoney && (
            <section className="relative overflow-hidden rounded-2xl bg-[image:var(--grad-ember)] p-4 text-white shadow-[0_18px_34px_-20px_rgb(207_31_40/0.9)]">
              <div aria-hidden className="pointer-events-none absolute -right-10 -top-16 h-44 w-44 rounded-full bg-amber-400/35 blur-3xl" />
              <h2 className="relative text-sm font-medium">Vendido hoje</h2>
              <p key={stats?.revenue} className="figure relative animate-rise text-4xl leading-tight">{stats ? formatBRL(stats.revenue) : 'R$ …'}</p>
              <p className="relative mt-1 text-sm">
                <b className="tabular-nums">{stats?.count ?? 0}</b> {stats?.count === 1 ? 'pedido' : 'pedidos'}, ticket médio de <b className="tabular-nums">{formatBRL(stats?.ticket ?? 0)}</b>
              </p>
            </section>
          )}
          <section aria-label="Pedidos em andamento" className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {(stats?.stages ?? STAGES.map((st) => ({ ...st, count: 0, oldest: 0 }))).map((st) => {
              const call = st.status === 'PAID' && st.count > 0;
              const done = st.status === 'READY' && st.count > 0;
              const late = st.count > 0 && st.oldest >= LATE_MIN;
              return (
                <Link key={st.status} href={st.status === 'OUT_FOR_DELIVERY' && tenant.activeModules.includes('entregas') ? '/app/motoboy' : '/app/pedidos'} className={`group flex flex-col rounded-2xl border p-3.5 shadow-soft transition hover:-translate-y-0.5 hover:shadow-lift active:scale-[0.98] ${call ? 'border-orange-300 bg-orange-50' : done ? 'border-emerald-200 bg-emerald-50' : 'border-zinc-200/70 bg-white'}`}>
                  <span className="flex items-center justify-between gap-2 text-sm font-medium text-zinc-600">
                    {st.label}
                    <Icon name={st.icon} className={`h-5 w-5 transition ease-spring group-hover:scale-125 ${call ? 'text-[var(--brand)]' : done ? 'text-emerald-600' : 'text-zinc-400'}`} />
                  </span>
                  <span key={st.count} className={`num pulse-ok block w-fit origin-left text-4xl leading-tight ${call ? 'text-[var(--brand)]' : done ? 'text-emerald-700' : ''} ${stats ? '' : 'opacity-20'}`}>{stats ? st.count : '0'}</span>
                  <span className={`text-xs ${late ? 'font-semibold text-red-700' : 'text-zinc-500'}`}>{st.count ? `Mais antigo: ${waitLabel(st.oldest)}` : st.empty}</span>
                </Link>
              );
            })}
          </section>
        </div>
      )}

      {hasMenu && stats && (
        <div className={`grid gap-3 md:grid-cols-2 ${canMoney ? 'xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,0.95fr)]' : ''}`}>
          {canMoney && (
            <section className="card flex flex-col">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="font-semibold">Últimos sete dias</h2>
                <span className="figure text-lg text-[var(--brand)]">{formatBRL(week)}</span>
              </div>
              <div className="mt-3 flex h-48 items-end gap-2 xl:h-auto xl:min-h-48 xl:flex-1">
                {stats.week.map((w, k) => (
                  <div key={k} className="group flex h-full flex-1 flex-col items-center justify-end gap-1" title={`${formatBRL(w.cents)}, ${w.count} pedidos`}>
                    <span className={`text-xs tabular-nums ${k === 6 ? 'font-semibold text-zinc-900' : 'text-zinc-500'}`}>{Math.round(w.cents / 100).toLocaleString('pt-BR')}</span>
                    <div className={`w-full origin-bottom rounded-lg transition-[height,background-color] duration-[380ms] ease-fluid ${k === 6 ? 'bg-orange-500' : 'bg-orange-200 group-hover:bg-orange-300'}`} style={{ height: `${Math.max(3, (w.cents / stats.max) * 76)}%` }} />
                    <span className={`text-xs ${k === 6 ? 'font-semibold text-zinc-900' : 'text-zinc-500'}`}>{k === 6 ? 'hoje' : w.label}</span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-zinc-500">Em reais, pelo valor pago. Sem os cancelados.</p>
            </section>
          )}
          <section className="card">
            <div className="flex items-baseline justify-between">
              <h2 className="font-semibold">Últimos pedidos</h2>
              <Link href="/app/pedidos" className="text-sm font-semibold text-[var(--brand)] underline-offset-4 hover:underline">Ver todos</Link>
            </div>
            {stats.recent.length === 0 ? (
              <p className="mt-2 text-sm text-zinc-600">Os pedidos aparecem aqui assim que chegarem. Divulgue o link do seu cardápio para receber o primeiro.</p>
            ) : (
              <ul className="mt-1 divide-y divide-zinc-100">
                {stats.recent.map((o) => (
                  <li key={o.id} className="flex items-center gap-3 py-1.5">
                    <span className="num w-9 text-base">{o.number}</span>
                    <div className="min-w-0 flex-1 leading-tight">
                      <div className="truncate text-sm font-medium">{o.customerName}</div>
                      <div className="text-xs text-zinc-500">
                        {orderTime(o.createdAt)}
                        {o.channel && o.channel !== 'LOJA' ? ` pelo ${CHANNEL_LABELS[o.channel]}` : ''}
                      </div>
                    </div>
                    <div className="text-right leading-tight">
                      {canMoney && <div className="text-sm font-semibold tabular-nums">{formatBRL(o.totalCents)}</div>}
                      <div className={`text-xs ${o.status === 'PAID' ? 'font-semibold text-[var(--brand)]' : o.status === 'READY' || o.status === 'COMPLETED' ? 'font-medium text-emerald-700' : 'text-zinc-500'}`}>{ORDER_STATUS_LABELS[o.status]}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <div className="space-y-3 md:max-xl:col-span-2">
            {(tenant.role === 'OWNER' || tenant.role === 'MANAGER') && <IfoodSavingsCard />}
            {campaigns.length > 0 && (
              <section className="card">
                <div className="flex items-baseline justify-between">
                  <h2 className="font-semibold">Campanhas na sua loja</h2>
                  <Link href="/app/cardapio?aba=cupons" className="text-sm font-semibold text-[var(--brand)] underline-offset-4 hover:underline">Ver</Link>
                </div>
                <ul className="mt-1.5 space-y-1.5 text-sm">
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
        <p className="px-1 text-xs text-zinc-500">
          {services.length > 0 && <>Nossa equipe cuida de: {services.map((m) => MODULES[m].name).join(', ')}. </>}
          {inactive.length > 0 && <>Fora do seu plano: {inactiveNames}. Para ativar, fale com o seu gestor de conta.</>}
        </p>
      )}
    </div>
  );
}
