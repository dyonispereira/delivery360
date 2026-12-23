'use client';

import { useEffect, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { Columns, GRAINS, Kpi, Toggle, WEEKDAY_SHORT, type Grain } from './indicadores';
import { br } from './shared';

interface Row {
  key?: string;
  day?: string;
  label?: string;
  from?: string;
  to?: string;
  deliveries: number;
  feeCents: number;
  avgMinutes: number | null;
}
interface Deliveries {
  totals: { deliveries: number; avgMinutes: number | null; feeCents: number; issues: number };
  byDay: (Row & { day: string })[];
  byWeek: Row[];
  byMonth: Row[];
  byCourier: { courierId: string; position: number; name: string; deliveries: number; avgMinutes: number | null; rating: number | null; issues: number; costCents: number }[];
  byZone: { position: number; name: string; deliveries: number; avgMinutes: number | null; feeCents: number }[];
}

const mins = (n: number | null) => (n === null ? '—' : `${n} min`);

/** Entregas e motoboys no período: dia, semana e mês, ranking de motoboys e bairros. */
export function Entregas({ from, to }: { from: string; to: string }) {
  const [d, setD] = useState<Deliveries | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [grain, setGrain] = useState<Grain>('day');
  useEffect(() => {
    setD(null);
    setError(null);
    api<Deliveries>(`/gestao/indicadores/entregas?from=${from}&to=${to}`, { tenant: true })
      .then(setD)
      .catch((e) => setError(e.message));
  }, [from, to]);
  if (error) return <ErrorBox message={error} />;
  if (!d) return <Spinner />;

  const t = d.totals;
  const rows = grain === 'day' ? d.byDay.map((x) => ({ ...x, key: x.day, label: br(x.day).slice(0, 5), from: x.day, to: x.day })) : grain === 'week' ? d.byWeek : d.byMonth;
  const best = [...d.byDay].filter((x) => x.deliveries > 0).sort((a, b) => b.deliveries - a.deliveries).slice(0, 5);
  const couriers = d.byCourier;
  const last = couriers.length - 1;
  return (
    <div className="space-y-5">
      <section className="kpis sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Entregas feitas" value={t.deliveries.toLocaleString('pt-BR')} hint={`${t.issues} ocorrência(s) (não conseguiu entregar)`} />
        <Kpi label="Tempo médio" value={mins(t.avgMinutes)} hint="Do pedido feito até a entrega" />
        <Kpi label="Taxa de entrega cobrada" value={formatBRL(t.feeCents)} hint={`Custo dos motoboys: ${formatBRL(couriers.reduce((s, c) => s + c.costCents, 0))}`} />
        <Kpi label="Média por dia" value={(d.byDay.length ? t.deliveries / d.byDay.length : 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} hint={`${d.byDay.length} dia(s) no período`} />
      </section>

      <section className="grid gap-4 lg:grid-cols-[1fr_18rem]">
        <div className="card space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">Entregas por {GRAINS.find((g) => g.key === grain)!.label.toLowerCase()}</h3>
            <Toggle options={GRAINS} value={grain} onChange={setGrain} />
          </div>
          <Columns rows={rows.map((x) => ({ key: x.key!, label: x.label!, value: x.deliveries, title: `${br(x.from!)} a ${br(x.to!)}: ${x.deliveries} entrega(s), média ${mins(x.avgMinutes)}` }))} />
          {grain !== 'day' && (
            <table className="w-full text-sm">
              <tbody>
                {rows.map((x) => (
                  <tr key={x.key} className="border-t border-zinc-100">
                    <td className="py-1">{x.label}</td>
                    <td className="py-1 text-right font-medium">{x.deliveries} entregas</td>
                    <td className="py-1 text-right text-zinc-500">média {mins(x.avgMinutes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="card space-y-2">
          <h3 className="font-semibold">Dias com mais entregas</h3>
          {best.length === 0 ? (
            <p className="text-sm text-zinc-500">Sem entregas no período.</p>
          ) : (
            <ol className="space-y-1.5 text-sm">
              {best.map((x, i) => (
                <li key={x.day} className="flex justify-between gap-2">
                  <span>
                    {i + 1}. {br(x.day)} <span className="text-xs text-zinc-500">{WEEKDAY_SHORT[new Date(`${x.day}T12:00:00Z`).getUTCDay()]}</span>
                  </span>
                  <span className="font-medium">{x.deliveries}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      <section className="card space-y-2">
        <h3 className="font-semibold">Ranking dos motoboys</h3>
        {couriers.length === 0 ? (
          <p className="text-sm text-zinc-500">Nenhum motoboy cadastrado.</p>
        ) : (
          <div className="overflow-x-auto">
            <CardTable titleCol={1} leadCol={0} className="w-full text-sm">
              <thead className="text-left text-xs text-zinc-500">
                <tr>
                  <th className="py-1">#</th>
                  <th className="py-1">Motoboy</th>
                  <th className="py-1 text-right">Entregas</th>
                  <th className="py-1 text-right">Tempo médio</th>
                  <th className="py-1 text-right">Nota</th>
                  <th className="py-1 text-right">Ocorrências</th>
                  <th className="py-1 text-right">Custo</th>
                </tr>
              </thead>
              <tbody>
                {couriers.map((c, i) => (
                  <tr key={c.courierId} className="border-t border-zinc-100">
                    <td className="py-1.5 text-zinc-400">{c.position}</td>
                    <td className="py-1.5">
                      {c.name}
                      {i === 0 && c.deliveries > 0 && <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-semibold text-emerald-800">mais entregas</span>}
                      {i === last && last > 0 && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">menos entregas</span>}
                    </td>
                    <td className="py-1.5 text-right font-medium">{c.deliveries}</td>
                    <td className="py-1.5 text-right">{mins(c.avgMinutes)}</td>
                    <td className="py-1.5 text-right">{c.rating === null ? '—' : `${c.rating.toLocaleString('pt-BR')} ★`}</td>
                    <td className={`py-1.5 text-right ${c.issues ? 'text-red-600' : ''}`}>{c.issues}</td>
                    <td className="py-1.5 text-right">{formatBRL(c.costCents)}</td>
                  </tr>
                ))}
              </tbody>
            </CardTable>
          </div>
        )}
      </section>

      <section className="card space-y-2">
        <h3 className="font-semibold">Entregas por bairro</h3>
        <CardTable className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr>
              <th className="py-1">Bairro</th>
              <th className="py-1 text-right">Entregas</th>
              <th className="py-1 text-right">Tempo médio</th>
              <th className="py-1 text-right">Taxa cobrada</th>
            </tr>
          </thead>
          <tbody>
            {d.byZone.map((z) => (
              <tr key={z.name} className="border-t border-zinc-100">
                <td className="py-1.5">{z.name}</td>
                <td className="py-1.5 text-right">{z.deliveries}</td>
                <td className="py-1.5 text-right">{mins(z.avgMinutes)}</td>
                <td className="py-1.5 text-right">{formatBRL(z.feeCents)}</td>
              </tr>
            ))}
          </tbody>
        </CardTable>
      </section>
      <p className="text-xs text-zinc-500">
        Conta as entregas concluídas pela hora da entrega (horário de Brasília). O custo usa o valor por entrega cadastrado em cada motoboy hoje.
      </p>
    </div>
  );
}
