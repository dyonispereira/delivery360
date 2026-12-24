'use client';

import { useState } from 'react';
import { formatBRL, type NetworkTopItem, type StoreCompareRow } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { pct, PeriodPicker, TH, THEAD, thisMonth, useLoad, Without } from './shared';

interface Compare {
  without: string[];
  rows: StoreCompareRow[];
  origins: string[];
  topItems: NetworkTopItem[];
}

/** Comparar: vendas, cancelamentos, de onde vem o pedido, horário de pico e mais vendidos de cada loja. */
export function Comparar() {
  const [period, setPeriod] = useState(thisMonth);
  const { data, error } = useLoad<Compare>(`/minhas-lojas/comparar?from=${period.from}&to=${period.to}`);
  const best = data ? Math.max(1, ...data.rows.map((r) => r.cents)) : 1;

  return (
    <div className="space-y-5">
      <PeriodPicker value={period} onChange={setPeriod} />
      <ErrorBox message={error} />
      {!data ? (
        !error && <Spinner />
      ) : (
        <>
          <section className="card overflow-x-auto p-0">
            <CardTable className="w-full min-w-[760px] text-sm">
              <thead className={THEAD}>
                <tr>
                  <th className={TH}>Loja</th>
                  <th className={`${TH} text-right`}>Vendas</th>
                  <th className={`${TH} text-right`}>Pedidos</th>
                  <th className={`${TH} text-right`}>Ticket médio</th>
                  <th className={`${TH} text-right`}>Cancelados</th>
                  <th className={`${TH} text-right`}>Horário de pico</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {data.rows.map((r) => (
                  <tr key={r.tenantId}>
                    <td className="px-4 py-3 font-semibold">
                      {r.name}
                      <div className="mt-1 h-1.5 w-40 rounded-full bg-zinc-100">
                        <div className="h-1.5 rounded-full bg-[var(--brand-solid)]" style={{ width: `${(r.cents / best) * 100}%` }} />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-semibold">{formatBRL(r.cents)}</td>
                    <td className="px-4 py-3 text-right">{r.orders}</td>
                    <td className="px-4 py-3 text-right">{formatBRL(r.ticketCents)}</td>
                    <td className="px-4 py-3 text-right">
                      {r.cancelled} <span className="text-xs text-zinc-500">({pct(r.cancelBps)})</span>
                    </td>
                    <td className="px-4 py-3 text-right">{r.peakHour === null ? '—' : `${r.peakHour}h às ${(r.peakHour + 1) % 24}h`}</td>
                  </tr>
                ))}
              </tbody>
            </CardTable>
          </section>

          <section className="card overflow-x-auto p-0">
            <h2 className="px-4 pt-4 font-semibold">De onde vêm as vendas</h2>
            {data.origins.length === 0 ? (
              <p className="p-4 text-sm text-zinc-500">Nenhuma venda no período.</p>
            ) : (
              <CardTable className="mt-2 w-full min-w-[640px] text-sm">
                <thead className={THEAD}>
                  <tr>
                    <th className={TH}>Loja</th>
                    {data.origins.map((o) => (
                      <th key={o} className={`${TH} text-right`}>{o}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {data.rows.map((r) => (
                    <tr key={r.tenantId}>
                      <td className="px-4 py-3 font-medium">{r.name}</td>
                      {data.origins.map((o) => (
                        <td key={o} className="px-4 py-3 text-right">
                          {r.origins[o] ? (
                            <>
                              {formatBRL(r.origins[o].cents)}
                              <div className="text-xs text-zinc-500">{pct(r.cents ? Math.round((r.origins[o].cents * 10_000) / r.cents) : 0)}</div>
                            </>
                          ) : (
                            <span className="text-zinc-400">—</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </CardTable>
            )}
          </section>

          {data.topItems.length > 0 && (
            <section className="card overflow-x-auto p-0">
              <h2 className="px-4 pt-4 font-semibold">Mais vendidos da rede</h2>
              <p className="px-4 text-xs text-zinc-500">Quantidade em cada loja. Produtos com o mesmo nome contam juntos.</p>
              <CardTable className="mt-2 w-full min-w-[640px] text-sm">
                <thead className={THEAD}>
                  <tr>
                    <th className={TH}>Produto</th>
                    <th className={`${TH} text-right`}>Total</th>
                    {data.rows.map((r) => (
                      <th key={r.tenantId} className={`${TH} text-right`}>{r.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {data.topItems.map((i) => (
                    <tr key={i.key}>
                      <td className="px-4 py-2.5">{i.name}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">
                        {i.quantity}
                        <div className="text-xs font-normal text-zinc-500">{formatBRL(i.cents)}</div>
                      </td>
                      {data.rows.map((r) => (
                        <td key={r.tenantId} className="px-4 py-2.5 text-right">{i.byStore[r.tenantId] ?? <span className="text-zinc-400">0</span>}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </CardTable>
            </section>
          )}
          <Without names={data.without} module="Cardápio" />
        </>
      )}
    </div>
  );
}
