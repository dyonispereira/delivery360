'use client';

import { useEffect, useState } from 'react';
import { formatBRL, type StoreSalesRow } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api, session } from '@/lib/api';

interface Count {
  orders: number;
  cents: number;
}
/** Resposta de GET /minhas-lojas/resumo. */
interface Summary {
  today: string;
  rows: StoreSalesRow[];
  total: { stores: number; open: number; inProgress: number; today: Count; month: Count; lastMonth: Count; ticketCents: number; growthBps: number | null };
}

const pct = (bps: number) => `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

function Growth({ bps }: { bps: number | null }) {
  if (bps === null) return <span className="text-zinc-400">sem base</span>;
  const up = bps >= 0;
  return <span className={up ? 'font-semibold text-emerald-700' : 'font-semibold text-red-600'}>{up ? '▲' : '▼'} {pct(Math.abs(bps))}</span>;
}

/**
 * Minhas lojas: o dono (ou gerente) de mais de uma loja vê as vendas de todas juntas.
 * Hoje, mês até agora e o mesmo período do mês passado (dias de Brasília); "Abrir" troca para a loja.
 */
export default function MyStoresPage() {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      api<Summary>('/minhas-lojas/resumo')
        .then((d) => {
          setData(d);
          setError(null);
        })
        .catch((e) => setError(e instanceof Error ? e.message : 'Erro ao carregar as lojas.'));
    void load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  function open(id: string) {
    session.setTenantId(id);
    window.location.href = '/app';
  }

  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  const { rows, total } = data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Minhas lojas</h1>
        <p className="text-sm text-zinc-600">Vendas de todas as suas lojas juntas. Não conta pedido cancelado nem Pix não pago. Atualiza a cada minuto.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="lojas-total">
        <div className="card p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Hoje · {total.stores} lojas</p>
          <p className="mt-1 text-2xl font-bold">{formatBRL(total.today.cents)}</p>
          <p className="text-sm text-zinc-600">{total.today.orders} pedidos</p>
        </div>
        <div className="card p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Mês até agora</p>
          <p className="mt-1 text-2xl font-bold">{formatBRL(total.month.cents)}</p>
          <p className="text-sm text-zinc-600">{total.month.orders} pedidos · ticket {formatBRL(total.ticketCents)}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Contra o mês passado</p>
          <p className="mt-1 text-2xl"><Growth bps={total.growthBps} /></p>
          <p className="text-sm text-zinc-600">mesmo período: {formatBRL(total.lastMonth.cents)}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Agora</p>
          <p className="mt-1 text-2xl font-bold">{total.inProgress} em andamento</p>
          <p className="text-sm text-zinc-600">{total.open} de {total.stores} lojas abertas</p>
        </div>
      </div>

      <div className="card overflow-x-auto p-0">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              <th className="px-4 py-3">Loja</th>
              <th className="px-4 py-3 text-right">Hoje</th>
              <th className="px-4 py-3 text-right">Mês</th>
              <th className="px-4 py-3 text-right">Ticket médio</th>
              <th className="px-4 py-3 text-right">Parte</th>
              <th className="px-4 py-3 text-right">x mês passado</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {rows.map((r) => (
              <tr key={r.tenantId}>
                <td className="px-4 py-3">
                  <div className="font-semibold">{r.name}</div>
                  <div className="text-xs text-zinc-500">
                    <span className={r.open ? 'text-emerald-700' : 'text-zinc-500'}>{r.open ? '● Aberta' : '○ Fechada'}</span>
                    {r.inProgress > 0 && ` · ${r.inProgress} em andamento`}
                  </div>
                </td>
                <td className="px-4 py-3 text-right">{formatBRL(r.today.cents)}<div className="text-xs text-zinc-500">{r.today.orders} ped.</div></td>
                <td className="px-4 py-3 text-right font-semibold">{formatBRL(r.month.cents)}<div className="text-xs font-normal text-zinc-500">{r.month.orders} ped.</div></td>
                <td className="px-4 py-3 text-right">{formatBRL(r.ticketCents)}</td>
                <td className="px-4 py-3 text-right">{pct(r.shareBps)}</td>
                <td className="px-4 py-3 text-right"><Growth bps={r.growthBps} /></td>
                <td className="px-4 py-3 text-right">
                  <button className="btn-ghost py-1" onClick={() => open(r.tenantId)}>Abrir</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
