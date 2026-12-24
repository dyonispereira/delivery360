'use client';

import { useEffect, useState } from 'react';
import { formatBRL, type NetworkCustomer } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { TH, THEAD, useLoad, Without, type StoreRef } from './shared';

interface Customers {
  without: string[];
  stores: StoreRef[];
  total: { customers: number; shared: number; sharedCents: number; cents: number };
  limit: number;
  rows: NetworkCustomer[];
}
const phoneBr = (p: string) => p.replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');

/** Clientes: o mesmo celular em lojas diferentes vira uma linha só, com quanto gastou em cada uma. */
export function Clientes() {
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [shared, setShared] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);
  const { data, error } = useLoad<Customers>(`/minhas-lojas/clientes?busca=${encodeURIComponent(term)}${shared ? '&filtro=varias' : ''}`);
  const name = new Map(data?.stores.map((s) => [s.tenantId, s.name]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Buscar nome ou celular" aria-label="Buscar nome ou celular" maxLength={80} value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" aria-pressed={shared} className={`btn-ghost ${shared ? 'border-[var(--brand)] text-[var(--brand)]' : ''}`} onClick={() => setShared(!shared)}>
          Compram em 2 ou mais lojas
        </button>
      </div>
      <ErrorBox message={error} />
      {!data ? (
        !error && <Spinner />
      ) : (
        <>
          <div className="kpis sm:grid-cols-2">
            <div className="card p-4">
              <p className="text-xs font-semibold text-zinc-500">Clientes de todas as lojas</p>
              <p className="mt-1 text-2xl font-bold">{data.total.customers.toLocaleString('pt-BR')}</p>
              <p className="text-sm text-zinc-600">{formatBRL(data.total.cents)} em pedidos concluídos</p>
            </div>
            <div className="card p-4">
              <p className="text-xs font-semibold text-zinc-500">Compram em 2 ou mais lojas</p>
              <p className="mt-1 text-2xl font-bold">{data.total.shared.toLocaleString('pt-BR')}</p>
              <p className="text-sm text-zinc-600">{formatBRL(data.total.sharedCents)} em pedidos concluídos</p>
            </div>
          </div>
          {!data.rows.length ? (
            <p className="card text-sm text-zinc-600">Nenhum cliente encontrado.</p>
          ) : (
            <div className="card overflow-x-auto p-0">
              <CardTable className="w-full min-w-[640px] text-sm">
                <thead className={THEAD}>
                  <tr>
                    <th className={TH}>Cliente</th>
                    <th className={`${TH} text-right`}>Gastou</th>
                    <th className={`${TH} text-right`}>Pedidos</th>
                    <th className={TH}>Último pedido</th>
                    <th className={TH}>Em cada loja</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {data.rows.map((c) => (
                    <tr key={c.phone}>
                      <td className="px-4 py-3 font-medium">
                        {c.name}
                        <div className="text-xs font-normal text-zinc-500">{phoneBr(c.phone)}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-semibold">{formatBRL(c.spentCents)}</td>
                      <td className="px-4 py-3 text-right">{c.orders}</td>
                      <td className="px-4 py-3">{new Date(c.lastOrderAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</td>
                      <td className="px-4 py-3 text-xs text-zinc-600">
                        {c.byStore.map((s) => (
                          <div key={s.tenantId}>{name.get(s.tenantId)}: {formatBRL(s.cents)} ({s.orders})</div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </CardTable>
            </div>
          )}
          <p className="text-xs text-zinc-500">
            Mostra até {data.limit} clientes, do que mais gastou para o que menos gastou. Ofertas no WhatsApp, pontos, cashback e fiado continuam separados por loja.
          </p>
          <Without names={data.without} module="Cardápio" />
        </>
      )}
    </div>
  );
}
