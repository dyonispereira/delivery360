'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { Entregas } from './indicadores-entregas';
import { br, monthEnd, monthStart, shiftMonth, todayStr } from './shared';

type AbcClass = 'A' | 'B' | 'C';
interface PeriodRow {
  key: string;
  label: string;
  from: string;
  to: string;
  days: number;
  orders: number;
  revenueCents: number;
}
export type Grain = 'day' | 'week' | 'month';
export const GRAINS: { key: Grain; label: string }[] = [
  { key: 'day', label: 'Dia' },
  { key: 'week', label: 'Semana' },
  { key: 'month', label: 'Mês' },
];
interface Indicators {
  from: string;
  to: string;
  previous: { from: string; to: string; orders: number; revenueCents: number; ticketCents: number };
  sales: {
    orders: number;
    revenueCents: number;
    ticketCents: number;
    discountCents: number;
    delta: { orders: number | null; revenueCents: number | null; ticketCents: number | null };
    cancelled: { orders: number; cents: number };
  };
  result: { grossCents: number; netCents: number; grossProfitCents: number; netProfitCents: number; netProfitPct: number | null; cmvPct: number | null };
  byOrigin: { origin: string; orders: number; revenueCents: number; ticketCents: number; sharePct: number }[];
  byHour: { hour: number; orders: number; revenueCents: number }[];
  byWeekday: { weekday: number; label: string; days: number; orders: number; revenueCents: number; avgRevenueCents: number }[];
  byDay: { day: string; orders: number; revenueCents: number }[];
  byWeek: PeriodRow[];
  byMonth: PeriodRow[];
  abc: {
    totalCents: number;
    summary: { class: AbcClass; products: number; revenueCents: number; sharePct: number }[];
    rows: { key: string; name: string; quantity: number; revenueCents: number; sharePct: number; cumulativePct: number; class: AbcClass; marginPct: number | null }[];
  };
}

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

const PRESETS: { key: string; label: string; range: () => [string, string] }[] = [
  { key: 'hoje', label: 'Hoje', range: () => [todayStr(), todayStr()] },
  { key: 'ontem', label: 'Ontem', range: () => [addDays(todayStr(), -1), addDays(todayStr(), -1)] },
  { key: '7d', label: '7 dias', range: () => [addDays(todayStr(), -6), todayStr()] },
  { key: '30d', label: '30 dias', range: () => [addDays(todayStr(), -29), todayStr()] },
  { key: 'mes', label: 'Este mês', range: () => [monthStart(), todayStr()] },
  { key: 'mespassado', label: 'Mês passado', range: () => [shiftMonth(monthStart(), -1), monthEnd(shiftMonth(monthStart(), -1))] },
];

const pct = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('pt-BR')}%`);
const CLASS_TONE: Record<AbcClass, string> = { A: 'bg-emerald-100 text-emerald-800', B: 'bg-amber-100 text-amber-800', C: 'bg-zinc-200 text-zinc-700' };

export function Indicadores() {
  const [preset, setPreset] = useState('mes');
  const [range, setRange] = useState<[string, string]>(PRESETS[4].range());
  const [data, setData] = useState<Indicators | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'vendas' | 'entregas'>('vendas');

  const load = useCallback(() => {
    setData(null);
    setError(null);
    api<Indicators>(`/gestao/indicadores?from=${range[0]}&to=${range[1]}`, { tenant: true })
      .then(setData)
      .catch((e) => setError(e.message));
  }, [range]);
  useEffect(load, [load]);
  const custom = (r: [string, string]) => {
    if (!r[0] || !r[1] || r[0] > r[1]) return;
    setPreset('');
    setRange(r);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Toggle options={[{ key: 'vendas', label: 'Vendas e resultado' }, { key: 'entregas', label: 'Entregas e motoboys' }]} value={view} onChange={setView} strong />
        <nav className="flex flex-wrap gap-1 rounded-lg bg-zinc-100 p-1">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              onClick={() => {
                setPreset(p.key);
                setRange(p.range());
              }}
              className={`rounded-md px-3 py-1.5 text-sm ${preset === p.key ? 'bg-white font-medium shadow-sm' : 'text-zinc-600'}`}
            >
              {p.label}
            </button>
          ))}
        </nav>
        <div className="dates text-sm text-zinc-600 md:items-center">
          <label className="items-center gap-1 md:flex">
            De
            <input type="date" className="input w-auto py-1" value={range[0]} max={range[1]} onChange={(e) => custom([e.target.value, range[1]])} />
          </label>
          <label className="items-center gap-1 md:flex">
            Até
            <input type="date" className="input w-auto py-1" value={range[1]} min={range[0]} onChange={(e) => custom([range[0], e.target.value])} />
          </label>
        </div>
      </div>
      <ErrorBox message={error} />
      {view === 'entregas' ? <Entregas from={range[0]} to={range[1]} /> : !data ? !error && <Spinner /> : <Body d={data} />}
    </div>
  );
}

function Body({ d }: { d: Indicators }) {
  const s = d.sales;
  const vs = `vs. ${br(d.previous.from)} a ${br(d.previous.to)}`;
  return (
    <>
      <section className="kpis sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Faturamento" value={formatBRL(s.revenueCents)} delta={s.delta.revenueCents} hint={vs} />
        <Kpi label="Pedidos" value={s.orders.toLocaleString('pt-BR')} delta={s.delta.orders} hint={`${s.cancelled.orders} cancelado(s) · ${formatBRL(s.cancelled.cents)}`} />
        <Kpi label="Ticket médio" value={formatBRL(s.ticketCents)} delta={s.delta.ticketCents} hint={`Descontos dados: ${formatBRL(s.discountCents)}`} />
        {d.result.grossCents === 0 && s.orders > 0 ? (
          <Kpi label="Lucro líquido (DRE)" value="—" hint="A DRE ainda não tem lançamentos neste período." />
        ) : (
          <Kpi
            label="Lucro líquido (DRE)"
            value={formatBRL(d.result.netProfitCents)}
            tone={d.result.netProfitCents < 0 ? 'text-red-600' : 'text-emerald-700'}
            hint={`Margem ${pct(d.result.netProfitPct)} · CMV pela ficha ${pct(d.result.cmvPct)}`}
          />
        )}
      </section>

      <section className="card space-y-3">
        <h3 className="font-semibold">Vendas por origem</h3>
        <CardTable className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr>
              <th className="py-1">Origem</th>
              <th className="py-1 text-right">Pedidos</th>
              <th className="py-1 text-right">Faturamento</th>
              <th className="hidden py-1 text-right sm:table-cell">Ticket médio</th>
              <th className="w-2/5 py-1 pl-4">Participação</th>
            </tr>
          </thead>
          <tbody>
            {d.byOrigin.map((o) => (
              <tr key={o.origin} className={`border-t border-zinc-100 ${o.orders ? '' : 'text-zinc-400'}`}>
                <td className="py-1.5">{o.origin}</td>
                <td className="py-1.5 text-right">{o.orders}</td>
                <td className="py-1.5 text-right">{formatBRL(o.revenueCents)}</td>
                <td className="hidden py-1.5 text-right sm:table-cell">{formatBRL(o.ticketCents)}</td>
                <td className="py-1.5 pl-4">
                  <Bar value={o.sharePct} max={100} label={pct(o.sharePct)} />
                </td>
              </tr>
            ))}
          </tbody>
        </CardTable>
      </section>

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="card space-y-2">
          <h3 className="font-semibold">Horários de pico</h3>
          <Columns
            rows={d.byHour.filter((h) => h.hour >= 6 || h.orders > 0).map((h) => ({ key: String(h.hour), label: `${h.hour}h`, value: h.orders, title: `${h.hour}h: ${h.orders} pedido(s), ${formatBRL(h.revenueCents)}` }))}
          />
          <p className="text-xs text-zinc-500">Pedidos por hora do dia (horário de Brasília). Use para montar a escala e a produção.</p>
        </div>
        <div className="card space-y-2">
          <h3 className="font-semibold">Dias da semana</h3>
          <div className="space-y-1.5 text-sm">
            {d.byWeekday.map((w) => {
              const max = Math.max(...d.byWeekday.map((x) => x.avgRevenueCents), 1);
              return (
                <div key={w.weekday} className="grid grid-cols-[5.5rem_1fr_6rem] items-center gap-2">
                  <span>{w.label}</span>
                  <Bar value={w.avgRevenueCents} max={max} label="" />
                  <span className="text-right text-xs text-zinc-600">{formatBRL(w.avgRevenueCents)}</span>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-zinc-500">Faturamento médio por dia (o período pode ter mais sábados que segundas).</p>
        </div>
      </section>

      <PeriodSales d={d} />

      <Abc abc={d.abc} />

      <p className="text-xs text-zinc-500">
        Faturamento = o que o cliente pagou (bate com o caixa), sem cancelados e sem pedidos aguardando pagamento. No salão, cada conta de mesa conta como uma venda.
        Descontos, cupons e fidelidade só aparecem como dedução na DRE. O lucro vem da DRE do mesmo período.
      </p>
    </>
  );
}

function PeriodSales({ d }: { d: Indicators }) {
  const [grain, setGrain] = useState<Grain>('day');
  const rows: PeriodRow[] =
    grain === 'day' ? d.byDay.map((x) => ({ key: x.day, label: br(x.day).slice(0, 5), from: x.day, to: x.day, days: 1, ...x })) : grain === 'week' ? d.byWeek : d.byMonth;
  const best = [...d.byDay].filter((x) => x.orders > 0).sort((a, b) => b.revenueCents - a.revenueCents).slice(0, 5);
  return (
    <section className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_18rem]">
      <div className="card space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Vendas por {GRAINS.find((g) => g.key === grain)!.label.toLowerCase()}</h3>
          <Toggle options={GRAINS} value={grain} onChange={setGrain} />
        </div>
        <Columns rows={rows.map((x) => ({ key: x.key, label: x.label, value: x.revenueCents, title: `${br(x.from)} a ${br(x.to)}: ${formatBRL(x.revenueCents)} em ${x.orders} pedido(s)` }))} />
        {grain !== 'day' && (
          <table className="w-full text-sm">
            <tbody>
              {rows.map((x) => (
                <tr key={x.key} className="border-t border-zinc-100">
                  <td className="py-1">{x.label}</td>
                  <td className="py-1 text-right">{x.orders} pedidos</td>
                  <td className="py-1 text-right font-medium">{formatBRL(x.revenueCents)}</td>
                  <td className="hidden py-1 text-right text-zinc-500 sm:table-cell">média/dia {formatBRL(Math.round(x.revenueCents / x.days))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card space-y-2">
        <h3 className="font-semibold">Dias que mais venderam</h3>
        {best.length === 0 ? (
          <p className="text-sm text-zinc-500">Sem vendas no período.</p>
        ) : (
          <ol className="space-y-1.5 text-sm">
            {best.map((x, i) => (
              <li key={x.day} className="flex justify-between gap-2">
                <span>
                  {i + 1}. {br(x.day)} <span className="text-xs text-zinc-500">{WEEKDAY_SHORT[new Date(`${x.day}T12:00:00Z`).getUTCDay()]}</span>
                </span>
                <span className="font-medium">{formatBRL(x.revenueCents)}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

export const WEEKDAY_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

export function Toggle<T extends string>({ options, value, onChange, strong }: { options: { key: T; label: string }[]; value: T; onChange: (v: T) => void; strong?: boolean }) {
  return (
    <nav className={`flex flex-wrap gap-1 rounded-lg p-1 ${strong ? 'bg-zinc-200/55' : 'bg-zinc-100'}`}>
      {options.map((o) => (
        <button
          key={o.key}
          onClick={() => onChange(o.key)}
          className={`rounded-md px-3 py-1.5 text-sm ${value === o.key ? 'bg-white font-medium shadow-sm' : 'text-zinc-600'}`}
        >
          {o.label}
        </button>
      ))}
    </nav>
  );
}

function Abc({ abc }: { abc: Indicators['abc'] }) {
  const [filter, setFilter] = useState<AbcClass | null>(null);
  const rows = filter ? abc.rows.filter((r) => r.class === filter) : abc.rows;
  const hint: Record<AbcClass, string> = {
    A: 'carro-chefe: nunca pode faltar',
    B: 'apoio: vale promover',
    C: 'pouca venda: rever, combinar ou tirar',
  };
  return (
    <section className="card space-y-3">
      <h3 className="font-semibold">Curva ABC dos produtos</h3>
      {abc.rows.length === 0 ? (
        <p className="text-sm text-zinc-500">Nenhum produto vendido no período.</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {abc.summary.map((c) => (
              <button
                key={c.class}
                onClick={() => setFilter(filter === c.class ? null : c.class)}
                className={`rounded-lg border p-3 text-left text-sm ${filter === c.class ? 'border-[var(--brand)]' : 'border-zinc-200'}`}
              >
                <span className={`rounded px-2 py-0.5 text-xs font-bold ${CLASS_TONE[c.class]}`}>Classe {c.class}</span>
                <p className="mt-1 font-semibold">
                  {c.products} produto(s) · {pct(c.sharePct)} do faturamento
                </p>
                <p className="text-xs text-zinc-500">{hint[c.class]}</p>
              </button>
            ))}
          </div>
          <div className="max-h-[28rem] overflow-auto">
            <CardTable titleCol={1} leadCol={0} className="w-full text-sm">
              <thead className="sticky top-0 bg-white text-left text-xs text-zinc-500">
                <tr>
                  <th className="py-1">#</th>
                  <th className="py-1">Produto</th>
                  <th className="py-1 text-right">Qtd.</th>
                  <th className="py-1 text-right">Faturamento</th>
                  <th className="py-1 text-right">%</th>
                  <th className="hidden py-1 text-right sm:table-cell">% acumulado</th>
                  <th className="hidden py-1 text-right sm:table-cell">Margem bruta</th>
                  <th className="py-1 text-center">Classe</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-t border-zinc-100">
                    <td className="py-1.5 text-zinc-400">{abc.rows.indexOf(r) + 1}</td>
                    <td className="py-1.5">{r.name}</td>
                    <td className="py-1.5 text-right">{r.quantity}</td>
                    <td className="py-1.5 text-right">{formatBRL(r.revenueCents)}</td>
                    <td className="py-1.5 text-right">{pct(r.sharePct)}</td>
                    <td className="hidden py-1.5 text-right sm:table-cell">{pct(r.cumulativePct)}</td>
                    <td className="hidden py-1.5 text-right sm:table-cell" title={r.marginPct === null ? 'Sem ficha técnica' : undefined}>
                      {r.marginPct === null ? <span className="text-amber-700">sem ficha</span> : pct(r.marginPct)}
                    </td>
                    <td className="py-1.5 text-center">
                      <span className={`rounded px-2 py-0.5 text-xs font-bold ${CLASS_TONE[r.class]}`}>{r.class}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </CardTable>
          </div>
          <p className="text-xs text-zinc-500">A = produtos que somam até 80% do faturamento; B = até 95%; C = o resto. Clique numa classe para filtrar.</p>
        </>
      )}
    </section>
  );
}

export function Kpi({ label, value, hint, delta, tone = '' }: { label: string; value: string; hint?: string; delta?: number | null; tone?: string }) {
  return (
    <div className="card space-y-1">
      <p className="text-sm text-zinc-500">{label}</p>
      <p className={`text-2xl font-bold ${tone}`}>
        {value}
        {delta !== undefined && delta !== null && (
          <span className={`ml-2 text-sm font-medium ${delta < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
            {delta > 0 ? '▲' : delta < 0 ? '▼' : ''} {pct(Math.abs(delta))}
          </span>
        )}
      </p>
      {hint && <p className="text-xs text-zinc-500">{hint}</p>}
    </div>
  );
}

export function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-zinc-100">
        <div className="h-full rounded-full bg-orange-500" style={{ width: `${max ? Math.min(100, (value / max) * 100) : 0}%` }} />
      </div>
      {label && <span className="w-12 text-right text-xs text-zinc-600">{label}</span>}
    </div>
  );
}

/** Nome embaixo da coluna do gráfico. Com muitas colunas (ex.: 90 dias) sai só parte deles, e menos ainda no celular, para não embolar. */
export function ColumnLabel({ i, total, children }: { i: number; total: number; children: string }) {
  const wide = i % Math.ceil(total / 16) === 0;
  const narrow = i % Math.ceil(total / 6) === 0;
  return (
    <span className="relative h-4 w-full text-xs text-zinc-500">
      <span className={`absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap ${narrow ? '' : 'max-md:hidden'} ${wide ? '' : 'md:hidden'}`}>{children}</span>
    </span>
  );
}

export function Columns({ rows }: { rows: { key: string; label: string; value: number; title: string }[] }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="flex h-36 items-end gap-0.5">
      {rows.map((r, i) => (
        <div key={r.key} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={r.title}>
          <div className="w-full rounded-t bg-orange-500" style={{ height: `${(r.value / max) * 100}%`, minHeight: r.value ? 2 : 0 }} />
          <ColumnLabel i={i} total={rows.length}>{r.label}</ColumnLabel>
        </div>
      ))}
    </div>
  );
}
