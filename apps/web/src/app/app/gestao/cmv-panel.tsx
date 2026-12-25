'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  CHANNEL_LABELS,
  CMV_GROUPS,
  COST_KIND_LABELS,
  dishAdvice,
  dishUnit,
  formatBRL,
  resultTone,
  roundUpTo90,
  SALES_CHANNELS,
  simulateDishPrice,
  type CmvDish,
  type CmvGroup,
  type CmvPanel,
  type SalesChannel,
} from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Icon } from '@/components/icons';
import { Popup } from '@/components/popup';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useCurrentTenant } from '../tenant-context';
import { monthEnd, monthLabel, monthStart, shiftMonth } from './shared';

type Health = CmvDish['health'];
const pct = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
const HEALTH: Record<Health, { label: string; text: string; stroke: string; badge: 'green' | 'amber' | 'red' | 'zinc' }> = {
  good: { label: 'Na meta', text: 'text-emerald-700', stroke: 'stroke-emerald-500', badge: 'green' },
  attention: { label: 'No limite', text: 'text-amber-700', stroke: 'stroke-amber-500', badge: 'amber' },
  high: { label: 'CMV alto', text: 'text-red-600', stroke: 'stroke-red-500', badge: 'red' },
  none: { label: 'Sem ficha', text: 'text-zinc-500', stroke: 'stroke-zinc-300', badge: 'zinc' },
};
const profitTone = (cents: number) => ({ positive: 'text-emerald-700', negative: 'text-red-600', neutral: '' })[resultTone(cents)];

const FILTERS: { key: Health | 'all'; label: string }[] = [
  { key: 'all', label: 'Todos' },
  { key: 'high', label: 'CMV alto' },
  { key: 'attention', label: 'No limite' },
  { key: 'good', label: 'Na meta' },
  { key: 'none', label: 'Sem ficha' },
];
const SORTS = {
  profit: { label: 'Deixou mais dinheiro', by: (a: CmvDish, b: CmvDish) => b.profitCents - a.profitCents },
  cmv: { label: 'Maior CMV', by: (a: CmvDish, b: CmvDish) => (b.cmvPct ?? -1) - (a.cmvPct ?? -1) },
  over: { label: 'Mais passou da meta', by: (a: CmvDish, b: CmvDish) => b.overTargetCents - a.overTargetCents },
  sold: { label: 'Mais vendidos', by: (a: CmvDish, b: CmvDish) => b.quantity - a.quantity },
};
/** Na mesma posição do mapa: em cima o que vende muito, à direita o que deixa mais dinheiro. */
const MAP: { group: CmvGroup; box: string }[] = [
  { group: 'WORKHORSE', box: 'bg-amber-50 border-amber-200' },
  { group: 'STAR', box: 'bg-emerald-50 border-emerald-200' },
  { group: 'RETHINK', box: 'bg-red-50 border-red-200' },
  { group: 'HIDDEN', box: 'bg-orange-50 border-orange-200' },
];
const PAGE = 24;
const VIEW_KEY = 'cmv-visao';
const chip = (on: boolean) => `btn shrink-0 border ${on ? 'border-transparent bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`;

/** Lucro > CMV por prato: cada prato com foto, custo, o que sobra e o que fazer. */
export function CmvPanelView() {
  const [month, setMonth] = useState(monthStart());
  const [channel, setChannel] = useState<SalesChannel | ''>('');
  const [data, setData] = useState<CmvPanel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<Health | 'all'>('all');
  const [category, setCategory] = useState<string | null>(null);
  const [view, setView] = useState<'grade' | 'lista'>('grade');
  const [group, setGroup] = useState<CmvGroup | null>(null);
  const [sort, setSort] = useState<keyof typeof SORTS>('profit');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  const query = useDeferredValue(search);

  const fetchPanel = useCallback(
    () => api<CmvPanel>(`/gestao/painel-cmv?from=${month}&to=${monthEnd(month)}${channel ? `&channel=${channel}` : ''}`, { tenant: true }),
    [month, channel],
  );
  useEffect(() => {
    // Trocar de mês depressa não pode deixar a resposta antiga por cima da nova.
    let current = true;
    setData(null);
    setError(null);
    fetchPanel().then((d) => current && setData(d)).catch((e) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [fetchPanel]);

  // Grade ou lista: fica do jeito que a pessoa deixou neste aparelho.
  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW_KEY) === 'lista') setView('lista');
    } catch {}
  }, []);
  function pickView(v: 'grade' | 'lista') {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  }

  const categories = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of data?.dishes ?? []) if (d.category) map.set(d.category, (map.get(d.category) ?? 0) + 1);
    return [...map].sort((a, b) => b[1] - a[1]);
  }, [data]);
  // Categoria que não existe no mês escolhido não deixa a tela vazia.
  const inCategory = category && categories.some(([c]) => c === category) ? category : null;

  const shown = useMemo(() => {
    const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const q = plain(query.trim());
    return (data?.dishes ?? [])
      .filter((d) => (health === 'all' || d.health === health) && (!inCategory || d.category === inCategory) && (!group || d.group === group) && (!q || plain(`${d.name} ${d.category ?? ''}`).includes(q)))
      .sort(SORTS[sort].by);
  }, [data, health, inCategory, group, query, sort]);
  useEffect(() => setLimit(PAGE), [health, inCategory, group, query, sort, month, channel]);

  const dish = open ? data?.dishes.find((d) => d.key === open) : undefined;
  const count = (h: Health | 'all') => data!.dishes.filter((d) => (h === 'all' || d.health === h) && (!inCategory || d.category === inCategory)).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-ghost px-3 py-1" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Mês anterior">‹</button>
        <h2 className="min-w-44 text-center text-lg font-semibold">{monthLabel(month)}</h2>
        <button className="btn-ghost px-3 py-1" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Próximo mês">›</button>
        <select className="input ml-auto w-auto py-1.5 text-sm" aria-label="Canal de venda" value={channel} onChange={(e) => setChannel(e.target.value as SalesChannel | '')}>
          <option value="">Todos os canais</option>
          {SALES_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}
        </select>
      </div>
      <ErrorBox message={error} />
      {!data ? (
        !error && <Spinner />
      ) : data.dishes.length === 0 ? (
        <div className="card py-10 text-center text-sm text-zinc-500">
          Nenhum prato no cardápio ainda. <Link href="/app/cardapio" className="underline">Cadastrar o primeiro</Link>
        </div>
      ) : (
        <>
          <Hero data={data} />
          <MenuMap data={data} group={group} onPick={setGroup} />

          <section className="space-y-3">
            {categories.length > 1 && (
              <div className="flex gap-2 overflow-x-auto p-0.5 pb-1.5" role="group" aria-label="Filtrar por categoria">
                <button className={chip(!inCategory)} aria-pressed={!inCategory} onClick={() => setCategory(null)}>Todo o cardápio</button>
                {categories.map(([c, n]) => (
                  <button key={c} className={chip(inCategory === c)} aria-pressed={inCategory === c} onClick={() => setCategory(c)}>{c} <span className="font-normal opacity-80">{n}</span></button>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar pela situação do CMV">
              {FILTERS.filter((f) => f.key === 'all' || count(f.key) > 0).map((f) => (
                <button
                  key={f.key}
                  className={chip(health === f.key)}
                  aria-pressed={health === f.key}
                  onClick={() => setHealth(f.key)}
                >
                  {f.label} <span className="font-normal opacity-80">{count(f.key)}</span>
                </button>
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
              <input className="input" type="search" placeholder="Buscar prato ou categoria" aria-label="Buscar prato ou categoria" value={search} onChange={(e) => setSearch(e.target.value)} />
              <select className="input sm:w-auto" aria-label="Ordem dos pratos" value={sort} onChange={(e) => setSort(e.target.value as keyof typeof SORTS)}>
                {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
              </select>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-zinc-100 p-1 sm:flex" role="group" aria-label="Ver em grade ou em lista">
                {(['grade', 'lista'] as const).map((v) => (
                  <button key={v} className={`btn md:min-h-7 ${view === v ? 'bg-white text-zinc-900 shadow-soft' : 'text-zinc-600'}`} aria-pressed={view === v} onClick={() => pickView(v)}>{v === 'grade' ? 'Grade' : 'Lista'}</button>
                ))}
              </div>
            </div>
            {group && (
              <p className="text-sm text-zinc-600">
                Mostrando só <b>{CMV_GROUPS[group].label}</b>. <button className="underline" onClick={() => setGroup(null)}>Ver todos</button>
              </p>
            )}
            {shown.length === 0 ? (
              <div className="card py-8 text-center text-sm text-zinc-500">Nenhum prato com esse filtro.</div>
            ) : view === 'lista' ? (
              <DishList dishes={shown.slice(0, limit)} data={data} onOpen={setOpen} />
            ) : (
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {shown.slice(0, limit).map((d) => <DishCard key={d.key} d={d} data={data} onOpen={() => setOpen(d.key)} />)}
              </ul>
            )}
            {shown.length > limit && <button className="btn-ghost w-full" onClick={() => setLimit(limit + PAGE)}>Ver mais {Math.min(PAGE, shown.length - limit)} pratos</button>}
          </section>

          <p className="text-xs text-zinc-500">
            Conta os pedidos concluídos, com o custo da ficha técnica gravado em cada venda. O que sobra já desconta imposto, taxa de pagamento e comissão do app, mas não
            cupons, aluguel e salários, que aparecem no Resultado (DRE). As metas de CMV e de margem ficam em{' '}
            <Link href="/app/gestao?aba=impostos" className="underline">Impostos e taxas</Link>.
          </p>
          {dish && <DishPopup d={dish} data={data} onClose={() => setOpen(null)} onChanged={() => fetchPanel().then(setData)} />}
        </>
      )}
    </div>
  );
}

/** O número do mês, o resumo em frases e os quatro valores que importam. */
function Hero({ data }: { data: CmvPanel }) {
  const diff = data.cmvPct !== null && data.previousCmvPct !== null ? Math.round((data.cmvPct - data.previousCmvPct) * 10) / 10 : null;
  return (
    <section className="card grid gap-5 lg:grid-cols-[17rem_1fr] lg:items-center lg:p-6">
      <div className="text-center">
        <Gauge value={data.cmvPct} target={data.targetPct} alert={data.alertPct} />
        {diff !== null && (
          <p className={`mt-1 text-sm ${diff > 0 ? 'text-red-600' : diff < 0 ? 'text-emerald-700' : 'text-zinc-600'}`}>
            {diff === 0 ? 'Igual ao mês anterior' : `${diff > 0 ? '▲ subiu' : '▼ caiu'} ${Math.abs(diff).toLocaleString('pt-BR')} pontos em relação ao mês anterior`}
          </p>
        )}
      </div>
      <div className="min-w-0 space-y-4">
        <div className="space-y-1">
          {data.summary.map((s, i) => <p key={s} className={i === 0 ? 'text-lg font-semibold leading-snug' : 'text-sm text-zinc-600'}>{s}</p>)}
        </div>
        <div className="kpis md:grid-cols-4">
          <Kpi label="Vendido" value={formatBRL(data.revenueCents)} hint={data.coveragePct !== null && data.coveragePct < 100 ? `${pct(data.coveragePct)} das vendas têm ficha` : 'pratos com ficha'} />
          <Kpi label="Custo dos pratos" value={formatBRL(data.cmvCents)} />
          <Kpi label="Sobrou" value={formatBRL(data.profitCents)} tone={profitTone(data.profitCents)} hint={`margem de ${pct(data.marginPct)}, já sem imposto e taxas`} />
          <Kpi label="Custo acima da meta" value={formatBRL(data.overTargetCents)} tone={data.overTargetCents > 0 ? 'text-red-600' : ''} hint="somando prato a prato" />
        </div>
      </div>
    </section>
  );
}

function Kpi({ label, value, hint, tone = '' }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="rounded-xl bg-zinc-50 p-3">
      <span className="block text-xs text-zinc-600">{label}</span>
      <span className={`figure block text-xl max-md:text-lg ${tone}`}>{value}</span>
      {hint && <span className="block text-xs text-zinc-500">{hint}</span>}
    </div>
  );
}

/** Meia-lua com as faixas da loja: até a meta, no limite e alto. */
function Gauge({ value, target, alert }: { value: number | null; target: number; alert: number }) {
  const max = Math.min(100, Math.max(60, Math.ceil((alert * 1.4) / 10) * 10, Math.ceil(((value ?? 0) + 5) / 10) * 10));
  const point = (v: number, r: number) => {
    const a = Math.PI * (1 - Math.min(v, max) / max);
    return `${(100 + r * Math.cos(a)).toFixed(2)} ${(100 - r * Math.sin(a)).toFixed(2)}`;
  };
  const arc = (from: number, to: number) => `M ${point(from, 82)} A 82 82 0 0 1 ${point(to, 82)}`;
  const gap = max * 0.008;
  const health: Health = value === null ? 'none' : value <= target ? 'good' : value <= alert ? 'attention' : 'high';
  return (
    <div className="mx-auto max-w-64">
      <svg viewBox="0 0 200 112" className="w-full" role="img" aria-label={value === null ? 'CMV ainda sem conta' : `CMV de ${pct(value)}. Meta: até ${pct(target)}. Alto: acima de ${pct(alert)}.`}>
        <g fill="none" strokeWidth="14">
          <path d={arc(0, target - gap)} className="stroke-emerald-500" />
          {alert > target && <path d={arc(target + gap, alert - gap)} className="stroke-amber-400" />}
          {alert < max && <path d={arc(alert + gap, max)} className="stroke-red-500" />}
        </g>
        {value !== null && <path d={`M ${point(value, 66)} L ${point(value, 95)}`} className="stroke-zinc-900" strokeWidth="5" strokeLinecap="round" />}
        <text x="100" y="82" textAnchor="middle" className="fill-zinc-900 text-[34px] font-bold">{pct(value)}</text>
        <text x="100" y="101" textAnchor="middle" className="fill-zinc-600 text-[11px]">CMV · meta até {pct(target)}</text>
      </svg>
      <span className={`text-sm font-semibold ${HEALTH[health].text}`}>{value === null ? 'Sem vendas com ficha' : HEALTH[health].label}</span>
    </div>
  );
}

function MenuMap({ data, group, onPick }: { data: CmvPanel; group: CmvGroup | null; onPick: (g: CmvGroup | null) => void }) {
  const sold = data.dishes.some((d) => d.costedQuantity > 0);
  if (!sold) return null;
  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Mapa do cardápio</h2>
        <p className="text-sm text-zinc-600">Cada prato comparado com os da mesma categoria. Toque num grupo para ver só ele.</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {MAP.map(({ group: g, box }) => {
          const list = data.dishes.filter((d) => d.group === g);
          return (
            <button
              key={g}
              className={`flex min-w-0 flex-col items-start gap-2 rounded-xl border p-3 text-left transition hover:shadow-soft ${box} ${group === g ? 'ring-2 ring-[var(--brand)]' : ''}`}
              aria-pressed={group === g}
              onClick={() => onPick(group === g ? null : g)}
            >
              <span className="flex w-full flex-wrap items-baseline gap-x-2">
                <span className="num text-xl">{list.length}</span>
                <span className="min-w-0 font-semibold leading-tight">{CMV_GROUPS[g].label}</span>
              </span>
              <span className="text-xs text-zinc-600">{CMV_GROUPS[g].hint}</span>
              <span className="mt-auto flex flex-wrap items-center gap-1">
                {list.slice(0, 4).map((d) => <Photo key={d.key} d={d} className="h-9 w-9 rounded-lg" />)}
                {list.length > 4 && <span className="text-xs font-semibold text-zinc-600">+{list.length - 4}</span>}
              </span>
              <span className="text-xs text-zinc-700">Sobrou <b className="whitespace-nowrap">{formatBRL(list.reduce((t, d) => t + d.profitCents, 0))}</b></span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Photo({ d, className }: { d: CmvDish; className: string }) {
  return d.imageUrl ? (
    <img src={d.imageUrl} alt="" loading="lazy" className={`shrink-0 bg-zinc-100 object-cover ${className}`} />
  ) : (
    <span className={`grid shrink-0 place-items-center bg-zinc-100 text-zinc-400 ${className}`}><Icon name="menu" className="h-1/2 max-h-8 w-1/2" /></span>
  );
}

function Ring({ value, health }: { value: number | null; health: Health }) {
  const size = 2 * Math.PI * 25;
  return (
    <svg viewBox="0 0 60 60" className="h-16 w-16 shrink-0" role="img" aria-label={value === null ? 'CMV sem conta' : `CMV ${pct(value)}`}>
      <circle cx="30" cy="30" r="25" fill="none" strokeWidth="6" className="stroke-zinc-200" />
      {value !== null && (
        <circle cx="30" cy="30" r="25" fill="none" strokeWidth="6" transform="rotate(-90 30 30)" strokeDasharray={`${(Math.min(100, value) / 100) * size} ${size}`} className={HEALTH[health].stroke} />
      )}
      <text x="30" y="30" textAnchor="middle" className="fill-zinc-900 text-[13px] font-bold">{value === null ? '?' : `${Math.round(value)}%`}</text>
      <text x="30" y="41" textAnchor="middle" className="fill-zinc-600 text-[9px]">CMV</text>
    </svg>
  );
}

/** Para onde vai o preço: custo, imposto e taxas, e o que sobra. */
function Split({ price, cost, fees, profit }: { price: number; cost: number; fees: number; profit: number }) {
  const whole = Math.max(price, cost + fees, 1);
  const parts = [
    { label: 'Custo', cents: cost, color: 'bg-orange-500' },
    { label: 'Taxas', cents: fees, color: 'bg-zinc-400' },
    { label: 'Sobra', cents: profit, color: 'bg-emerald-500' },
  ];
  return (
    <div className="space-y-1.5">
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded" aria-hidden="true">
        {parts.map((p) => p.cents > 0 && <span key={p.label} className={p.color} style={{ width: `${(p.cents / whole) * 100}%` }} />)}
      </div>
      <dl className="grid grid-cols-3 gap-2 text-xs">
        {parts.map((p) => (
          <div key={p.label} className="min-w-0">
            <dt className="flex items-center gap-1 text-zinc-600"><span className={`h-2 w-2 shrink-0 rounded-full ${p.color}`} />{p.label}</dt>
            <dd className={`font-semibold tabular-nums ${p.label === 'Sobra' ? profitTone(p.cents) : ''}`}>{formatBRL(p.cents)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A margem do prato contra a meta de resultado da loja. Sempre com texto e ícone, não só a cor. */
function MarginBadge({ value, target }: { value: number | null; target: number }) {
  if (value === null) return null;
  const ok = value >= target;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${ok ? 'bg-emerald-50 text-emerald-700' : value > 0 ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700'}`}>
      <Icon name={ok ? 'check' : 'alert'} className="h-3.5 w-3.5" strokeWidth={2.4} />
      {ok ? 'Margem alcançada' : value > 0 ? 'Margem abaixo da meta' : 'Sem lucro'}
    </span>
  );
}

function DishCard({ d, data, onOpen }: { d: CmvDish; data: CmvPanel; onOpen: () => void }) {
  const u = dishUnit(d);
  return (
    <li className="min-w-0">
      <button className="group flex h-full w-full flex-col overflow-hidden rounded-2xl border border-zinc-200/70 bg-white text-left shadow-soft transition hover:border-orange-300 hover:shadow-lift" onClick={onOpen}>
        <span className="relative block w-full overflow-hidden">
          <Photo d={d} className="h-44 w-full transition duration-500 group-hover:scale-[1.04]" />
          <span className="absolute left-3 top-3"><Badge tone={HEALTH[d.health].badge}>{d.cmvPct === null ? 'Sem ficha' : `CMV ${pct(d.cmvPct)} · ${d.health === 'high' ? 'alto' : HEALTH[d.health].label.toLowerCase()}`}</Badge></span>
        </span>
        <span className="flex w-full flex-1 flex-col gap-3 p-4">
          <span className="block">
            <span className="line-clamp-2 text-lg font-bold leading-tight">{d.name}</span>
            <span className="block truncate text-xs text-zinc-500">{d.active ? d.category : 'Fora do cardápio'}</span>
          </span>
          {u ? (
            <>
              <span className="flex flex-wrap items-end justify-between gap-2 rounded-xl bg-zinc-50 px-3 py-2">
                <span>
                  <span className="block text-xs text-zinc-600">{u.sold ? 'Preço médio vendido' : 'Preço de hoje'}</span>
                  <span className="figure block text-2xl">{formatBRL(u.price)}</span>
                </span>
                <span className="text-right">
                  <span className="block text-xs text-zinc-600">Margem de lucro</span>
                  <span className={`figure block text-xl ${profitTone(u.profit)}`}>{pct(u.marginPct)}</span>
                </span>
              </span>
              <span><MarginBadge value={u.marginPct} target={data.targetMarginPct} /></span>
              <div className="w-full"><Split price={u.price} cost={u.cost} fees={u.fees} profit={u.profit} /></div>
            </>
          ) : (
            <span className="text-sm text-zinc-600">{dishAdvice(d, data)}</span>
          )}
          <span className="mt-auto flex w-full items-baseline justify-between gap-2 border-t border-zinc-100 pt-2 text-sm">
            <span className="text-zinc-600">{soldText(d)}</span>
            {d.costedQuantity > 0 && <span className="text-right">No mês <b className={profitTone(d.profitCents)}>{formatBRL(d.profitCents)}</b></span>}
          </span>
        </span>
      </button>
    </li>
  );
}

const soldText = (d: CmvDish) => (d.quantity ? `${d.quantity} ${d.quantity === 1 ? 'vendido' : 'vendidos'}` : 'Sem venda no mês');

/** Os mesmos pratos em lista, para comparar muitos de uma vez. */
function DishList({ dishes, data, onOpen }: { dishes: CmvDish[]; data: CmvPanel; onOpen: (key: string) => void }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-zinc-200 bg-white">
      <CardTable className="w-full text-sm">
        <thead className="bg-zinc-50 text-left text-xs text-zinc-500">
          <tr>
            {['Prato', 'Preço', 'Custo', 'Taxas', 'Sobra', 'Margem', 'CMV', 'Vendidos', 'Sobrou no mês'].map((h, i) => <th key={h} className={`px-3 py-2 ${i ? 'text-right' : ''}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {dishes.map((d) => {
            const u = dishUnit(d);
            const money = (cents?: number) => (cents === undefined ? '—' : formatBRL(cents));
            return (
              <tr key={d.key} className="hover:bg-zinc-50">
                <td className="px-3 py-2">
                  <button className="flex items-center gap-3 text-left font-semibold underline-offset-4 hover:underline" onClick={() => onOpen(d.key)}>
                    <Photo d={d} className="h-11 w-11 rounded-lg" />{d.name}
                  </button>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{money(u?.price)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(u?.cost)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(u?.fees)}</td>
                <td className={`px-3 py-2 text-right font-semibold tabular-nums ${u ? profitTone(u.profit) : ''}`}>{money(u?.profit)}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${u?.marginPct != null && u.marginPct < data.targetMarginPct ? 'font-semibold text-amber-800' : ''}`}>{pct(u?.marginPct ?? null)}</td>
                <td className={`px-3 py-2 text-right font-semibold tabular-nums ${HEALTH[d.health].text}`}>{pct(d.cmvPct)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{d.quantity}</td>
                <td className={`px-3 py-2 text-right font-semibold tabular-nums ${d.costedQuantity ? profitTone(d.profitCents) : ''}`}>{d.costedQuantity ? formatBRL(d.profitCents) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </CardTable>
    </div>
  );
}

function DishPopup({ d, data, onClose, onChanged }: { d: CmvDish; data: CmvPanel; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const u = dishUnit(d);
  const items = d.today?.items ?? [];
  const canOpenSheet = useCurrentTenant().activeModules.includes('cardapio') && d.productId;
  const diff = d.costedQuantity > 0 && d.cmvPct !== null && d.previousCmvPct !== null ? Math.round((d.cmvPct - d.previousCmvPct) * 10) / 10 : null;
  return (
    <Popup
      title={d.name}
      subtitle={[d.category, CMV_GROUPS[d.group].label].filter(Boolean).join(' · ')}
      onClose={onClose}
      footer={canOpenSheet ? <Link href={`/app/cardapio?produto=${d.productId}`} className="btn-ghost w-full sm:w-auto">{items.length ? 'Abrir a ficha técnica' : 'Cadastrar a ficha técnica'}</Link> : undefined}
    >
      <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
        <Photo d={d} className="h-44 w-full rounded-2xl md:h-full md:max-h-56" />
        <div className="min-w-0 space-y-3">
          <div className="flex items-center gap-3">
            <Ring value={d.cmvPct} health={d.health} />
            <div className="min-w-0 text-sm">
              <Badge tone={HEALTH[d.health].badge}>{HEALTH[d.health].label}</Badge>
              <p className="mt-1 text-zinc-600">
                Meta até {pct(data.targetPct)}
                {diff !== null && diff !== 0 && <span className={diff > 0 ? 'text-red-600' : 'text-emerald-700'}> · {diff > 0 ? 'subiu' : 'caiu'} {Math.abs(diff).toLocaleString('pt-BR')} pontos no mês</span>}
              </p>
            </div>
          </div>
          <p className="rounded-xl bg-orange-50 px-3 py-2 text-sm text-orange-900">{dishAdvice(d, data)}</p>
          {u && (
            <div>
              <h3 className="mb-1.5 text-sm font-semibold">Para onde vão os {formatBRL(u.price)} {u.sold ? '(média das vendas do mês)' : '(preço de hoje)'}</h3>
              <Split price={u.price} cost={u.cost} fees={u.fees} profit={u.profit} />
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                Margem de lucro <b className={profitTone(u.profit)}>{pct(u.marginPct)}</b> <MarginBadge value={u.marginPct} target={data.targetMarginPct} />
                <span className="text-xs text-zinc-500">meta {pct(data.targetMarginPct)}</span>
              </p>
            </div>
          )}
        </div>
      </div>

      {d.quantity > 0 && (
        <div className="kpis md:grid-cols-4">
          <Kpi label="Vendidos" value={String(d.quantity)} hint={d.costedQuantity < d.quantity ? `${d.quantity - d.costedQuantity} sem custo na venda` : undefined} />
          <Kpi label="Vendido no mês" value={formatBRL(d.revenueCents)} />
          <Kpi label="Sobrou no mês" value={d.costedQuantity ? formatBRL(d.profitCents) : '—'} tone={d.costedQuantity ? profitTone(d.profitCents) : ''} />
          <Kpi label="Custo acima da meta" value={d.costedQuantity ? formatBRL(d.overTargetCents) : '—'} tone={d.overTargetCents ? 'text-red-600' : ''} />
        </div>
      )}

      {d.today && d.today.costCents > 0 && d.today.priceCents > 0 && d.active && (
        // Preço novo gravado = simulador começa de novo, a partir dele.
        <Simulator key={d.today.priceCents} d={d} today={d.today} data={data} onChanged={onChanged} />
      )}

      {items.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">O que pesa no custo <span className="font-normal text-zinc-600">({formatBRL(d.today!.costCents)} pela ficha de hoje)</span></h3>
          <ul className="space-y-2">
            {items.map((i, n) => (
              <li key={`${i.name}-${n}`} className="text-sm">
                <div className="flex justify-between gap-3">
                  <span className="min-w-0">{i.name}{i.kind !== 'INGREDIENT' && <span className="text-xs text-zinc-500"> · {COST_KIND_LABELS[i.kind]}</span>}</span>
                  <span className="shrink-0 tabular-nums"><b>{formatBRL(i.costCents)}</b> <span className="text-zinc-500">{Math.round((i.costCents / d.today!.costCents) * 100)}%</span></span>
                </div>
                <div className="mt-1 h-1.5 rounded bg-zinc-100" aria-hidden="true"><div className="h-full rounded bg-orange-500" style={{ width: `${(i.costCents / items[0].costCents) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {d.channels.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">Quanto sobra em cada canal</h3>
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm">
            {d.channels.map((c) => (
              <li key={c.channel} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2">
                <b className="mr-auto">{c.label}</b>
                <span className="text-zinc-600">{c.quantity} a {formatBRL(c.unitPriceCents)} · CMV {pct(c.cmvPct)}</span>
                <span>sobra <b className={profitTone(c.unitProfitCents)}>{formatBRL(c.unitProfitCents)}</b> cada</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Popup>
  );
}

function Simulator({ d, today, data, onChanged }: { d: CmvDish; today: NonNullable<CmvDish['today']>; data: CmvPanel; onChanged: () => Promise<unknown> }) {
  const tenant = useCurrentTenant();
  const [price, setPrice] = useState(today.priceCents);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sim = simulateDishPrice(today, price);
  const health: Health = sim.cmvPct === null ? 'none' : sim.cmvPct <= data.targetPct ? 'good' : sim.cmvPct <= data.alertPct ? 'attention' : 'high';
  const min = Math.max(10, Math.floor((today.priceCents * 0.7) / 10) * 10);
  const max = Math.ceil(Math.max(today.priceCents * 1.5, (today.targetPriceCents ?? 0) * 1.1) / 10) * 10;
  const quick = [
    { label: '+5%', cents: roundUpTo90(Math.round(today.priceCents * 1.05)) },
    { label: '+10%', cents: roundUpTo90(Math.round(today.priceCents * 1.1)) },
    ...(today.targetPriceCents ? [{ label: 'CMV na meta', cents: today.targetPriceCents }] : []),
  ];

  async function apply() {
    if (saving || price === today.priceCents) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/cardapio/products/${d.productId}`, { method: 'PATCH', tenant: true, body: { priceCents: price } });
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível mudar o preço.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3 rounded-2xl border border-zinc-200 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="font-semibold">E se o preço fosse outro?</h3>
        <span className="text-sm text-zinc-600">Hoje {formatBRL(today.priceCents)} na loja</span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span className="figure min-w-28 text-2xl">{formatBRL(price)}</span>
        <input type="range" className="h-11 min-w-0 flex-1 basis-48" aria-label="Preço para simular" aria-valuetext={formatBRL(price)} min={min} max={max} step={10} value={price} onChange={(e) => setPrice(Number(e.target.value))} />
      </div>
      <div className="flex flex-wrap gap-2">
        {quick.map((q) => <button key={q.label} className="btn-ghost" onClick={() => setPrice(q.cents)}>{q.label} · {formatBRL(q.cents)}</button>)}
        {price !== today.priceCents && <button className="btn-ghost" onClick={() => setPrice(today.priceCents)}>Voltar</button>}
      </div>
      <div className="kpis md:grid-cols-3" aria-live="polite">
        <Kpi label="CMV" value={pct(sim.cmvPct)} tone={HEALTH[health].text} hint={HEALTH[health].label} />
        <Kpi label="Sobra em cada venda" value={formatBRL(sim.unitProfitCents)} tone={profitTone(sim.unitProfitCents)} hint="sem contar adicionais" />
        <Kpi
          label="Diferença no mês"
          value={sim.periodDeltaCents === null ? '—' : `${sim.periodDeltaCents > 0 ? '+' : ''}${formatBRL(sim.periodDeltaCents)}`}
          tone={sim.periodDeltaCents ? profitTone(sim.periodDeltaCents) : ''}
          hint={sim.periodDeltaCents === null ? (today.promoPriceCents !== null ? 'o prato está em promoção' : 'sem venda na loja no mês') : `com as mesmas ${today.storeQuantity} vendas na loja`}
        />
      </div>
      {sim.canLose !== null && (
        <p className="text-sm text-zinc-600">
          {sim.canLose > 0 ? `Mesmo vendendo ${sim.canLose} a menos no mês, ainda sobra o mesmo dinheiro.` : 'Com poucas vendas no mês, perder uma já empata com o aumento.'}
        </p>
      )}
      {today.promoPriceCents !== null && <p className="text-sm text-amber-800">Em promoção por {formatBRL(today.promoPriceCents)}: o preço novo só vale quando ela acabar.</p>}
      <ErrorBox message={error} />
      {tenant.activeModules.includes('cardapio') && price !== today.priceCents && (
        <div className="space-y-1">
          <button className="btn-primary w-full sm:w-auto" disabled={saving} onClick={apply}>{saving ? 'Salvando…' : `Mudar o preço para ${formatBRL(price)}`}</button>
          <p className="text-xs text-zinc-500">Muda o cardápio da loja. O preço nos apps (iFood, 99Food, Keeta) é mudado em cada app.</p>
        </div>
      )}
    </section>
  );
}
