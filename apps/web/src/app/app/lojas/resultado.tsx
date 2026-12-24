'use client';

import { useState } from 'react';
import { formatBRL, type NetworkDreLine } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { PeriodPicker, TH, THEAD, thisMonth, useLoad, Without, type StoreRef } from './shared';

interface Result {
  without: string[];
  stores: StoreRef[];
  lines: NetworkDreLine[];
}
const red = (v: number) => (v < 0 ? 'text-red-600' : '');

/** Resultado: a DRE de cada loja lado a lado e a soma de todas. */
export function Resultado() {
  const [period, setPeriod] = useState(thisMonth);
  const { data, error } = useLoad<Result>(`/minhas-lojas/resultado?from=${period.from}&to=${period.to}`);
  const profit = data?.lines.find((l) => l.key === 'netProfit');

  return (
    <div className="space-y-5">
      <PeriodPicker value={period} onChange={setPeriod} />
      <ErrorBox message={error} />
      {!data ? (
        !error && <Spinner label="Somando o resultado das lojas..." />
      ) : !data.stores.length ? (
        <p className="card text-sm text-zinc-600">Nenhuma das suas lojas tem o módulo Gestão, que calcula o resultado.</p>
      ) : (
        <>
          {profit && (
            <div className="kpis sm:grid-cols-2 lg:grid-cols-4">
              <div className="card p-4">
                <p className="text-xs font-semibold text-zinc-500">Lucro líquido somado</p>
                <p className={`mt-1 text-2xl font-bold ${red(profit.valueCents)}`}>{formatBRL(profit.valueCents)}</p>
                <p className="text-sm text-zinc-600">{profit.pct === null ? 'sem receita no período' : `${profit.pct.toLocaleString('pt-BR')}% da receita`}</p>
              </div>
            </div>
          )}
          <div className="card overflow-x-auto p-0">
            <CardTable className="w-full min-w-[720px] text-sm">
              <thead className={THEAD}>
                <tr>
                  <th className={TH}>Resultado (competência)</th>
                  <th className={`${TH} text-right`}>Todas</th>
                  <th className={`${TH} text-right`}>% receita</th>
                  {data.stores.map((s) => (
                    <th key={s.tenantId} className={`${TH} text-right`}>{s.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {data.lines.map((l) => (
                  <tr key={l.key} className={l.total ? 'bg-orange-50/60 font-semibold' : ''}>
                    <td className="px-4 py-2.5">{l.label}</td>
                    <td className={`whitespace-nowrap px-4 py-2.5 text-right font-semibold ${red(l.valueCents)}`}>{formatBRL(l.valueCents)}</td>
                    <td className="px-4 py-2.5 text-right text-zinc-500">{l.pct === null ? '—' : `${l.pct.toLocaleString('pt-BR')}%`}</td>
                    {data.stores.map((s) => (
                      <td key={s.tenantId} className={`whitespace-nowrap px-4 py-2.5 text-right ${red(l.byStore[s.tenantId])}`}>{formatBRL(l.byStore[s.tenantId])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </CardTable>
          </div>
          <p className="text-xs text-zinc-500">São os mesmos números da DRE de cada loja (Gestão). Para ver conta por conta, abra a loja.</p>
          <Without names={data.without} module="Gestão" />
        </>
      )}
    </div>
  );
}
