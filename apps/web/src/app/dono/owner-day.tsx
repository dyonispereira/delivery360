'use client';

import { ThemeButton } from '@/components/theme';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatBRL, ORDER_STATUS_LABELS, waitLabel, type MeTenant, type OrderStatus, type OwnerAlertLevel, type OwnerSummary } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { api, ApiError } from '@/lib/api';
import { setStoreTz, storeTz } from '@/lib/timezone';
import { InstallCourier } from '../entregador/install-courier';
import { AskProfit } from './ask-profit';
import { MenuSwitch } from './menu-switch';

type Tab = 'hoje' | 'pedidos' | 'alertas' | 'perguntar';
const HIDE_KEY = 'd360.dono.esconder';
const REFRESH_MS = 45_000;

const LEVEL: Record<OwnerAlertLevel, { label: string; bar: string; chip: string }> = {
  URGENTE: { label: 'Urgente', bar: 'border-l-red-500', chip: 'bg-red-50 text-red-700' },
  ATENCAO: { label: 'Atenção', bar: 'border-l-amber-400', chip: 'bg-amber-50 text-amber-800' },
  INFO: { label: 'Para saber', bar: 'border-l-zinc-300', chip: 'bg-zinc-100 text-zinc-600' },
};
const STATUS_TONE: Partial<Record<OrderStatus, string>> = {
  PAID: 'bg-amber-100 text-amber-800',
  IN_PREPARATION: 'bg-orange-100 text-orange-800',
  READY: 'bg-emerald-100 text-emerald-800',
  OUT_FOR_DELIVERY: 'bg-sky-100 text-sky-800',
};
const pct = (v: number) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
const LAST_WEEK = ['no domingo passado', 'na segunda passada', 'na terça passada', 'na quarta passada', 'na quinta passada', 'na sexta passada', 'no sábado passado'];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** O dia da loja: Hoje, Pedidos, Alertas e Perguntar. Atualiza sozinho com o app aberto. */
export function OwnerDay({ store, stores, userName, onStore, onLeave }: {
  store: MeTenant;
  stores: MeTenant[];
  userName: string;
  onStore: (id: string) => void;
  onLeave: () => void;
}) {
  const [data, setData] = useState<OwnerSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>('hoje');
  const [hidden, setHidden] = useState(false);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      setData(await api<OwnerSummary>('/dono/resumo', { tenant: store.id }));
      setUpdatedAt(new Date());
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 0 ? 'Sem conexão. Tentando de novo…' : e instanceof Error ? e.message : 'Não foi possível atualizar.');
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [store.id]);

  useEffect(() => {
    try {
      setHidden(localStorage.getItem(HIDE_KEY) === '1');
    } catch { /* sem armazenamento: começa mostrando */ }
    // As horas saem no fuso da loja (o painel faz o mesmo ao abrir).
    api<{ timezone: string }>('/tenant/context', { tenant: store.id }).then((t) => setStoreTz(t.timezone)).catch(() => undefined);
    void load();
    const visible = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = setInterval(visible, REFRESH_MS);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', visible);
    };
  }, [load, store.id]);

  function toggleHidden() {
    const next = !hidden;
    setHidden(next);
    try {
      localStorage.setItem(HIDE_KEY, next ? '1' : '0');
    } catch { /* vale só até fechar */ }
  }

  function go(next: Tab) {
    setTab(next);
    window.scrollTo({ top: 0 });
  }

  const money = (cents: number) => (hidden ? 'R$ ••••' : formatBRL(cents));
  const urgent = data?.alerts.filter((a) => a.level === 'URGENTE').length ?? 0;
  const tabs: { id: Tab; label: string; icon: IconName; badge?: number }[] = [
    { id: 'hoje', label: 'Hoje', icon: 'home' },
    { id: 'pedidos', label: 'Pedidos', icon: 'orders', badge: data?.openOrders.length },
    { id: 'alertas', label: 'Alertas', icon: 'bell', badge: data?.alerts.length },
    ...(data?.store.hasGestao ? [{ id: 'perguntar' as Tab, label: 'Perguntar', icon: 'chat' as IconName }] : []),
  ];

  return (
    <div className="mx-auto min-h-dvh max-w-lg bg-[var(--page)] pb-[calc(5.5rem+env(safe-area-inset-bottom))]">
      <header className="on-dark bg-[image:var(--grad-night)] px-4 pb-5 pt-[calc(1rem+env(safe-area-inset-top))] text-white">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            {stores.length > 1 ? (
              <select
                aria-label="Loja"
                className="w-full max-w-[16rem] truncate rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-base font-bold text-white outline-none [&>option]:text-zinc-900"
                value={store.id}
                onChange={(e) => onStore(e.target.value)}
              >
                {stores.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            ) : (
              <h1 className="truncate text-xl font-bold tracking-tight">{store.name}</h1>
            )}
          </div>
          <button className="rounded-xl bg-white/10 px-3 py-2.5 text-xs font-semibold" onClick={toggleHidden} aria-pressed={hidden}>
            {hidden ? 'Mostrar' : 'Esconder'}<span className="max-[430px]:sr-only"> valores</span>
          </button>
          <ThemeButton className="bg-white/10" />
        </div>

        {tab === 'hoje' && data && <DayNumbers data={data} money={money} hidden={hidden} />}
        {tab !== 'hoje' && <h2 className="mt-4 text-2xl font-bold tracking-tight">{tabs.find((t) => t.id === tab)?.label}</h2>}
        <button className="mt-3 flex items-center gap-1.5 text-xs text-zinc-300" onClick={() => void load()} disabled={loading}>
          <Icon name="history" className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {updatedAt
            ? `Atualizado às ${updatedAt.toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })}`
            : 'Carregando…'}
        </button>
      </header>

      <main className="space-y-4 p-4">
        <ErrorBox message={error} />
        {!data && !error && [1, 2, 3].map((k) => <div key={k} className="card h-28 animate-pulse bg-zinc-100/70" />)}

        {data && tab === 'hoje' && (
          <>
            {data.alerts.length > 0 && (
              <button
                onClick={() => go('alertas')}
                className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left ${urgent ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}
              >
                <Icon name="bell" className="h-5 w-5 shrink-0" />
                <span className="min-w-0 flex-1">
                  <b className="line-clamp-2 text-sm">{data.alerts[0].title}</b>
                  <span className="text-xs">{data.alerts.length > 1 ? `e mais ${plural(data.alerts.length - 1, 'alerta', 'alertas')}` : 'Toque para ver'}</span>
                </span>
                <Icon name="chevronRight" className="h-4 w-4 shrink-0" />
              </button>
            )}
            {data.store.hasMenu && <MenuSwitch tenantId={store.id} />}
            <Week week={data.week} money={money} />
            <Ranking title="De onde vieram" empty="Nenhuma venda hoje ainda." rows={data.channels.map((c) => ({ label: c.label, note: plural(c.orders, 'pedido', 'pedidos'), cents: c.cents }))} money={money} />
            <Ranking title="Mais vendidos hoje" empty="Nenhum prato vendido hoje ainda." rows={data.topProducts.map((p) => ({ label: p.name, note: `${p.quantity} un.`, cents: p.cents }))} money={money} />
            <InstallCourier sw="/dono/sw.js" />
            <div className="space-y-2 pt-2 text-center">
              <a href="/app" className="btn-ghost w-full py-3">Abrir o painel completo</a>
              <button className="px-4 py-2 text-sm text-zinc-500" onClick={onLeave}>Sair da conta de {userName.split(' ')[0]}</button>
            </div>
          </>
        )}

        {data && tab === 'pedidos' && <OpenOrders data={data} money={money} />}
        {data && tab === 'alertas' && <Alerts data={data} />}
        {data && tab === 'perguntar' && <AskProfit tenantId={store.id} />}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-20 mx-auto flex max-w-lg border-t border-zinc-200 bg-white pb-[env(safe-area-inset-bottom)]">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => go(t.id)}
            aria-current={tab === t.id ? 'page' : undefined}
            className={`flex flex-1 flex-col items-center gap-1 py-2.5 text-xs font-semibold ${tab === t.id ? 'text-orange-700' : 'text-zinc-500'}`}
          >
            <span className="relative">
              <Icon name={t.icon} className="h-6 w-6" />
              {!!t.badge && (
                <span className={`absolute -right-3 -top-1.5 min-w-[1.15rem] rounded-full px-1 text-center text-[11px] font-bold leading-[1.15rem] text-white ${t.id === 'alertas' && urgent ? 'bg-red-600' : 'bg-zinc-800'}`}>
                  {t.badge}
                </span>
              )}
            </span>
            {t.label}
          </button>
        ))}
      </nav>
    </div>
  );
}

function DayNumbers({ data, money, hidden }: { data: OwnerSummary; money: (c: number) => string; hidden: boolean }) {
  const { sales, profit } = data;
  const up = (sales.changeBps ?? 0) >= 0;
  return (
    <div className="mt-5 space-y-4">
      <div>
        <p className="text-sm text-zinc-300">Vendido hoje</p>
        <p className="text-4xl font-bold tracking-tight" data-testid="dono-vendas">{money(sales.cents)}</p>
        <p className="mt-1 text-sm text-zinc-300">
          {plural(sales.orders, 'pedido', 'pedidos')}{sales.orders > 0 && ` · ticket ${money(sales.ticketCents)}`}
        </p>
        {sales.changeBps !== null && !hidden && (
          <p className="mt-0.5 text-sm">
            <b className={up ? 'text-emerald-300' : 'text-red-300'}>{up ? '▲' : '▼'} {pct(Math.abs(sales.changeBps) / 100)}</b>{' '}
            <span className="text-zinc-300">{up ? 'a mais' : 'a menos'} que {LAST_WEEK[new Date(`${data.today}T12:00:00Z`).getUTCDay()]} até esta hora</span>
          </p>
        )}
      </div>
      <div className="rounded-2xl bg-white/10 px-4 py-3" data-testid="dono-lucro">
        {profit ? (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm text-zinc-200">Lucro dos pratos hoje</span>
              <b className={`text-xl font-bold ${profit.cents < 0 ? 'text-red-300' : 'text-white'}`}>{money(profit.cents)}</b>
            </div>
            <p className="mt-1 text-xs text-zinc-300">
              {profit.orders
                ? `${plural(profit.orders, 'pedido concluído', 'pedidos concluídos')}${profit.marginPct !== null && !hidden ? ` · margem ${pct(profit.marginPct)}` : ''}`
                : 'Entra quando o pedido é concluído'}
              {' · '}ontem {money(profit.yesterdayCents)}
            </p>
            <p className="mt-1 text-xs text-zinc-300">Já sem ingredientes e taxas. Não desconta aluguel nem salários.</p>
          </>
        ) : (
          <p className="text-sm text-zinc-200">O lucro do dia faz parte do módulo Gestão. Fale com a Restora360 para ativar.</p>
        )}
      </div>
    </div>
  );
}

function Week({ week, money }: { week: OwnerSummary['week']; money: (c: number) => string }) {
  const [picked, setPicked] = useState(week.length - 1);
  const max = Math.max(1, ...week.map((d) => d.cents));
  const day = week[picked];
  const total = week.reduce((t, d) => t + d.cents, 0);
  return (
    <section className="card p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-bold">Últimos 7 dias</h2>
        <span className="text-sm font-bold">{money(total)}</span>
      </div>
      <p className="text-sm text-zinc-600" aria-live="polite">
        {picked === week.length - 1 ? 'Hoje' : `${weekday(day.day)} ${day.day.slice(8, 10)}/${day.day.slice(5, 7)}`}: {money(day.cents)} em {plural(day.orders, 'pedido', 'pedidos')}
      </p>
      <div className="mt-3 flex h-28 items-end gap-2">
        {week.map((d, i) => (
          <button key={d.day} onClick={() => setPicked(i)} aria-pressed={picked === i} aria-label={`${weekday(d.day)}: ${money(d.cents)}`} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5">
            <span className={`w-full rounded-t-lg ${picked === i ? 'bg-[image:var(--grad-ember)]' : 'bg-orange-200'}`} style={{ height: `${Math.max(3, (d.cents / max) * 100)}%` }} />
            <span className={`text-xs ${picked === i ? 'font-bold text-zinc-900' : 'text-zinc-500'}`}>{i === week.length - 1 ? 'hoje' : weekday(d.day)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Ranking({ title, rows, empty, money }: { title: string; rows: { label: string; note: string; cents: number }[]; empty: string; money: (c: number) => string }) {
  return (
    <section className="card p-4">
      <h2 className="font-bold">{title}</h2>
      {!rows.length && <p className="mt-1 text-sm text-zinc-500">{empty}</p>}
      <ul className="divide-y divide-zinc-100">
        {rows.map((r) => (
          <li key={r.label} className="flex items-baseline justify-between gap-3 py-2 text-sm">
            <span className="min-w-0 truncate">{r.label} <span className="text-zinc-500">· {r.note}</span></span>
            <b className="shrink-0">{money(r.cents)}</b>
          </li>
        ))}
      </ul>
    </section>
  );
}

function OpenOrders({ data, money }: { data: OwnerSummary; money: (c: number) => string }) {
  if (!data.openOrders.length) return <Empty title="Nenhum pedido em andamento" text="Os pedidos novos aparecem aqui sozinhos." />;
  // Parados primeiro; depois, quem espera há mais tempo.
  const list = [...data.openOrders].sort((a, b) => Number(b.stuck) - Number(a.stuck) || b.minutes - a.minutes);
  return (
    <>
      <ul className="space-y-2">
        {list.map((o) => (
          <li key={o.id} className={`card flex items-center gap-3 p-3 ${o.stuck ? 'border-red-200' : ''}`}>
            <span className="flex h-11 min-w-11 items-center justify-center rounded-xl bg-zinc-900 px-2 text-xs font-bold text-white">#{o.number}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{o.customerName}</p>
              <p className="truncate text-xs text-zinc-500">{o.origin}</p>
              <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-bold ${STATUS_TONE[o.status] ?? 'bg-zinc-100'}`}>{ORDER_STATUS_LABELS[o.status]}</span>
            </div>
            <div className="text-right">
              <p className="text-sm font-bold">{money(o.totalCents)}</p>
              <p className={`text-xs ${o.stuck ? 'font-bold text-red-700' : 'text-zinc-500'}`}>
                {o.scheduledFor && o.minutes === 0
                  ? `para ${new Date(o.scheduledFor).toLocaleString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
                  : `há ${waitLabel(o.minutes)}`}
              </p>
            </div>
          </li>
        ))}
      </ul>
      <Link href="/app/pedidos" className="btn-ghost w-full py-3">Abrir o painel de pedidos</Link>
    </>
  );
}

function Alerts({ data }: { data: OwnerSummary }) {
  if (!data.alerts.length) return <Empty title="Tudo certo por aqui" text="Pedido parado, WhatsApp desconectado, conta vencendo e insumo acabando aparecem nesta tela." />;
  return (
    <ul className="space-y-2" data-testid="dono-alertas">
      {data.alerts.map((a) => (
        <li key={a.key}>
          <Link href={a.href} className={`card flex items-center gap-3 border-l-4 p-4 ${LEVEL[a.level].bar}`}>
            <span className="min-w-0 flex-1">
              <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold ${LEVEL[a.level].chip}`}>{LEVEL[a.level].label}</span>
              <b className="mt-1 block text-sm">{a.title}</b>
              <span className="text-sm text-zinc-600">{a.text}</span>
            </span>
            <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-zinc-400" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="card space-y-1 py-10 text-center">
      <p className="font-bold">{title}</p>
      <p className="text-sm text-zinc-600">{text}</p>
    </div>
  );
}
