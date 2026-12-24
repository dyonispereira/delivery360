'use client';

import { useState } from 'react';
import { formatBRL, networkName, STOCK_UNIT_SHORT, type NetworkStockRow } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { pct, TH, THEAD, useLoad, Without, type StoreRef } from './shared';

interface Stock {
  without: string[];
  stores: StoreRef[];
  rows: NetworkStockRow[];
  total: { items: number; valueCents: number; alerts: number };
}
/** Diferença de custo entre lojas que já vale um aviso: 5%, o mesmo do alerta de preço do insumo. */
const GAP_BPS = 500;
const qty = (milli: number) => (milli / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 3 });

/** Estoque: saldo e custo de cada item em cada loja, para ver o que falta e quem compra mais caro. */
export function Estoque() {
  const { data, error } = useLoad<Stock>('/minhas-lojas/estoque');
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState<'todos' | 'falta' | 'caro'>('todos');

  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  const rows = data.rows.filter(
    (r) => networkName(r.name).includes(networkName(search)) && (only === 'todos' || (only === 'falta' ? r.alerts > 0 : (r.costGapBps ?? 0) >= GAP_BPS)),
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-600">
        {data.total.items} itens · {formatBRL(data.total.valueCents)} parados em estoque · {data.total.alerts} com falta em alguma loja. O item é o mesmo quando o nome é igual nas lojas.
      </p>
      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Buscar item" aria-label="Buscar item" value={search} onChange={(e) => setSearch(e.target.value)} />
        {([['todos', 'Todos'], ['falta', 'Faltando'], ['caro', 'Custo diferente']] as const).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={only === k} className={`btn-ghost ${only === k ? 'border-[var(--brand)] text-[var(--brand)]' : ''}`} onClick={() => setOnly(k)}>
            {label}
          </button>
        ))}
      </div>
      {!rows.length ? (
        <p className="card text-sm text-zinc-600">{data.rows.length ? 'Nenhum item com este filtro.' : 'Suas lojas ainda não têm itens no estoque.'}</p>
      ) : (
        <div className="card overflow-x-auto p-0">
          <CardTable className="w-full min-w-[680px] text-sm">
            <thead className={THEAD}>
              <tr>
                <th className={TH}>Item</th>
                <th className={`${TH} text-right`}>Total</th>
                {data.stores.map((s) => (
                  <th key={s.tenantId} className={`${TH} text-right`}>{s.name}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className="px-4 py-3 font-medium">
                    {r.name}
                    {(r.costGapBps ?? 0) >= GAP_BPS && <div className="text-xs font-normal text-amber-700">até {pct(r.costGapBps!)} mais caro entre as lojas</div>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right font-semibold">
                    {qty(r.totalMilli)} {STOCK_UNIT_SHORT[r.unit]}
                    <div className="text-xs font-normal text-zinc-500">{formatBRL(r.valueCents)}</div>
                  </td>
                  {data.stores.map((s) => {
                    const c = r.byStore[s.tenantId];
                    if (!c) return <td key={s.tenantId} className="px-4 py-3 text-right text-zinc-400">não usa</td>;
                    const cheapest = r.cheapestTenantId === s.tenantId && (r.costGapBps ?? 0) >= GAP_BPS;
                    return (
                      <td key={s.tenantId} className="whitespace-nowrap px-4 py-3 text-right">
                        {qty(c.qtyMilli)} {STOCK_UNIT_SHORT[r.unit]}{' '}
                        {c.alert && <Badge tone={c.alert === 'BAIXO' ? 'amber' : 'red'}>{c.alert === 'BAIXO' ? 'Baixo' : 'Sem estoque'}</Badge>}
                        <div className={`text-xs ${cheapest ? 'font-medium text-emerald-700' : 'text-zinc-500'}`}>
                          {c.unitCostCents > 0 ? `${formatBRL(Math.round(c.unitCostCents))}/${STOCK_UNIT_SHORT[r.unit]}${cheapest ? ' · mais barato' : ''}` : 'sem custo'}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </CardTable>
        </div>
      )}
      <Without names={data.without} module="Cardápio" />
    </div>
  );
}
